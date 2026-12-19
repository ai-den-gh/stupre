// End-to-end checks of the publishing rules. Runs the real server against a throwaway database.
// Run with: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-test-'));
const PORT = 3900 + Math.floor(Math.random() * 90);
const B = `http://localhost:${PORT}`;
const env = { ...process.env, DATA_DIR, PORT: String(PORT), NODE_ENV: 'test', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', ADMIN_EMAILS: '' };
let server;

before(async () => {
  execFileSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env, stdio: 'ignore' });
  server = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: process.env.TEST_SERVER_LOG ? 'inherit' : 'ignore' }); // TEST_SERVER_LOG=1 shows server errors
  for (let i = 0; i < 50; i++) {
    try { await fetch(B + '/'); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});
after(() => { server.kill(); fs.rmSync(DATA_DIR, { recursive: true, force: true }); });

// Direct database access for checks and setup. With TURSO_DATABASE_URL set, the whole suite runs
// against that database server instead of a local file (each query runs in a child process).
const REMOTE = /^(libsql|https?|wss?):/.test(process.env.TURSO_DATABASE_URL || '');
const remoteQuery = (mode, sql, params) => JSON.parse(execFileSync(process.execPath, ['-e', `
  const { createClient } = require('@libsql/client');
  const [mode, sql, params] = JSON.parse(process.argv[1]);
  const c = createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });
  c.execute({ sql, args: params }).then((r) => {
    const rows = r.rows.map((row) => Object.fromEntries(r.columns.map((k, i) => [k, typeof row[i] === 'bigint' ? Number(row[i]) : row[i]])));
    console.log(JSON.stringify(mode === 'all' ? rows : mode === 'get' ? (rows[0] ?? null) : { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid === undefined ? undefined : Number(r.lastInsertRowid) }));
  });`, JSON.stringify([mode, sql, params])], { cwd: ROOT, env, encoding: 'utf8' })) ?? undefined;
const db = () => (REMOTE
  ? { prepare: (sql) => ({ get: (...p) => remoteQuery('get', sql, p), all: (...p) => remoteQuery('all', sql, p), run: (...p) => remoteQuery('run', sql, p) }), close() {} }
  : new (require('node:sqlite').DatabaseSync)(path.join(DATA_DIR, 'paper.db')));
const q = (sql, ...p) => { const d = db(); try { return d.prepare(sql).get(...p); } finally { d.close(); } };

// A signed-in browser: keeps its cookie and CSRF token.
async function as(email, password) {
  const s = { cookie: '', token: '', password };
  const keep = (r) => { const c = r.headers.get('set-cookie'); if (c) s.cookie = c.split(';')[0]; return r; };
  s.get = (url) => fetch(B + url, { headers: { cookie: s.cookie }, redirect: 'manual' }).then(keep);
  s.post = (url, data) => fetch(B + url, {
    method: 'POST', redirect: 'manual',
    headers: { cookie: s.cookie, 'content-type': 'application/x-www-form-urlencoded', 'x-csrf-token': s.token },
    body: new URLSearchParams({ _csrf: s.token, ...data }),
  }).then(keep);
  const page = await (await s.get('/admin/login')).text();
  s.token = /name="_csrf" value="([^"]+)/.exec(page)[1];
  if (email) {
    const login = await s.post('/admin/login/password', { email, password: s.password || 'PLSMS', next: '/admin' });
    const r = await s.get('/admin');
    const m = /name="csrf" content="([^"]+)/.exec(await r.text());
    if (!m) throw new Error(`${email} couldn't sign in: login → ${login.status} ${where(login)}, dashboard → ${r.status} ${where(r)}`);
    s.token = m[1];
  }
  return s;
}
const where = (r) => r.headers.get('location') || '';
const fields = (title, sectionSlug, personId) => ({
  title, section_id: q('SELECT id FROM sections WHERE slug = ?', sectionSlug).id, 'authors[]': personId,
  body: JSON.stringify([{ id: 'a', type: 'paragraph', html: 'Body text <script>bad()</script>' }]),
});

test('public pages load', async () => {
  for (const u of ['/', '/news', '/tech', '/staff', '/print', '/multimedia', '/search?q=board', '/about', '/contact', '/feed.xml', '/sitemap.xml', '/games']) {
    assert.strictEqual((await fetch(B + u)).status, 200, u);
  }
  assert.strictEqual((await fetch(B + '/no-such-page')).status, 404);
});

