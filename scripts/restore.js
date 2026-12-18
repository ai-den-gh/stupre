// Restore from a backup: npm run restore -- <backup>
// <backup> is a nightly backup folder (e.g. /data/backups/2026-12-17) or a downloaded .tar.gz.
// This only stages the backup, so it's safe while the site runs. Restart the site to finish:
// on start-up it swaps the backup in and sets the current data aside (nothing is deleted).
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const STAGED = path.join(DATA_DIR, 'restore');
const fail = (msg) => { console.error('Restore not started: ' + msg); process.exit(1); };

const src = process.argv[2];
if (!src) fail('say which backup, e.g.  npm run restore -- /data/backups/2026-12-17');
if (!fs.existsSync(src)) fail(`${src} doesn't exist.`);

let folder = path.resolve(src), tmp = null;
if (/\.tar\.gz$|\.tgz$/.test(src)) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-'));
  execFileSync('tar', ['-xzf', path.resolve(src), '-C', tmp]);
  const top = fs.readdirSync(tmp);
  folder = top.length === 1 && !fs.existsSync(path.join(tmp, 'paper.db')) ? path.join(tmp, top[0]) : tmp;
}
const dbFile = path.join(folder, 'paper.db');
if (!fs.existsSync(dbFile)) fail(`${src} doesn't contain paper.db, so it isn't a backup from this site.`);

// Make sure it's a healthy database from this site before touching anything.
try {
  const d = new DatabaseSync(dbFile, { readOnly: true });
  const ok = d.prepare('PRAGMA integrity_check').get();
  const n = d.prepare('SELECT COUNT(*) AS n FROM stories').get().n;
  d.close();
  if (Object.values(ok)[0] !== 'ok') fail('the backup database is damaged. Try an older backup.');
  console.log(`Backup looks good: ${n} stories.`);
} catch (e) { fail('the backup database could not be read (' + e.message + ').'); }

fs.rmSync(STAGED, { recursive: true, force: true });
fs.mkdirSync(STAGED, { recursive: true });
fs.copyFileSync(dbFile, path.join(STAGED, 'paper.db'));
if (fs.existsSync(path.join(folder, 'uploads'))) fs.cpSync(path.join(folder, 'uploads'), path.join(STAGED, 'uploads'), { recursive: true });
fs.writeFileSync(path.join(STAGED, 'READY'), new Date().toISOString()); // written last: a half-copied restore is ignored
if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
console.log('Staged. Now restart the site to finish the restore. Until then nothing has changed.');
