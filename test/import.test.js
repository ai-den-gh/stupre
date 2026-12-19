// Archive import: WordPress export and CSV, against a throwaway database.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-import-test-'));
const env = { ...process.env, DATA_DIR: path.join(TMP, 'data') };
let server, base;

before(async () => {
  // Serve the fixture photo so --download-images has something to fetch.
  server = http.createServer((req, res) => {
    if (!req.url.startsWith('/photo')) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'image/png');
    res.end(fs.readFileSync(path.join(FIX, 'photo.png')));
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
  fs.writeFileSync(path.join(TMP, 'wp.xml'), fs.readFileSync(path.join(FIX, 'wordpress.xml'), 'utf8').replaceAll('IMGBASE', base));
});
after(() => { server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

const runImport = (...a) => new Promise((resolve, reject) => {
  const { execFile } = require('node:child_process');
  execFile(process.execPath, ['scripts/import.js', ...a], { cwd: ROOT, env }, (e, out) => (e ? reject(e) : resolve(out)));
});
const q = (sql) => {
  const d = new (require('node:sqlite').DatabaseSync)(path.join(TMP, 'data', 'paper.db'));
  try { return d.prepare(sql).all(); } finally { d.close(); }
};

test('WordPress export imports published posts with images, bylines and sections', async () => {
  const out = await runImport('wordpress', path.join(TMP, 'wp.xml'), '--download-images', '--section-map', 'Campus News=news');
  assert.match(out, /Imported 2, skipped 0, ignored 1 unpublished/);
  const rows = q(`SELECT s.slug, sec.slug AS section, s.is_opinion, s.featured_image_id, s.body, s.published_at,
    (SELECT group_concat(p.name, '|') FROM story_authors sa JOIN people p ON p.id = sa.person_id WHERE sa.story_id = s.id) AS authors
    FROM stories s JOIN sections sec ON sec.id = s.section_id ORDER BY s.slug`);
  const rally = rows.find((r) => r.slug === 'students-rally-for-longer-lunch');
  assert.strictEqual(rally.section, 'news');
  assert.strictEqual(rally.authors, 'Jane Doe');
  assert.strictEqual(rally.published_at, '2019-03-08T15:30:00.000Z');
  assert.ok(rally.featured_image_id, 'featured image downloaded');
  assert.ok(!rally.body.includes('script'), 'scripts removed');
  const types = JSON.parse(rally.body).map((b) => b.type);
  assert.deepStrictEqual(types, ['paragraph', 'image', 'heading', 'quote', 'paragraph']);
  assert.strictEqual(q('SELECT alt FROM media')[0].alt, 'Students at the rally');

  const column = rows.find((r) => r.slug === 'why-i-quit-social-media');
  assert.strictEqual(column.section, 'news', 'unmatched categories go to the default section');
  assert.strictEqual(column.is_opinion, 1, 'an Op-Ed category marks it as an opinion piece');
  assert.strictEqual(column.authors, 'Chris Lee|Pat Morgan');
  assert.deepStrictEqual(JSON.parse(column.body).map((b) => b.type), ['paragraph', 'paragraph', 'embed', 'paragraph']);
  assert.ok(q("SELECT status FROM people WHERE name = 'Chris Lee'")[0].status === 'alumni');
});

test('CSV imports and re-running skips stories already there', async () => {
  const out = await runImport('csv', path.join(FIX, 'stories.csv'));
  assert.match(out, /Imported 2/);
  const track = q("SELECT body, section_id FROM stories WHERE slug = 'track-team-wins-county-title'")[0];
  assert.strictEqual(JSON.parse(track.body).length, 2, 'blank line splits paragraphs');
  assert.match(JSON.parse(track.body)[1].html, /"We trained all winter," said the captain/);
  assert.match(await runImport('csv', path.join(FIX, 'stories.csv')), /Imported 0, skipped 2/);
});
