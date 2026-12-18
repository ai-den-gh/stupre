// Backups and restores, on a throwaway data folder. Run with: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-backup-'));
const env = { ...process.env, DATA_DIR, NODE_ENV: 'test' };
// Runs async code in a fresh process (like a server restart) and returns its last line of output.
const node = (code) => execFileSync(process.execPath, ['-e', `(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); })`], { cwd: ROOT, env, encoding: 'utf8' }).trim().split('\n').pop();
const count = () => Number(node("console.log((await require('./src/db').get('SELECT COUNT(*) AS n FROM stories')).n)"));

test('backups share unchanged photos, download as .tar.gz, and restore cleanly', () => {
  execFileSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const stories = count();
  assert.ok(stories > 10);

  // Two backups on different days: the second copies only the new file.
  const r = JSON.parse(node(`
    const fs = require('fs'), b = require('./scripts/backup');
    const first = await b.runBackup(); const stats1 = b.runBackup.last;
    fs.renameSync(first, require('path').join(b.BACKUP_DIR, '2000-01-01'));
    fs.writeFileSync(require('./src/db').UPLOAD_DIR + '/added.webp', Buffer.alloc(3000, 7));
    const second = await b.runBackup();
    console.log(JSON.stringify({ stats1, stats2: b.runBackup.last, second }));`));
  assert.ok(r.stats1.copied > 0);
  assert.strictEqual(r.stats2.copied, 3000, 'only the new file is copied');
  assert.strictEqual(r.stats2.linked, r.stats1.copied, 'everything else is shared with the earlier backup');

  // The download archive opens with standard tar and holds the database and photos.
  const archive = path.join(DATA_DIR, 'download.tar.gz');
  node(`await new Promise((ok, fail) => require('./src/tar').tarGz(${JSON.stringify(r.second)}, 'site-backup', require('fs').createWriteStream(${JSON.stringify(archive)}), (e) => (e ? fail(e) : ok())));`);
  const listing = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' });
  assert.match(listing, /^site-backup\/paper\.db$/m);
  assert.match(listing, /^site-backup\/uploads\/added\.webp$/m);

  // Lose some stories, restore from the archive, "restart": they're back and the replaced data is kept.
  node("await require('./src/db').run(\"DELETE FROM stories WHERE status != 'published'\")");
  assert.ok(count() < stories);
  execFileSync(process.execPath, ['scripts/restore.js', archive], { cwd: ROOT, env, stdio: 'ignore' });
  assert.strictEqual(count(), stories, 'opening the database finishes the staged restore');
  const aside = fs.readdirSync(path.join(DATA_DIR, 'backups')).filter((d) => d.startsWith('before-restore-'));
  assert.strictEqual(aside.length, 1);
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'backups', aside[0], 'paper.db')));
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'uploads', 'added.webp')));

  // Something that isn't a backup is refused and changes nothing.
  fs.mkdirSync(path.join(DATA_DIR, 'junk'));
  fs.writeFileSync(path.join(DATA_DIR, 'junk', 'paper.db'), 'not a database');
  assert.throws(() => execFileSync(process.execPath, ['scripts/restore.js', path.join(DATA_DIR, 'junk')], { cwd: ROOT, env, stdio: 'pipe' }));
  assert.ok(!fs.existsSync(path.join(DATA_DIR, 'restore')));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
