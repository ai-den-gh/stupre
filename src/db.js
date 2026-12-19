// The database. Locally (development, tests, Docker) it's a SQLite file under DATA_DIR.
// On Vercel, where nothing written to disk is kept, set DATABASE_URL (and DATABASE_AUTH_TOKEN)
// to a Turso database, which speaks the same SQL. Every helper here is async.
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createClient } = require('@libsql/client');
const { ON_VERCEL } = require('./env');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
// Only addresses the database library understands. (Vercel's Postgres/Neon storage also sets DATABASE_URL,
// to a postgres:// address this site can't use; a Turso address is preferred, and anything else ignored.)
const usable = (u) => /^(libsql|https?|wss?|file):/i.test(u || '');
const DB_URL = [process.env.TURSO_DATABASE_URL, process.env.DATABASE_URL].find(usable) || 'file:' + path.join(DATA_DIR, 'paper.db');
const IGNORED_DB_URL = [process.env.TURSO_DATABASE_URL, process.env.DATABASE_URL].some((u) => u && !usable(u));
const LOCAL = DB_URL.startsWith('file:');
// On Vercel the disk can't be written, so without a Turso database the site can't run. Rather than
// crash, it opens an empty in-memory database and shows a setup page (see server.js).
const NEEDS_SETUP = ON_VERCEL && LOCAL;

