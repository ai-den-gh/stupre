// Nightly backup: a consistent copy of the database plus the uploads folder.
// Runs inside the server after 3 a.m. each day, or by hand with `npm run backup`. Keeps the last 14.
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR, UPLOAD_DIR } = require('../src/db');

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

function runBackup() {
  const day = new Date().toISOString().slice(0, 10);
  const dest = path.join(BACKUP_DIR, day);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const prev = listBackups().filter((d) => d !== day)[0];
  db.exec(`VACUUM INTO '${path.join(dest, 'paper.db').replace(/'/g, "''")}'`);
  const stats = { copied: 0, linked: 0 };
  if (fs.existsSync(UPLOAD_DIR)) copyDir(UPLOAD_DIR, path.join(dest, 'uploads'), prev && path.join(BACKUP_DIR, prev, 'uploads'), stats);
  runBackup.last = stats;
  const old = listBackups().slice(KEEP);
  for (const d of old) fs.rmSync(path.join(BACKUP_DIR, d), { recursive: true, force: true });
  return dest;
}

// Backup folder names (YYYY-MM-DD), newest first.
function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(BACKUP_DIR, d, 'paper.db'))).sort().reverse();
}

function runIfDue() {
  const day = new Date().toISOString().slice(0, 10);
  if (new Date().getHours() >= 3 && !fs.existsSync(path.join(BACKUP_DIR, day))) console.log('Backup written to', runBackup());
}

if (require.main === module) console.log('Backup written to', runBackup());
module.exports = { runBackup, runIfDue, listBackups, BACKUP_DIR };
