const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { get, all, run, now, getSettings } = require('./db');
const { atLeast } = require('./permissions');

// ---------- Session store in SQLite ----------
class SqliteStore extends session.Store {
  get(sid, cb) {
    const r = get('SELECT data, expires FROM sessions WHERE sid = ?', sid);
    if (!r || r.expires < Date.now()) return cb(null, null);
    cb(null, JSON.parse(r.data));
  }
  set(sid, sess, cb) {
    const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86400000;
    run('INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires = excluded.expires', sid, JSON.stringify(sess), expires);
    cb && cb(null);
  }
  destroy(sid, cb) { run('DELETE FROM sessions WHERE sid = ?', sid); cb && cb(null); }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
}
setInterval(() => run('DELETE FROM sessions WHERE expires < ?', Date.now()), 3600000).unref();

function sessionMiddleware() {
  let secret = process.env.SESSION_SECRET;
  if (!secret) {
    const r = get("SELECT value FROM settings WHERE key = '_session_secret'");
    secret = r ? r.value : crypto.randomBytes(32).toString('hex');
    if (!r) run("INSERT INTO settings (key, value) VALUES ('_session_secret', ?)", secret);
  }
  return session({
    store: new SqliteStore(), secret, resave: false, saveUninitialized: false, name: 'paper.sid',
    cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 14 * 86400000 },
  });
}

const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const devLoginEnabled = () => !googleConfigured() && process.env.NODE_ENV !== 'production';

// Load the signed-in user on every request. Users whose staff profile is set to alumni lose access.
function loadUser(req, res, next) {
  req.user = null;
  if (req.session && req.session.userId) {
    const u = get(`SELECT u.*, p.status AS person_status, p.name AS person_name FROM users u LEFT JOIN people p ON p.id = u.person_id WHERE u.id = ?`, req.session.userId);
    if (u && u.active && u.person_status !== 'alumni') { u.name = u.person_name || u.name || u.email; req.user = u; }
    else req.session.userId = null;
  }
  res.locals.user = req.user;
  next();
}

// ---------- CSRF: one token per session, required on every form post ----------
function csrf(req, res, next) {
  if (req.session) {
    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
    res.locals.csrf = req.session.csrf;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const token = (req.body && req.body._csrf) || req.get('x-csrf-token') || req.query._csrf;
    if (!req.session || !token || token !== req.session.csrf) return res.status(403).send('Form expired. Go back, reload the page and try again.');
  }
  next();
}

function requireUser(req, res, next) {
  if (!req.user) return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
const requireRole = (role) => (req, res, next) => {
  if (!req.user) return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
  if (!atLeast(req.user, role)) return res.status(403).render('admin/forbidden', { title: 'No access' });
  next();
};

function signIn(req, user) {
  return new Promise((resolve, reject) => req.session.regenerate((err) => {
    if (err) return reject(err);
    req.session.userId = user.id;
    run('UPDATE users SET last_login = ? WHERE id = ?', now(), user.id);
    resolve();
  }));
}

// Accounts are created by an admin. Emails listed in ADMIN_EMAILS get an admin account on first sign-in.
function findOrBootstrap(email, name) {
  let u = get('SELECT * FROM users WHERE email = ?', email);
  const bootstrap = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!u && bootstrap.includes(email.toLowerCase())) {
    run("INSERT INTO users (email, name, role) VALUES (?, ?, 'admin')", email, name || '');
    u = get('SELECT * FROM users WHERE email = ?', email);
  }
  return u;
}

const router = express.Router();

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/admin');
  const users = devLoginEnabled() ? all(`SELECT u.id, u.email, u.role, COALESCE(p.name, u.name) AS name FROM users u LEFT JOIN people p ON p.id = u.person_id WHERE u.active = 1 AND (p.status IS NULL OR p.status != 'alumni') ORDER BY u.role DESC, name`) : [];
  res.render('admin/login', { title: 'Sign in', google: googleConfigured(), dev: devLoginEnabled(), users, next: req.query.next || '/admin', error: req.query.error });
});

router.post('/login/dev', async (req, res) => {
  if (!devLoginEnabled()) return res.status(404).send('Not found');
  const u = get('SELECT * FROM users WHERE id = ? AND active = 1', req.body.user_id);
  if (!u) return res.redirect('/admin/login?error=nouser');
  await signIn(req, u);
  res.redirect(safeNext(req.body.next));
});

function safeNext(n) { return typeof n === 'string' && n.startsWith('/admin') && !n.startsWith('//') ? n : '/admin'; }
function baseUrl(req) { return process.env.BASE_URL || `${req.protocol}://${req.get('host')}`; }

router.get('/login/google', (req, res) => {
  if (!googleConfigured()) return res.redirect('/admin/login');
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauth = { state, next: safeNext(req.query.next) };
  const domain = process.env.GOOGLE_ALLOWED_DOMAIN || getSettings().allowed_domain;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: baseUrl(req) + '/admin/auth/google/callback',
    response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account',
  });
  if (domain) params.set('hd', domain);
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + params);
});

router.get('/auth/google/callback', async (req, res) => {
  const saved = req.session.oauth;
  delete req.session.oauth;
  if (!saved || req.query.state !== saved.state || !req.query.code) return res.redirect('/admin/login?error=state');
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: req.query.code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: baseUrl(req) + '/admin/auth/google/callback', grant_type: 'authorization_code',
      }),
    });
    const tok = await r.json();
    if (!tok.id_token) throw new Error('no id_token');
    // The token came straight from Google over HTTPS, so its claims can be read without a signature check.
    const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString());
    const domain = process.env.GOOGLE_ALLOWED_DOMAIN || getSettings().allowed_domain;
    if (claims.aud !== process.env.GOOGLE_CLIENT_ID || !claims.email_verified) throw new Error('bad token');
    if (domain && claims.hd !== domain) return res.redirect('/admin/login?error=domain');
    const u = findOrBootstrap(claims.email, claims.name);
    if (!u || !u.active) return res.redirect('/admin/login?error=nouser');
    if (!u.name && claims.name) run('UPDATE users SET name = ? WHERE id = ?', claims.name, u.id);
    await signIn(req, u);
    res.redirect(saved.next);
  } catch (e) {
    console.error('Google sign-in failed:', e.message);
    res.redirect('/admin/login?error=google');
  }
});

router.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/')));

module.exports = { sessionMiddleware, loadUser, csrf, requireUser, requireRole, router, googleConfigured };