if (LOCAL && !NEEDS_SETUP) {
  // A restore staged by `npm run restore` is swapped in here, before the database opens.
  // The current data is set aside in backups/before-restore-<time>, never deleted.
  const STAGED = path.join(DATA_DIR, 'restore');
  if (fs.existsSync(path.join(STAGED, 'paper.db')) && fs.existsSync(path.join(STAGED, 'READY'))) {
    const aside = path.join(DATA_DIR, 'backups', 'before-restore-' + new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(aside, { recursive: true });
    for (const f of ['paper.db', 'paper.db-wal', 'paper.db-shm', 'uploads']) {
      if (fs.existsSync(path.join(DATA_DIR, f))) fs.renameSync(path.join(DATA_DIR, f), path.join(aside, f));
    }
    fs.renameSync(path.join(STAGED, 'paper.db'), path.join(DATA_DIR, 'paper.db'));
    if (fs.existsSync(path.join(STAGED, 'uploads'))) fs.renameSync(path.join(STAGED, 'uploads'), UPLOAD_DIR);
    fs.rmSync(STAGED, { recursive: true, force: true });
    console.log(`[restore] Restored the backup. The data it replaced is in ${aside}`);
  }
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const client = createClient({ url: NEEDS_SETUP ? ':memory:' : DB_URL, authToken: process.env.TURSO_AUTH_TOKEN || process.env.DATABASE_AUTH_TOKEN });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS sections (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT '', color TEXT DEFAULT '', nav_order INTEGER DEFAULT 0,
  pinned_story_id INTEGER, in_nav INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, title TEXT DEFAULT '',
  masthead_role TEXT DEFAULT 'writer', grad_year INTEGER, bio TEXT DEFAULT '',
  photo_id INTEGER, email TEXT DEFAULT '', status TEXT DEFAULT 'active', sort_order INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'contributor', person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  active INTEGER DEFAULT 1, last_login TEXT, created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS user_sections (
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  section_id INTEGER REFERENCES sections(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, section_id)
);

CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY, filename TEXT NOT NULL, thumb TEXT, original_name TEXT, type TEXT NOT NULL,
  mime TEXT, width INTEGER, height INTEGER, size INTEGER, alt TEXT DEFAULT '', caption TEXT DEFAULT '',
  credit_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL, credit_text TEXT DEFAULT '',
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY, title TEXT DEFAULT '', slug TEXT UNIQUE, dek TEXT DEFAULT '',
  body TEXT DEFAULT '[]', body_text TEXT DEFAULT '', format TEXT DEFAULT 'standard',
  section_id INTEGER REFERENCES sections(id) ON DELETE SET NULL,
  featured_image_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft', publish_at TEXT, published_at TEXT, updated_at TEXT,
  is_opinion INTEGER DEFAULT 0, opinion_role TEXT DEFAULT '', seo_title TEXT DEFAULT '', seo_description TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  modified_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS stories_status ON stories(status, published_at);

CREATE TABLE IF NOT EXISTS story_authors (
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES people(id) ON DELETE CASCADE,
  position INTEGER DEFAULT 0, PRIMARY KEY (story_id, person_id)
);
CREATE TABLE IF NOT EXISTS story_tags (
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE, tag TEXT NOT NULL,
  PRIMARY KEY (story_id, tag)
);
CREATE TABLE IF NOT EXISTS corrections (
  id INTEGER PRIMARY KEY, story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE, text TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY, story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE, data TEXT NOT NULL,
  kind TEXT DEFAULT 'save', user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS story_comments (
  id INTEGER PRIMARY KEY, story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE, block_id TEXT,
  quote TEXT DEFAULT '', text TEXT NOT NULL, resolved INTEGER DEFAULT 0,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS status_log (
  id INTEGER PRIMARY KEY, story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
  from_status TEXT, to_status TEXT, note TEXT DEFAULT '',
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS print_issues (
  id INTEGER PRIMARY KEY, volume INTEGER, number INTEGER, date TEXT,
  cover_id INTEGER REFERENCES media(id) ON DELETE SET NULL, pdf_id INTEGER REFERENCES media(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS pages (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, body TEXT DEFAULT '[]',
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS homepage_layouts (
  kind TEXT PRIMARY KEY, data TEXT NOT NULL, updated_by INTEGER, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS tips (
  id INTEGER PRIMARY KEY, name TEXT DEFAULT '', email TEXT DEFAULT '', message TEXT NOT NULL,
  type TEXT DEFAULT 'tip', handled INTEGER DEFAULT 0,
  received_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS newsletter (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS views (
  story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE, day TEXT NOT NULL, count INTEGER DEFAULT 0,
  PRIMARY KEY (story_id, day)
);
CREATE TABLE IF NOT EXISTS emails (
  id INTEGER PRIMARY KEY, to_email TEXT, subject TEXT, body TEXT, sent INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', slug TEXT UNIQUE,
  intro TEXT DEFAULT '', data TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'draft',
  published_at TEXT, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  modified_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS games_status ON games(status, published_at);
-- Sign-in failures and form posts, for rate limits that work across many server instances.
CREATE TABLE IF NOT EXISTS rate_events (bucket TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS rate_events_bucket ON rate_events(bucket, at);

-- Reader extras (see engage.js). voter is a hash of the reader's cookie ID.
CREATE TABLE IF NOT EXISTS reactions (
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE, voter TEXT NOT NULL, emoji TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), PRIMARY KEY (story_id, voter)
);
CREATE TABLE IF NOT EXISTS polls (
  id INTEGER PRIMARY KEY, question TEXT NOT NULL DEFAULT '', options TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft', story_id INTEGER REFERENCES stories(id) ON DELETE SET NULL,
  closes_at TEXT, published_at TEXT, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS poll_votes (
  poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE, voter TEXT NOT NULL, choice INTEGER NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), PRIMARY KEY (poll_id, voter)
);
`;

const DEFAULT_SETTINGS = {
  site_name: 'PLSMS Student Press',
  tagline: 'The student newspaper',
  founded_year: '',
  accent_color: '#9b1c1c',
  opinion_color: '#f4f1ea',
  timezone: 'America/New_York',
  logo_id: '',
  footer_text: '',
  social_links: JSON.stringify([]),
  nav_extra: JSON.stringify([{ label: 'Multimedia', url: '/multimedia' }, { label: 'Print', url: '/print' }, { label: 'Games', url: '/games' }]),
  admin_can_publish: '0',
  allowed_domain: '',
};

// Helpers. Inside tx(), they run on the transaction automatically.
const now = () => new Date().toISOString();
const txStore = new AsyncLocalStorage();
const conn = () => txStore.getStore() || client;
const plain = (rs) => rs.rows.map((row) => { const o = {}; rs.columns.forEach((c) => { o[c] = row[c]; }); return o; });
const args = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
async function all(sql, ...p) { await ready(); return plain(await conn().execute({ sql, args: args(p) })); }
async function get(sql, ...p) { return (await all(sql, ...p))[0]; }
async function run(sql, ...p) {
  await ready();
  const r = await conn().execute({ sql, args: args(p) });
  return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid === undefined ? undefined : Number(r.lastInsertRowid) };
}
// Runs fn as one all-or-nothing transaction. fn is async and uses the normal helpers.
async function tx(fn) {
  await ready();
  if (txStore.getStore()) return fn(); // already inside one
  const t = await client.transaction('write');
  try {
    const r = await txStore.run(t, fn);
    await t.commit();
    return r;
  } catch (e) { await t.rollback().catch(() => {}); throw e; }
  finally { t.close(); }
}

// Create tables and apply small migrations once per process, before the first query.
let readyPromise = null;
function ready() {
  if (!readyPromise) {
    readyPromise = (async () => {
      if (LOCAL) await client.execute('PRAGMA journal_mode = WAL');
      await client.execute('PRAGMA foreign_keys = ON');
      await client.executeMultiple(SCHEMA);
      const addColumn = async (table, column, type) => {
        const cols = plain(await client.execute(`PRAGMA table_info(${table})`));
        if (!cols.some((c) => c.name === column)) await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      };
      // When the story text was last changed, and by whom (stops two people overwriting each other).
      await addColumn('stories', 'content_at', 'TEXT');
      await addColumn('stories', 'content_by', 'INTEGER');
      // Caption file (WebVTT) for uploaded videos.
      await addColumn('media', 'captions', 'TEXT');
    })().catch((e) => { readyPromise = null; throw e; });
  }
  return readyPromise;
}

// Settings are read on every page, so keep them for a few seconds instead of asking the database
// each time. On Vercel, a change shows up on other server instances within that time.
let settingsCache = null, settingsAt = 0;
async function getSettings() {
  if (settingsCache && Date.now() - settingsAt < 5000) return { ...settingsCache };
  const out = { ...DEFAULT_SETTINGS };
  for (const r of await all('SELECT key, value FROM settings')) out[r.key] = r.value;
  settingsCache = out; settingsAt = Date.now();
  return { ...out };
}
// The last settings read, for code that can't wait (date formatting in templates). Every page
// request reads fresh settings first, so this is at most a few seconds old.
const cachedSettings = () => settingsCache || DEFAULT_SETTINGS;
async function setSetting(key, value) {
  await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value ?? ''));
  settingsCache = null;
}

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'untitled';
}
async function uniqueSlug(table, base, exceptId) {
  let slug = slugify(base), i = 2;
  while (await get(`SELECT id FROM ${table} WHERE slug = ? AND id IS NOT ?`, slug, exceptId ?? null)) slug = `${slugify(base)}-${i++}`;
  return slug;
}

module.exports = { client, LOCAL, NEEDS_SETUP, IGNORED_DB_URL, DB_URL, DATA_DIR, UPLOAD_DIR, ready, get, all, run, tx, now, getSettings, cachedSettings, setSetting, slugify, uniqueSlug, DEFAULT_SETTINGS };
