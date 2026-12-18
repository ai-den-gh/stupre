// The web app. Run directly (`npm start`) it listens on PORT and runs background jobs.
// On Vercel, the same app is exported and Vercel calls it per request (see vercel.json).
const path = require('node:path');
const express = require('express');
const db = require('./db');
const { UPLOAD_DIR, getSettings, all } = db;
const auth = require('./auth');
const util = require('./util');
const stories = require('./stories');
const perms = require('./permissions');
const storage = require('./storage');

const { ON_VERCEL } = require('./env');
const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  // Only scripts the site ships (plus the Instagram and X embed scripts) can run.
  // Uploads may live in Vercel Blob, and the admin uploads big files straight to it.
  const blob = storage.BLOB ? ' https://*.public.blob.vercel-storage.com' : '';
  res.set('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' https://www.instagram.com https://platform.twitter.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "media-src 'self'" + blob,
    "frame-src https://www.youtube-nocookie.com https://www.google.com https://www.instagram.com https://platform.twitter.com https://syndication.twitter.com",
    "connect-src 'self'" + (storage.BLOB ? ' https://vercel.com https://*.vercel-storage.com' : ''),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; '));
  next();
});
// On Vercel, a missing or unreachable database gets a page that says what to fix, instead of a crash.
function setupPage(res, problem) {
  res.status(503).set('Cache-Control', 'no-store').send(`<!DOCTYPE html><meta charset="utf-8"><title>Site setup needed</title>
<body style="font:16px/1.5 system-ui;max-width:640px;margin:60px auto;padding:0 20px;color:#141414">
<h1 style="font-size:24px">This site isn’t connected to its database yet</h1>
<p>${problem}</p>
<h2 style="font-size:18px">How to fix it</h2>
<ol>
<li>In the Vercel project, open <strong>Storage</strong>.</li>
<li>Create a <strong>Turso</strong> database (or pick the one you made) and <strong>connect</strong> it to this project. Make sure Production is ticked.</li>
<li>Also create a <strong>Blob</strong> store and connect it, for photos and PDFs.</li>
<li>Open <strong>Deployments</strong>, and on the newest one choose <strong>⋯ → Redeploy</strong>. Settings only take effect after a redeploy.</li>
</ol>
${diagnostics()}
<p style="color:#6b6b6b">Step-by-step instructions are in DEPLOY.md, under “Option C: Vercel”. Details of the error are in the project’s Logs.</p>
</body>`);
}
// What this deployment can see, to tell "not connected" from "not redeployed" or "wrong environment".
// Only setting NAMES are shown, never their values.
function diagnostics() {
  const names = Object.keys(process.env).filter((k) => /TURSO|LIBSQL|DATABASE|DB_|BLOB|STORAGE|POSTGRES|KV_|REDIS/i.test(k)).sort();
  const commit = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7);
  return `<h2 style="font-size:18px">What this deployment sees</h2><ul>
<li>Environment: <strong>${util.esc(process.env.VERCEL_ENV || 'unknown')}</strong>${process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production' ? ' (settings added only for Production don’t apply here)' : ''}</li>
${commit ? `<li>Built from commit <code>${util.esc(commit)}</code></li>` : ''}
<li>Database and storage settings found: ${names.length ? names.map((n) => `<code>${util.esc(n)}</code>`).join(', ') : '<strong>none</strong>, so nothing is connected to this deployment yet, or it was connected after this deployment was built'}</li>
</ul>`;
}

// Error text that's safe to show: no database addresses or tokens.
const safeError = (e) => String((e && (e.code ? e.code + ': ' : '') + (e.message || '')) || e).replace(/(libsql|https?|wss?):\/\/\S+/g, '[address]').replace(/eyJ[\w.-]+/g, '[token]').slice(0, 300);

if (db.NEEDS_SETUP) {
  app.use((req, res, next) => (req.path.startsWith('/static/') ? next() : setupPage(res,
    (db.IGNORED_DB_URL ? 'The project has a database setting, but not for a Turso database: <code>DATABASE_URL</code> points to another kind of database (for example Postgres or Neon), which this site can’t use. ' : 'The site found no Turso database settings (<code>TURSO_DATABASE_URL</code> or <code>DATABASE_URL</code>, or one ending in <code>_DATABASE_URL</code>). ')
    + 'On Vercel, the site keeps everything in a Turso database, because Vercel doesn’t keep files.')));
}

// Health check for hosting platforms (before sessions, so it stays cheap).
app.get('/healthz', async (req, res) => {
  try { await db.get('SELECT 1 AS ok'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ ok: false }); }
});

// First-run setup, once per server instance, before anything else touches the database.
let setup = null;
app.use(async (req, res, next) => {
  try { await (setup = setup || require('./bootstrap')().catch((e) => { setup = null; throw e; })); next(); }
  catch (e) {
    if (!ON_VERCEL) return next(e);
    console.error('[setup] Could not set up the database:', e);
    setupPage(res, `The site has database settings, but couldn’t use the database. The error was: <code>${util.esc(safeError(e))}</code>. A 401 or “unauthorized” error usually means the auth token is missing or wrong; reconnecting the database in Vercel’s Storage screen and redeploying creates fresh settings.`);
  }
});