test('drafts, review, changes and publishing follow the roles', async () => {
  const ava = await as('ava@example.edu');
  const avaPerson = q("SELECT person_id FROM users WHERE email = 'ava@example.edu'").person_id;
  const id = where(await ava.post('/admin/stories/new', {})).split('/').pop();
  const f = fields('Workflow test story', 'news', avaPerson);

  assert.strictEqual((await ava.post(`/admin/stories/${id}`, { ...f, action: 'publish' })).status, 403, 'contributor cannot publish');
  assert.match(where(await ava.post(`/admin/stories/${id}`, { ...f, action: 'submit' })), /submitted/);
  assert.strictEqual((await ava.post(`/admin/stories/${id}`, { ...f, action: 'save' })).status, 403, 'locked while in review');

  const priya = await as('priya@example.edu'); // tech editor
  assert.strictEqual((await priya.post(`/admin/stories/${id}`, { action: 'publish' })).status, 403, 'other section editor cannot publish');

  const adviser = await as('adviser@example.edu'); // admin, publishing off by default
  assert.strictEqual((await adviser.post(`/admin/stories/${id}`, { action: 'publish' })).status, 403, 'admin cannot publish by default');

  const daniel = await as('daniel@example.edu'); // news editor
  assert.match(where(await daniel.post(`/admin/stories/${id}`, { ...f, action: 'request_changes', note: 'Add a source' })), /changes/);
  assert.strictEqual(q('SELECT COUNT(*) AS n FROM emails WHERE to_email = ? AND subject LIKE ?', 'ava@example.edu', '%Changes requested%').n, 1);
  assert.match(where(await daniel.post(`/admin/stories/${id}`, { ...f, action: 'publish' })), /published/);

  const s = q('SELECT * FROM stories WHERE id = ?', id);
  assert.strictEqual(s.status, 'published');
  assert.ok(!s.body.includes('<script'), 'body is sanitized');
  assert.strictEqual((await fetch(`${B}/news/${s.slug}`)).status, 200);
  const log = q("SELECT group_concat(to_status, ',') AS l FROM status_log WHERE story_id = ?", id).l;
  assert.strictEqual(log, 'draft,review,changes,published');

  assert.match(where(await daniel.post(`/admin/stories/${id}`, { action: 'unpublish' })), /unpublished/);
  assert.strictEqual((await fetch(`${B}/news/${s.slug}`)).status, 404);
  assert.strictEqual((await daniel.post(`/admin/stories/${id}/delete`, {})).status, 403, 'only admins delete');
});

test('a section editor cannot publish by moving a story into another section', async () => {
  const daniel = await as('daniel@example.edu');
  const person = q("SELECT person_id FROM users WHERE email = 'daniel@example.edu'").person_id;
  const id = where(await daniel.post('/admin/stories/new', {})).split('/').pop();
  const r = await daniel.post(`/admin/stories/${id}`, { ...fields('Sneaky sports story', 'sports', person), action: 'publish' });
  assert.notStrictEqual(q('SELECT status FROM stories WHERE id = ?', id).status, 'published');
  assert.ok(r.status === 403 || /error=/.test(where(r)));
});

