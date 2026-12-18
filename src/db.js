// SQLite database (built into Node 22+). One file under DATA_DIR.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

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

const db = new DatabaseSync(path.join(DATA_DIR, 'paper.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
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
`);

// Small migrations for databases created by earlier versions.
function addColumn(table, column, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}
// When the story text was last changed, and by whom (used to stop two people overwriting each other).
addColumn('stories', 'content_at', 'TEXT');
addColumn('stories', 'content_by', 'INTEGER');
// Caption file (WebVTT) for uploaded videos.
addColumn('media', 'captions', 'TEXT');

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

// Helpers
const now = () => new Date().toISOString();
const get = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of all('SELECT key, value FROM settings')) out[r.key] = r.value;
  return out;
}
function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value ?? ''));
}

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'untitled';
}
function uniqueSlug(table, base, exceptId) {
  let slug = slugify(base), i = 2;
  while (get(`SELECT id FROM ${table} WHERE slug = ? AND id IS NOT ?`, slug, exceptId ?? null)) slug = `${slugify(base)}-${i++}`;
  return slug;
}

module.exports = { db, DATA_DIR, UPLOAD_DIR, get, all, run, tx, now, getSettings, setSetting, slugify, uniqueSlug, DEFAULT_SETTINGS };