// Scheduled stories: on Vercel nothing runs in the background, so check on requests
// (at most every 30 s per instance). The cron route in vercel.json covers quiet times.
let lastPublishCheck = 0;
app.use((req, res, next) => {
  if (Date.now() - lastPublishCheck < 30000) return next();
  lastPublishCheck = Date.now();
  stories.publishDue().then(() => next(), (e) => { console.error('publishDue failed', e); next(); });
});
app.get('/cron/publish', async (req, res) => {
  // Vercel sends CRON_SECRET as a bearer token; refuse anyone else when it's set.
  if (process.env.CRON_SECRET && req.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  res.json({ published: await stories.publishDue() });
});

app.use(require('compression')());
// Files under public/ (served at /static/...). On Vercel its CDN serves them before the app is reached.
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h', index: false }));
if (!storage.BLOB) app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));
app.use(express.urlencoded({ extended: false, limit: '5mb' }));
app.use(express.json({ limit: '5mb' }));
app.use(auth.sessionMiddleware());
app.use(auth.loadUser);
app.use(auth.csrf);

// Values every template can use.
app.use(async (req, res, next) => {
  try {
    const settings = await getSettings();
    const [navSections, banner, logo] = await Promise.all([
      all('SELECT * FROM sections WHERE in_nav = 1 ORDER BY nav_order, id'),
      stories.activeBanner(),
      util.getMedia(settings.logo_id),
    ]);
    Object.assign(res.locals, util, perms, {
      settings, navSections, banner, logo,
      STATUS_LABELS: stories.STATUS_LABELS,
      navExtra: safeJson(settings.nav_extra, []),
      socialLinks: safeJson(settings.social_links, []),
      path: req.path,
      baseUrl: process.env.BASE_URL || `${req.protocol}://${req.get('host')}`,
      directUploads: storage.BLOB,
      title: '',
      description: '',
    });
    next();
  } catch (e) { next(e); }
});
function safeJson(s, d) { try { return JSON.parse(s); } catch { return d; } }

app.use('/admin', auth.router);
app.use('/admin', require('./routes/admin'));
app.use('/', require('./routes/public'));

app.use((req, res) => res.status(404).render('public/404', { title: 'Page not found' }));
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  const message = err.expose ? err.message : 'Something went wrong. The error has been logged.';
  if (req.path.startsWith('/admin') && req.accepts(['html', 'json']) === 'json') return res.status(status).json({ error: message });
  res.status(status).send(`<!DOCTYPE html><meta charset="utf-8"><title>Error</title><body style="font:16px system-ui;max-width:560px;margin:80px auto;padding:0 20px"><h1 style="font-size:22px">${status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'Something went wrong'}</h1><p>${util.esc(message)}</p><p><a href="${req.path.startsWith('/admin') ? '/admin' : '/'}">← Back</a></p></body>`);
});

// Warn about production settings that are easy to forget.
async function configWarnings() {
  if (process.env.NODE_ENV !== 'production') return;
  await require('./bootstrap')();
  if (await auth.passwordLoginEnabled() && await auth.passwordIsDefault()) console.warn('[config] The staff password is still the default. Change it under Users & site, or set ADMIN_PASSWORD on a new site.');
  const missing = [];
  if (!process.env.BASE_URL) missing.push('BASE_URL (share links and emails need it)');
  if (!process.env.SMTP_URL) missing.push('SMTP_URL (notification emails are saved but not sent)');
  if (ON_VERCEL && db.LOCAL) missing.push('DATABASE_URL: on Vercel the site needs a Turso database, or everything saved is lost');
  if (ON_VERCEL && !storage.BLOB) missing.push('BLOB_READ_WRITE_TOKEN: on Vercel uploads need Vercel Blob, or they are lost');
  for (const m of missing) console.warn('[config] Missing ' + m);
}

module.exports = app;

// Run as a normal server (development, Docker, Render): listen, and run the background jobs.
if (require.main === module) {
  configWarnings().catch((e) => console.error(e));
  const backup = require('../scripts/backup');
  setInterval(() => stories.publishDue().catch((e) => console.error(e)), 30000).unref();
  if (db.LOCAL) setInterval(() => backup.runIfDue().catch((e) => console.error('backup failed', e)), 15 * 60000).unref();

  const port = process.env.PORT || 3000;
  const server = app.listen(port, () => console.log(`Paper site running at http://localhost:${port}  (admin: /admin)`));
  // Finish open requests and close the database cleanly when the host stops the app.
  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down`);
    server.close(() => { try { db.client.close(); } catch {} process.exit(0); });
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
} else if (ON_VERCEL) {
  configWarnings().catch((e) => console.error(e));
}
