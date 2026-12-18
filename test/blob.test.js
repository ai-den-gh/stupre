// Vercel Blob mode, without contacting Vercel: checks which uploaded-file addresses the server accepts.
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-blob-'));
const env = { ...process.env, DATA_DIR, NODE_ENV: 'test', BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_Store42_notarealsecret' };
const node = (code) => JSON.parse(execFileSync(process.execPath, ['-e', `(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); })`], { cwd: ROOT, env, encoding: 'utf8' }).trim().split('\n').pop());

test('direct uploads accept only this site’s own Blob store, and only videos and PDFs', () => {
  const r = node(`
    await require('./src/db').ready(); await require('./src/bootstrap')();
    const { saveDirectUpload } = require('./src/media');
    const own = 'https://store42.public.blob.vercel-storage.com/uploads/1-issue-abc.pdf';
    const tryIt = async (info) => { try { const m = await saveDirectUpload(info, { caption: 'x' }, null); return m.filename; } catch (e) { return 'refused'; } };
    console.log(JSON.stringify({
      pdf: await tryIt({ url: own, name: 'issue.pdf', type: 'application/pdf', size: 1000 }),
      video: await tryIt({ url: own.replace('issue-abc.pdf', 'clip.mp4'), name: 'clip.mp4', type: 'video/mp4', size: 9 }),
      otherStore: await tryIt({ url: own.replace('store42', 'someone9'), name: 'issue.pdf', type: 'application/pdf', size: 1 }),
      image: await tryIt({ url: own.replace('.pdf', '.png'), name: 'p.png', type: 'image/png', size: 1 }),
      outsideUploads: await tryIt({ url: own.replace('/uploads/', '/other/'), name: 'issue.pdf', type: 'application/pdf', size: 1 }),
      url: require('./src/util').fileUrl(own),
    }));
  `);
  assert.strictEqual(r.pdf, 'https://store42.public.blob.vercel-storage.com/uploads/1-issue-abc.pdf');
  assert.match(r.video, /clip\.mp4$/);
  assert.strictEqual(r.otherStore, 'refused');
  assert.strictEqual(r.image, 'refused', 'photos must go through the server so they get resized');
  assert.strictEqual(r.outsideUploads, 'refused');
  assert.strictEqual(r.url, 'https://store42.public.blob.vercel-storage.com/uploads/1-issue-abc.pdf', 'Blob files are linked directly');
});
