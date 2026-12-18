// Nightly backup: a consistent copy of the database plus the uploads folder.
// Runs inside the server after 3 a.m. each day, or by hand with `npm run backup`. Keeps the last 14.
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR, UPLOAD_DIR } = require('../src/db');

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const KEEP = parseInt(process.env.BACKUP_KEEP || '14', 10);

function runBackup() {
  const day = new Date().toISOString().slice(0, 10);
  const dest = path.join(BACKUP_DIR, day);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  db.exec(`VACUUM INTO '${path.join(dest, 'paper.db').replace(/'/g, "''")}'`);
  fs.cpSync(UPLOAD_DIR, path.join(dest, 'uploads'), { recursive: true });
  const old = fs.readdirSync(BACKUP_DIR).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().slice(KEEP);
  for (const d of old) fs.rmSync(path.join(BACKUP_DIR, d), { recursive: true, force: true });
  return dest;
}

function runIfDue() {
  const day = new Date().toISOString().slice(0, 10);
  if (new Date().getHours() >= 3 && !fs.existsSync(path.join(BACKUP_DIR, day))) console.log('Backup written to', runBackup());
}

if (require.main === module) console.log('Backup written to', runBackup());
module.exports = { runBackup, runIfDue };
