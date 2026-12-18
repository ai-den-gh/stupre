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

// ---------- Shared staff password ----------
// Stored as a salted scrypt hash in settings, never as plain text. Default: PLSMS (or ADMIN_PASSWORD).
const DEFAULT_PASSWORD = 'PLSMS';
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function checkPassword(pw) {
  const r = get("SELECT value FROM settings WHERE key = 'password_hash'");
  if (!r || !r.value) return false;
  const [salt, hash] = r.value.split(':');
  const test = crypto.scryptSync(String(pw || ''), salt, 32);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}
function setPassword(pw) {
  run("INSERT INTO settings (key, value) VALUES ('password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", hashPassword(pw));
}
if (!get("SELECT value FROM settings WHERE key = 'password_hash'")) setPassword(process.env.ADMIN_PASSWORD || DEFAULT_PASSWORD);
const passwordLoginEnabled = () => getSettings().password_login !== '0';
const passwordIsDefault = () => checkPassword(DEFAULT_PASSWORD);

// Lock out an address after 10 wrong passwords in 15 minutes. Someone guessing from many addresses
// is caught by a second, site-wide limit: after 50 wrong passwords from anywhere in 15 minutes,
// password sign-in pauses for everyone until the window passes. (Google sign-in keeps working.)
const WINDOW = 15 * 60000, PER_ADDRESS = 10, SITE_WIDE = 50;
const attempts = new Map();
let siteFailures = [];
function tooManyAttempts(ip) {
  const t = Date.now();
  const list = (attempts.get(ip) || []).filter((x) => t - x < WINDOW);
  attempts.set(ip, list);
  siteFailures = siteFailures.filter((x) => t - x < WINDOW);
  if (siteFailures.length >= SITE_WIDE) return 'busy';
  return list.length >= PER_ADDRESS ? 'locked' : null;
}
function recordFailure(ip) {
  (attempts.get(ip) || attempts.set(ip, []).get(ip)).push(Date.now());
  siteFailures.push(Date.now());
  if (siteFailures.length === SITE_WIDE) console.warn('[security] 50 wrong staff passwords in 15 minutes; password sign-in paused. Someone may be guessing it.');
}
setInterval(() => { const t = Date.now(); for (const [k, v] of attempts) if (v.every((x) => t - x > 15 * 60000)) attempts.delete(k); }, 15 * 60000).unref();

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
  // In development, list the demo accounts' emails as a reminder (they still need the password).
  const hints = process.env.NODE_ENV !== 'production' ? all(`SELECT u.email, u.role FROM users u LEFT JOIN people p ON p.id = u.person_id WHERE u.active = 1 AND (p.status IS NULL OR p.status != 'alumni') ORDER BY u.role DESC, u.email`) : [];
  res.render('admin/login', { title: 'Sign in', google: googleConfigured(), password: passwordLoginEnabled(), hints, next: req.query.next || '/admin', error: req.query.error, email: req.query.email || '' });
});

router.post('/login/password', async (req, res) => {
  if (!passwordLoginEnabled()) return res.status(404).send('Not found');
  const email = String(req.body.email || '').trim();
  const back = (err) => res.redirect(`/admin/login?error=${err}&email=${encodeURIComponent(email)}&next=${encodeURIComponent(safeNext(req.body.next))}`);
  const blocked = tooManyAttempts(req.ip);
  if (blocked) return back(blocked);
  // Wrong password and unknown email give the same answer, so a guesser can't tell when the password is right.
  if (!checkPassword(req.body.password)) { recordFailure(req.ip); return back('nomatch'); }
  const found = email && findOrBootstrap(email, '');
  const u = found && get(`SELECT u.* FROM users u LEFT JOIN people p ON p.id = u.person_id WHERE u.id = ? AND u.active = 1 AND (p.status IS NULL OR p.status != 'alumni')`, found.id);
  if (!u) { recordFailure(req.ip); return back('nomatch'); }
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
    const person = u.person_id && get('SELECT status FROM people WHERE id = ?', u.person_id);
    if (person && person.status === 'alumni') return res.redirect('/admin/login?error=alumni');
    if (!u.name && claims.name) run('UPDATE users SET name = ? WHERE id = ?', claims.name, u.id);
    await signIn(req, u);
    res.redirect(saved.next);
  } catch (e) {
    console.error('Google sign-in failed:', e.message);
    res.redirect('/admin/login?error=google');
  }
});

router.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/')));

module.exports = { sessionMiddleware, loadUser, csrf, requireUser, requireRole, router, googleConfigured, setPassword, checkPassword, passwordIsDefault, passwordLoginEnabled };
