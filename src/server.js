const path = require('node:path');
const express = require('express');
const { UPLOAD_DIR, getSettings, all } = require('./db');
require('./bootstrap')();
const auth = require('./auth');
const util = require('./util');
const stories = require('./stories');
const perms = require('./permissions');
const backup = require('../scripts/backup');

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
  res.set('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' https://www.instagram.com https://platform.twitter.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "media-src 'self'",
    "frame-src https://www.youtube-nocookie.com https://www.google.com https://www.instagram.com https://platform.twitter.com https://syndication.twitter.com",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; '));
  next();
});
// Health check for hosting platforms (before sessions, so it stays cheap).
app.get('/healthz', (req, res) => {
  try { require('./db').get('SELECT 1 AS ok'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ ok: false }); }
});
app.use(require('compression')());
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true }));
app.use(express.urlencoded({ extended: false, limit: '5mb' }));
app.use(express.json({ limit: '5mb' }));
app.use(auth.sessionMiddleware());
app.use(auth.loadUser);
app.use(auth.csrf);

// Values every template can use.
app.use((req, res, next) => {
  const settings = getSettings();
  Object.assign(res.locals, util, perms, {
    settings,
    STATUS_LABELS: stories.STATUS_LABELS,
    navSections: all('SELECT * FROM sections WHERE in_nav = 1 ORDER BY nav_order, id'),
    navExtra: safeJson(settings.nav_extra, []),
    socialLinks: safeJson(settings.social_links, []),
    banner: stories.activeBanner(),
    logo: util.getMedia(settings.logo_id),
    path: req.path,
    baseUrl: process.env.BASE_URL || `${req.protocol}://${req.get('host')}`,
    title: '',
    description: '',
  });
  next();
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

// Background jobs: scheduled publishing every 30 s, nightly backup.
setInterval(() => { try { stories.publishDue(); } catch (e) { console.error(e); } }, 30000).unref();
stories.publishDue();
setInterval(() => { try { backup.runIfDue(); } catch (e) { console.error('backup failed', e); } }, 15 * 60000).unref();

// Warn about production settings that are easy to forget.
if (process.env.NODE_ENV === 'production') {
  const missing = [];
  if (auth.passwordLoginEnabled() && auth.passwordIsDefault()) console.warn('[config] The staff password is still the default. Change it under Users & site, or set ADMIN_PASSWORD on a new site.');
  if (!process.env.BASE_URL) missing.push('BASE_URL (share links and emails need it)');
  if (!process.env.SMTP_URL) missing.push('SMTP_URL (notification emails are saved but not sent)');
  for (const m of missing) console.warn('[config] Missing ' + m);
}

const port = process.env.PORT || 3000;
const server = app.listen(port, () => console.log(`Paper site running at http://localhost:${port}  (admin: /admin)`));

// Finish open requests and close the database cleanly when the host stops the app.
function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => { try { require('./db').db.close(); } catch {} process.exit(0); });
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
