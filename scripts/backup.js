// Nightly backup: a consistent copy of the database plus the uploads folder.
// Runs inside the server after 3 a.m. each day, or by hand with `npm run backup`. Keeps the last 14.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createClient } = require('@libsql/client');
const { client, LOCAL, ready, DATA_DIR, UPLOAD_DIR } = require('../src/db');

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const KEEP = parseInt(process.env.BACKUP_KEEP || '14', 10);

// Copy a folder, but for files unchanged since the previous backup (same size and time),
// make a hard link to that copy instead: it takes no extra disk space. Uploads rarely change,
// so 14 nightly backups cost about one copy of the uploads plus whatever was added.
function copyDir(src, dst, prev, stats) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name), d = path.join(dst, ent.name), p = prev && path.join(prev, ent.name);
    if (ent.isDirectory()) { copyDir(s, d, p, stats); continue; }
    if (!ent.isFile()) continue;
    const st = fs.statSync(s);
    let linked = false;
    if (p && fs.existsSync(p)) {
      const ps = fs.statSync(p);
      if (ps.size === st.size && Math.abs(ps.mtimeMs - st.mtimeMs) < 1000) {
        try { fs.linkSync(p, d); linked = true; } catch { /* disk without hard links: copy instead */ }
      }
    }
    if (!linked) { fs.copyFileSync(s, d); fs.utimesSync(d, st.atime, st.mtime); stats.copied += st.size; }
    else stats.linked += st.size;
  }
}

// A remote (Turso) database can't be copied with VACUUM INTO a local file, so copy it table by table
// into a new SQLite file: same tables, indexes and rows.
async function copyRemoteDatabase(file) {
  const out = createClient({ url: 'file:' + file });
  try {
    const objects = (await client.execute("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_litestream%' AND name NOT LIKE 'libsql_%' ORDER BY type = 'table' DESC")).rows;
    for (const o of objects.filter((x) => x.type === 'table')) {
      await out.execute(o.sql);
      for (let offset = 0; ; offset += 500) {
        const rs = await client.execute({ sql: `SELECT * FROM "${o.name}" LIMIT 500 OFFSET ${offset}` });
        if (!rs.rows.length) break;
        const cols = rs.columns.map((c) => `"${c}"`).join(', ');
        const marks = rs.columns.map(() => '?').join(', ');
        await out.batch(rs.rows.map((r) => ({ sql: `INSERT INTO "${o.name}" (${cols}) VALUES (${marks})`, args: rs.columns.map((c) => r[c]) })), 'write');
        if (rs.rows.length < 500) break;
      }
    }
    for (const o of objects.filter((x) => x.type !== 'table')) await out.execute(o.sql);
  } finally { out.close(); }
}

// Returns the backup folder. Locally: into BACKUP_DIR, with uploads, keeping the last 14.
// With a remote database (Vercel): a one-off folder in the temp directory holding just the
// database, since uploads live in Vercel Blob; the caller deletes it after use.
async function runBackup() {
  await ready();
  const day = new Date().toISOString().slice(0, 10);
  if (!LOCAL) {
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-'));
    const named = path.join(dest, day);
    fs.mkdirSync(named);
    await copyRemoteDatabase(path.join(named, 'paper.db'));
    runBackup.last = { copied: 0, linked: 0 };
    return named;
  }
  // A second backup on the same day gets its own folder (2026-12-18-153000) instead of replacing
  // the first, which may hold something deleted since.
  let name = day;
  for (let i = 1; fs.existsSync(path.join(BACKUP_DIR, name)); i++) {
    name = day + '-' + new Date().toISOString().slice(11, 19).replace(/:/g, '') + (i > 1 ? String(i) : '');
  }
  const dest = path.join(BACKUP_DIR, name);
  fs.rmSync(dest, { recursive: true, force: true });
  const prev = listBackups()[0];
  fs.mkdirSync(dest, { recursive: true });
  await client.execute(`VACUUM INTO '${path.join(dest, 'paper.db').replace(/'/g, "''")}'`);
  const stats = { copied: 0, linked: 0 };
  if (fs.existsSync(UPLOAD_DIR)) copyDir(UPLOAD_DIR, path.join(dest, 'uploads'), prev && path.join(BACKUP_DIR, prev, 'uploads'), stats);
  runBackup.last = stats;
  const old = listBackups().slice(KEEP);
  for (const d of old) fs.rmSync(path.join(BACKUP_DIR, d), { recursive: true, force: true });
  return dest;
}

// Backup folder names (YYYY-MM-DD, or YYYY-MM-DD-HHMMSS for extra ones that day), newest first.
function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter((d) => /^\d{4}-\d{2}-\d{2}(-\d{6,9})?$/.test(d) && fs.existsSync(path.join(BACKUP_DIR, d, 'paper.db'))).sort().reverse();
}

// Nightly, for a local database only (on Vercel there's no disk to keep backups on).
let running = false;
async function runIfDue() {
  const day = new Date().toISOString().slice(0, 10);
  if (!LOCAL || running || new Date().getHours() < 3 || fs.existsSync(path.join(BACKUP_DIR, day, 'paper.db'))) return;
  running = true;
  try { console.log('Backup written to', await runBackup()); } finally { running = false; }
}

if (require.main === module) runBackup().then((d) => console.log('Backup written to', d), (e) => { console.error(e); process.exit(1); });
module.exports = { runBackup, runIfDue, listBackups, copyRemoteDatabase, BACKUP_DIR };