test('scheduled stories publish when due', async () => {
  const maya = await as('maya@example.edu');
  const id = q("SELECT id FROM stories WHERE status = 'scheduled'").id;
  const d = db(); d.prepare("UPDATE stories SET publish_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id); d.close();
  // The server checks every 30 s; call the same function directly against the test database.
  execFileSync(process.execPath, ['-e', "require('./src/stories').publishDue()"], { cwd: ROOT, env });
  assert.strictEqual(q('SELECT status FROM stories WHERE id = ?', id).status, 'published');
  assert.strictEqual((await maya.get('/admin')).status, 200);
});

test('admin-only and editor-only pages are protected', async () => {
  const ava = await as('ava@example.edu');
  for (const u of ['/admin/homepage', '/admin/sections', '/admin/users', '/admin/inbox']) assert.strictEqual((await ava.get(u)).status, 403, u);
  const maya = await as('maya@example.edu');
  assert.strictEqual((await maya.get('/admin/homepage')).status, 200);
  assert.strictEqual((await maya.get('/admin/users')).status, 403);
  const anon = await as(null);
  assert.match(where(await anon.get('/admin/stories')), /\/admin\/login/);
});

test('forms need a CSRF token', async () => {
  const maya = await as('maya@example.edu');
  const r = await fetch(B + '/admin/stories/new', { method: 'POST', headers: { cookie: maya.cookie }, redirect: 'manual' });
  assert.strictEqual(r.status, 403);
});

test('alumni lose admin access', async () => {
  const sam = await as('sam@example.edu');
  assert.strictEqual((await sam.get('/admin')).status, 200);
  const d = db(); d.prepare("UPDATE people SET status = 'alumni' WHERE id = (SELECT person_id FROM users WHERE email = 'sam@example.edu')").run(); d.close();
  assert.match(where(await sam.get('/admin')), /login/);
  assert.strictEqual((await fetch(B + '/author/sam-whitfield')).status, 200, 'author page stays up');
});

test('a new tip alerts the editor-in-chief without putting the message in email', async () => {
  const v = await as(null);
  const before = q("SELECT COUNT(*) AS n FROM emails WHERE to_email = 'maya@example.edu' AND subject LIKE '%New news tip%'").n;
  assert.strictEqual((await v.post('/contact', { message: 'Secret tip about the budget', type: 'tip' })).status, 200);
  assert.strictEqual(q("SELECT COUNT(*) AS n FROM emails WHERE to_email = 'maya@example.edu' AND subject LIKE '%New news tip%'").n, before + 1, 'exactly one new alert');
  const mail = q("SELECT * FROM emails WHERE to_email = 'maya@example.edu' AND subject LIKE '%New news tip%' ORDER BY id DESC LIMIT 1");
  assert.ok(mail, 'editor-in-chief is told');
  assert.ok(!mail.body.includes('Secret tip'), 'the tip itself stays in the inbox');
  assert.strictEqual(q("SELECT COUNT(*) AS n FROM emails WHERE to_email = 'ava@example.edu' AND subject LIKE '%New news tip%'").n, 0);
});


test('tip form saves messages and limits floods', async () => {
  const v = await as(null);
  // Earlier tests may have used some of this address's 5 posts, so send until refused.
  let accepted = 0, refused = false;
  for (let i = 0; i < 6 && !refused; i++) {
    const st = (await v.post('/contact', { message: 'tip ' + i, type: 'tip' })).status;
    if (st === 200) accepted++; else { assert.strictEqual(st, 429); refused = true; }
  }
  assert.ok(refused, 'a sixth post within 10 minutes is refused');
  assert.ok(accepted >= 1 && accepted <= 5);
  assert.strictEqual(q("SELECT COUNT(*) AS n FROM tips WHERE message LIKE 'tip %'").n, accepted, 'accepted tips are saved');
});

test('staff sign in with their email and the shared password', async () => {
  const v = await as(null);
  let r = await v.post('/admin/login/password', { email: 'maya@example.edu', password: 'wrong' });
  assert.match(where(r), /error=nomatch/);
  r = await v.post('/admin/login/password', { email: 'nobody@example.edu', password: 'PLSMS' });
  assert.match(where(r), /error=nomatch/, 'unknown email is refused, with the same message as a wrong password');
  r = await v.post('/admin/login/password', { email: 'maya@example.edu', password: 'PLSMS' });
  assert.strictEqual(where(r), '/admin');
  assert.strictEqual((await v.get('/admin')).status, 200);
  assert.ok(!(await (await fetch(B + '/admin/login')).text()).includes('user_id'), 'no account picker that skips the password');
  const stored = q("SELECT value FROM settings WHERE key = 'password_hash'").value;
  assert.ok(!stored.includes('PLSMS'), 'password is stored hashed');
});

test('an admin can change the password', async () => {
  const admin = await as('adviser@example.edu');
  const post = (data) => fetch(`${B}/admin/settings?_csrf=${admin.token}`, { method: 'POST', redirect: 'manual', headers: { cookie: admin.cookie }, body: Object.entries(data).reduce((f, [k, v]) => (f.append(k, v), f), new FormData()) });
  assert.match((await post({ new_password: 'abc', confirm_password: 'abc' })).headers.get('location'), /error=/, 'too short');
  assert.match((await post({ new_password: 'longer-secret', confirm_password: 'different' })).headers.get('location'), /error=/, 'must match');
  assert.match((await post({ new_password: 'longer-secret', confirm_password: 'longer-secret' })).headers.get('location'), /saved=settings/);
  const old = await as(null);
  assert.match(where(await old.post('/admin/login/password', { email: 'maya@example.edu', password: 'PLSMS' })), /error=nomatch/);
  const fresh = await as('maya@example.edu', 'longer-secret');
  assert.strictEqual((await fresh.get('/admin')).status, 200);
  // Contributors can't change it.
  const ava = await as('ava@example.edu', 'longer-secret');
  const r = await fetch(`${B}/admin/settings?_csrf=${ava.token}`, { method: 'POST', redirect: 'manual', headers: { cookie: ava.cookie }, body: new FormData() });
  assert.strictEqual(r.status, 403);
  await post({ new_password: 'PLSMS', confirm_password: 'PLSMS' }); // put it back for other tests
});

test('two people editing at once: the second save is stopped and kept, not lost', async () => {
  const ava = await as('ava@example.edu');
  const daniel = await as('daniel@example.edu');
  const avaPerson = q("SELECT person_id FROM users WHERE email = 'ava@example.edu'").person_id;
  const id = where(await ava.post('/admin/stories/new', {})).split('/').pop();
  // Ava puts it in News (so the News editor can open it), then both open the editor.
  await ava.post(`/admin/stories/${id}`, { ...fields('First draft', 'news', avaPerson), action: 'save' });
  const base = q('SELECT content_at FROM stories WHERE id = ?', id).content_at;
  const f = (title) => ({ ...fields(title, 'news', avaPerson), base_content: base });
  const auto = (who, data) => fetch(`${B}/admin/stories/${id}/autosave`, { method: 'POST', headers: { cookie: who.cookie, 'x-csrf-token': who.token, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });

  let r = await auto(daniel, f('Daniel’s headline'));
  assert.strictEqual(r.status, 200);
  const danielAt = (await r.json()).content_at;

  r = await auto(ava, f('Ava’s headline'));
  assert.strictEqual(r.status, 409, 'Ava started from the old version');
  assert.match((await r.json()).conflict, /Daniel Reyes/);
  assert.strictEqual(q('SELECT title FROM stories WHERE id = ?', id).title, 'Daniel’s headline', 'Daniel’s work was not overwritten');
  const kept = q("SELECT data FROM revisions WHERE story_id = ? AND kind = 'conflict'", id);
  assert.match(kept.data, /Ava’s headline/, 'Ava’s version is kept in the history');

  r = await ava.post(`/admin/stories/${id}`, { ...f('Ava’s headline'), action: 'save' });
  assert.match(where(r), /error=.*changed%20this%20story/, 'manual save is stopped too');

  // Saving from the latest version works, and the same person in two tabs is not a conflict.
  r = await auto(daniel, { ...f('Daniel again'), base_content: danielAt });
  assert.strictEqual(r.status, 200);
  r = await auto(daniel, { ...f('Daniel from another tab'), base_content: danielAt });
  assert.strictEqual(r.status, 200);
});

test('an editor can clear a publish time', async () => {
  const daniel = await as('daniel@example.edu');
  const person = q("SELECT person_id FROM users WHERE email = 'daniel@example.edu'").person_id;
  const id = where(await daniel.post('/admin/stories/new', {})).split('/').pop();
  await daniel.post(`/admin/stories/${id}`, { ...fields('Timed story', 'news', person), publish_at: '2031-05-01T08:00', action: 'save' });
  assert.ok(q('SELECT publish_at FROM stories WHERE id = ?', id).publish_at);
  await daniel.post(`/admin/stories/${id}`, { ...fields('Timed story', 'news', person), publish_at: '', action: 'save' });
  assert.strictEqual(q('SELECT publish_at FROM stories WHERE id = ?', id).publish_at, null);
});

test('submitting a story emails the section editor and the editor-in-chief, not the writer', async () => {
  const ava = await as('ava@example.edu');
  const person = q("SELECT person_id FROM users WHERE email = 'ava@example.edu'").person_id;
  const id = where(await ava.post('/admin/stories/new', {})).split('/').pop();
  await ava.post(`/admin/stories/${id}`, { ...fields('Story for review email', 'sports', person), action: 'submit' });
  const to = (who) => q("SELECT COUNT(*) AS n FROM emails WHERE to_email = ? AND subject LIKE '%Ready for review: Story for review email%'", who).n;
  assert.strictEqual(to('leo@example.edu'), 1, 'sports editor');
  assert.strictEqual(to('maya@example.edu'), 1, 'editor-in-chief');
  assert.strictEqual(to('daniel@example.edu'), 0, 'news editor is not bothered');
  assert.strictEqual(to('ava@example.edu'), 0, 'not the writer');
});

test('section colors show only when they are readable', async () => {
  const d = db(); d.prepare("UPDATE sections SET color = '#1d6b3a' WHERE slug = 'sports'").run(); d.prepare("UPDATE sections SET color = '#f5d000' WHERE slug = 'arts'").run(); d.close();
  const html = await (await fetch(B + '/')).text();
  assert.match(html, /border-top-color:#1d6b3a/);
  assert.ok(!html.includes('#f5d000'), 'a yellow too light for white text is not used');
});

test('changing the password signs everyone else out', async () => {
  const admin = await as('adviser@example.edu');
  const maya = await as('maya@example.edu');
  assert.strictEqual((await maya.get('/admin')).status, 200);
  const change = (pw) => { const f = new FormData(); f.append('new_password', pw); f.append('confirm_password', pw); return fetch(`${B}/admin/settings?_csrf=${admin.token}`, { method: 'POST', redirect: 'manual', headers: { cookie: admin.cookie }, body: f }); };
  await change('graduation-2027');
  assert.match(where(await maya.get('/admin')), /login/, 'Maya has to sign in again');
  assert.strictEqual((await admin.get('/admin')).status, 200, 'the admin who changed it stays signed in');
  await change('PLSMS');
});

test('search finds all the words in any order, headline matches first', async () => {
  const titles = async (q) => [...(await (await fetch(B + '/search?q=' + encodeURIComponent(q))).text()).matchAll(/class="card-hed"><a href="[^"]*">([^<]*)/g)].map((m) => m[1]);
  assert.deepStrictEqual(await titles('ban phone'), await titles('phone ban'));
  assert.ok((await titles('ban phone')).some((t) => /phone ban/i.test(t)));
  const board = await titles('board');
  assert.match(board[0], /board/i, 'a headline match comes first');
  assert.deepStrictEqual(await titles('100% a_b'), [], 'wildcard characters are taken literally');
});

test('videos take captions (SRT is converted to WebVTT) and readers get them', async () => {
  const d = db();
  fs.writeFileSync(path.join(DATA_DIR, 'uploads', 'clip.mp4'), 'not really a video');
  const mid = d.prepare("INSERT INTO media (filename, original_name, type, mime, alt) VALUES ('clip.mp4', 'clip.mp4', 'video', 'video/mp4', '')").run().lastInsertRowid;
  const sid = d.prepare("INSERT INTO stories (title, slug, body, section_id, status, published_at, format) VALUES ('Video story', 'video-story', ?, (SELECT id FROM sections WHERE slug = 'news'), 'published', ?, 'video')")
    .run(JSON.stringify([{ id: 'v', type: 'image', media_id: Number(mid) }]), new Date().toISOString()).lastInsertRowid;
  d.close();
  const nora = await as('nora@example.edu');
  const send = (name, text) => { const f = new FormData(); f.append('captions', new Blob([text]), name); return fetch(`${B}/admin/media/${mid}/captions?_csrf=${nora.token}`, { method: 'POST', redirect: 'manual', headers: { cookie: nora.cookie }, body: f }); };

  assert.match((await send('notes.txt', 'just some notes')).headers.get('location'), /error=/, 'non-caption files are refused');
  assert.match((await send('clip.srt', '1\r\n00:00:01,000 --> 00:00:03,500\r\nHello, readers.\r\n')).headers.get('location'), /saved=captions/);
  const vtt = fs.readFileSync(path.join(DATA_DIR, 'uploads', 'clip.vtt'), 'utf8');
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /00:00:01\.000 --> 00:00:03\.500/);

  const page = await (await fetch(`${B}/news/video-story`)).text();
  assert.match(page, /<track kind="captions" src="\/uploads\/clip\.vtt"/);
  const track = await fetch(`${B}/uploads/clip.vtt`);
  assert.match(track.headers.get('content-type'), /text\/vtt/);
  assert.ok(sid);
});

test('the WordPress export can be imported again without losing stories', async () => {
  const admin = await as('adviser@example.edu');
  const r = await admin.get('/admin/export/wordpress.xml');
  assert.strictEqual(r.status, 200);
  const file = path.join(DATA_DIR, 'export.xml');
  fs.writeFileSync(file, await r.text());
  const json = JSON.parse(await (await admin.get('/admin/export/content.json')).text());
  assert.ok(json.stories.length > 10 && json.people.length && json.pages.length);
  const other = path.join(DATA_DIR, 'roundtrip');
  execFileSync(process.execPath, ['scripts/import.js', 'wordpress', file], { cwd: ROOT, env: { ...env, DATA_DIR: other, TURSO_DATABASE_URL: '', DATABASE_URL: '' }, stdio: 'ignore' });
  const d2 = new (require('node:sqlite').DatabaseSync)(path.join(other, 'paper.db'));
  const back = d2.prepare("SELECT slug, title, published_at FROM stories ORDER BY slug").all(); d2.close();
  const orig = (() => { const d = db(); try { return d.prepare("SELECT slug, title, published_at FROM stories WHERE status = 'published' ORDER BY slug").all(); } finally { d.close(); } })();
  assert.deepStrictEqual(back.map((s) => [s.slug, s.title, s.published_at.slice(0, 16)]), orig.map((s) => [s.slug, s.title, s.published_at.slice(0, 16)]));
  assert.strictEqual((await (await as('ava@example.edu')).get('/admin/export/content.json')).status, 403, 'admins only');
});

test('an admin can remove a newsletter subscriber', async () => {
  const d = db(); d.prepare("INSERT OR IGNORE INTO newsletter (email) VALUES ('reader@example.com')").run(); d.close();
  const admin = await as('adviser@example.edu');
  assert.match(where(await admin.post('/admin/newsletter/remove', { email: 'Reader@Example.com' })), /saved=unsubscribed/, 'case does not matter');
  assert.strictEqual(q("SELECT COUNT(*) AS n FROM newsletter WHERE email = 'reader@example.com'").n, 0);
  assert.match(where(await admin.post('/admin/newsletter/remove', { email: 'nobody@example.com' })), /error=/);
});

test('games: editors make puzzles, readers play them, broken puzzles never go live', async () => {
  const G = require('../src/games');
  // Builders: every hidden word is really in the grid, crossword numbering follows the grid.
  const ws = G.buildWordSearch(['headline', 'byline', 'scoop', 'quote'], 10, { hard: true, seed: 42 });
  assert.deepStrictEqual(ws.errors, []);
  for (const p of ws.data.placements) {
    const got = [...p.word].map((_, k) => ws.data.rows[p.r + p.dr * k][p.c + p.dc * k]).join('');
    assert.strictEqual(got, p.word);
  }
  assert.deepStrictEqual(G.buildWordSearch(['headline', 'byline', 'scoop'], 10, { seed: 42 }).data.rows,
    G.buildWordSearch(['scoop', 'headline', 'byline'], 10, { seed: 42 }).data.rows, 'same words and seed give the same grid');
  assert.match(G.buildWordSearch(['newspapers', 'ab', 'cd'], 8).errors.join(' '), /three words|longer than the grid/);
  // Random filler never spells a blocked word (sample: 'porn', ROT13 'CBEA'); an editor's own word is left alone.
  const bad = 'CBEA'.replace(/[A-Z]/g, (ch) => String.fromCharCode(((ch.charCodeAt(0) - 52) % 26) + 65));
  const flat = ['X' + bad, 'ABCDE', 'ABCDE', 'ABCDE', 'ABCDE'];
  const none = flat.map((r) => [...r].map(() => false));
  assert.ok(G.hasBlockedWord(flat, none));
  assert.ok(!G.hasBlockedWord(flat, flat.map((r, i) => [...r].map((_, c) => i === 0 && c > 0))));
  assert.ok(!G.hasBlockedWord(['ABCDE', 'FGHIJ', 'KLMNO', 'PRSTU', 'WYABC'], none));
  const xw = G.parseCrosswordGrid('ADORE\nR#T#S\nGATES\nU#E#A\nEARLY');
  assert.deepStrictEqual(xw.errors, []);
  assert.deepStrictEqual(xw.across.map((e) => e.num + e.answer), ['1ADORE', '4GATES', '5EARLY']);
  assert.deepStrictEqual(xw.down.map((e) => e.num + e.answer), ['1ARGUE', '2OTTER', '3ESSAY']);
  assert.match(G.parseCrosswordGrid('CAT\nA##\nB#X').errors.join(' '), /row 3, column 3 isn’t part of any word/);
  assert.match(G.parseCrosswordGrid('CAT\n###\nDOG').errors.join(' '), /both across and down/);

  // Demo games are live, and the nav and homepage link to them.
  const home = await (await fetch(B + '/')).text();
  assert.match(home, /href="\/games"/);
  assert.match(home, /class="sidebar-box play-box"/);
  const slug = q("SELECT slug FROM games WHERE type = 'crossword' AND status = 'published'").slug;
  const page = await (await fetch(B + '/games/' + slug)).text();
  assert.match(page, /id="game-data"/);
  assert.doesNotMatch(page, /"gridText"|"seed"/, 'the public page gets only what it needs');

  // Contributors can't manage games; section editors can.
  const ava = await as('ava@example.edu');
  assert.strictEqual((await ava.get('/admin/games')).status, 403);
  const daniel = await as('daniel@example.edu');
  const id = /\/admin\/games\/(\d+)/.exec(where(await daniel.post('/admin/games/new', { type: 'crossword' })))[1];
  // An unfinished puzzle saves as a draft but can't be published; drafts aren't public.
  let r = await daniel.post(`/admin/games/${id}`, { action: 'publish', title: 'Mini Crossword: Test', grid: 'CAT\nA#O\nBEE' });
  assert.match(await r.text(), /Write clues for/);
  assert.strictEqual(q('SELECT status FROM games WHERE id = ?', id).status, 'draft');
  const clues = { clue_across_1: 'Pet', clue_across_3: 'Buzzer', clue_down_1: 'Taxi', clue_down_2: 'Toe ___' };
  r = await daniel.post(`/admin/games/${id}`, { action: 'publish', title: 'Mini Crossword: Test', grid: 'CAT\nA#O\nBEE', ...clues });
  assert.match(where(r), /saved=1/);
  const g = q('SELECT * FROM games WHERE id = ?', id);
  assert.strictEqual(g.status, 'published');
  assert.strictEqual((await fetch(B + '/games/' + g.slug)).status, 200);
  // Saving a broken grid over a live puzzle is refused; the live one is unchanged.
  r = await daniel.post(`/admin/games/${id}`, { action: 'save', title: 'Mini Crossword: Test', grid: 'CA' });
  assert.match(await r.text(), /live puzzle would break/);
  assert.strictEqual(q('SELECT data FROM games WHERE id = ?', id).data, g.data);
  // Unpublishing takes it off the site.
  await daniel.post(`/admin/games/${id}`, { action: 'unpublish', title: 'Mini Crossword: Test', grid: 'CAT\nA#O\nBEE', ...clues });
  assert.strictEqual((await fetch(B + '/games/' + g.slug)).status, 404);
});

test('polls and reactions: editors make polls, each reader votes once, reactions switch and undo', async () => {
  // A reader with their own cookies (session + reader ID).
  async function reader() {
    const jar = {};
    const cookie = () => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    const keep = (r) => { for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); } return r; };
    const page = await (await fetch(B + '/', { headers: { cookie: cookie() } }).then(keep)).text();
    const token = /name="_csrf" value="([^"]+)/.exec(page)[1];
    const post = (url, data) => fetch(B + url, { method: 'POST', redirect: 'manual', headers: { cookie: cookie(), accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: token, ...data }) }).then(keep);
    const get = (url) => fetch(B + url, { headers: { cookie: cookie() } }).then(keep).then((r) => r.text());
    return { post, get };
  }
  const ava = await as('ava@example.edu');
  assert.notStrictEqual((await ava.get('/admin/polls')).status, 200, 'writers cannot manage polls');
  const leo = await as('leo@example.edu');
  const id = where(await leo.post('/admin/polls/new', {})).split('/').pop();
  // Opening a half-finished poll is refused; a complete one opens.
  await leo.post(`/admin/polls/${id}`, { question: 'Longer lunch?', options: 'Yes', action: 'open' });
  assert.strictEqual(q('SELECT status FROM polls WHERE id = ?', id).status, 'draft');
  const story = q("SELECT id, slug FROM stories WHERE status = 'published' LIMIT 1");
  await leo.post(`/admin/polls/${id}`, { question: 'Longer lunch?', options: 'Yes\nNo\nDon’t care', story_id: String(story.id), action: 'open' });
  assert.strictEqual(q('SELECT status FROM polls WHERE id = ?', id).status, 'open');
  assert.match(await (await fetch(B + '/')).text(), /Longer lunch\?/, 'the open poll is on the homepage');

  const r1 = await reader();
  const v1 = await (await r1.post(`/polls/${id}/vote`, { choice: '1' })).json();
  assert.match(v1.html, /your vote/, 'the reader sees results with their vote marked');
  await r1.post(`/polls/${id}/vote`, { choice: '0' });
  assert.strictEqual(q('SELECT COUNT(*) AS n FROM poll_votes WHERE poll_id = ?', id).n, 1, 'a second vote is ignored');
  assert.strictEqual(q('SELECT choice FROM poll_votes WHERE poll_id = ?', id).choice, 1, 'the first vote stands');
  const r2 = await reader();
  await r2.post(`/polls/${id}/vote`, { choice: '9' });
  assert.strictEqual(q('SELECT COUNT(*) AS n FROM poll_votes WHERE poll_id = ?', id).n, 1, 'an answer that does not exist is ignored');
  await r2.post(`/polls/${id}/vote`, { choice: '0' });
  assert.strictEqual(q('SELECT COUNT(*) AS n FROM poll_votes WHERE poll_id = ?', id).n, 2);
  const dash = await (await leo.get('/admin')).text();
  assert.match(dash, /Longer lunch\?/, 'the dashboard shows the open poll');
  assert.match(dash, /2 votes so far/);
  // Answers are locked once people have voted.
  await leo.post(`/admin/polls/${id}`, { question: 'Longer lunch?', options: 'Changed\nAnswers', action: 'save' });
  assert.match(q('SELECT options FROM polls WHERE id = ?', id).options, /Don’t care/);
  await leo.post(`/admin/polls/${id}`, { question: 'Longer lunch?', action: 'close' });
  const r3 = await reader();
  await r3.post(`/polls/${id}/vote`, { choice: '0' });
  assert.strictEqual(q('SELECT COUNT(*) AS n FROM poll_votes WHERE poll_id = ?', id).n, 2, 'a closed poll takes no votes');
  assert.match(await r3.get(`/polls/${id}`), /Poll closed/);

  // Reactions: pick, switch, take back.
  const count = () => q('SELECT COUNT(*) AS n FROM reactions WHERE story_id = ?', story.id).n;
  const before = count();
  await r1.post(`/stories/${story.id}/react`, { emoji: 'fire' });
  assert.strictEqual(count(), before + 1);
  const sw = await (await r1.post(`/stories/${story.id}/react`, { emoji: 'clap' })).json();
  assert.strictEqual(count(), before + 1, 'switching keeps one reaction per reader');
  assert.match(sw.html, /value="clap" class="reaction on"/);
  await r1.post(`/stories/${story.id}/react`, { emoji: 'clap' });
  assert.strictEqual(count(), before, 'clicking the same reaction takes it back');
  await r2.post(`/stories/${story.id}/react`, { emoji: 'fire' });
  assert.match(await (await leo.get('/admin')).text(), /Most reactions/, 'the dashboard lists the most-reacted stories');
  await r2.post(`/stories/${story.id}/react`, { emoji: 'fire' });
  await r1.post(`/stories/${story.id}/react`, { emoji: 'not-an-emoji' });
  assert.strictEqual(count(), before, 'unknown reactions are ignored');
  const draft = q("SELECT id FROM stories WHERE status != 'published' LIMIT 1");
  if (draft) assert.strictEqual((await r1.post(`/stories/${draft.id}/react`, { emoji: 'fire' })).status, 404, 'no reactions on unpublished stories');
});

// Keep last: it locks out the test address.
test('ten wrong passwords lock the address out for a while', async () => {
  const v = await as(null);
  for (let i = 0; i < 10; i++) await v.post('/admin/login/password', { email: 'maya@example.edu', password: 'nope' + i });
  const r = await v.post('/admin/login/password', { email: 'maya@example.edu', password: 'PLSMS' });
  assert.match(where(r), /error=locked/, 'even the right password is refused while locked');
});

// Keep after the address lockout: it pauses password sign-in for the whole site.
test('guessing from many addresses trips a site-wide pause', async () => {
  const v = await as(null);
  const from = (ip, password) => fetch(B + '/admin/login/password', {
    method: 'POST', redirect: 'manual',
    headers: { cookie: v.cookie, 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip },
    body: new URLSearchParams({ _csrf: v.token, email: 'maya@example.edu', password }),
  });
  // 50 wrong guesses, 5 from each of 10 addresses: no single address gets locked...
  for (let a = 0; a < 10; a++) for (let i = 0; i < 5; i++) await from(`10.0.0.${a}`, 'guess' + i);
  // ...but 50 in all pauses password sign-in for everyone, right password or not.
  assert.match(where(await from('10.9.9.9', 'PLSMS')), /error=busy/);
});
