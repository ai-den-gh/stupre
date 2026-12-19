const express = require('express');
const { get, all, run, tx, now, uniqueSlug, getSettings, setSetting, LOCAL } = require('../db');
const P = require('../permissions');
const U = require('../util');
const auth = require('../auth');
const storage = require('../storage');
const { requireUser, requireRole } = auth;
const { upload, saveUpload, saveDirectUpload, directUploadRules, deleteMediaFiles, captionUpload, saveCaptions } = require('../media');
const storiesRouter = require('./admin-stories');

const router = express.Router();
const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

router.use(async (req, res, next) => {
  if (!req.user) return next();
  res.locals.inboxCount = P.atLeast(req.user, 'section_editor') ? (await get('SELECT COUNT(*) AS n FROM tips WHERE handled = 0')).n : 0;
  res.locals.ROLE_LABELS = P.ROLE_LABELS;
  next();
});

router.use(storiesRouter);
router.use(require('./admin-games'));
router.use(require('./admin-polls'));

// ---------- Dashboard ----------
router.get('/', requireUser, async (req, res) => {
  const u = req.user;
  const mine = `(s.created_by = ${Number(u.id)} OR s.id IN (SELECT story_id FROM story_authors WHERE person_id = ${Number(u.person_id) || -1}))`;
  const q = async (where, order = 's.modified_at DESC', limit = 8) => require('../stories').decorate(await all(`${require('../stories').CARD_SQL} WHERE ${where} ORDER BY ${order} LIMIT ${limit}`));
  let reviewWhere = "s.status = 'review'";
  if (u.role === 'section_editor') reviewWhere += ` AND s.section_id IN (${P.userSectionIds(u).map(Number).join(',') || -1})`;
  else if (!P.atLeast(u, 'section_editor')) reviewWhere += ` AND ${mine}`;
  const [drafts, review, scheduled, mostReadToday, recent] = await Promise.all([
    q(`s.status IN ('draft','changes') AND ${mine}`),
    q(reviewWhere, 's.modified_at ASC'),
    all(`SELECT s.id, s.title, s.publish_at FROM stories s WHERE s.status = 'scheduled' ${P.atLeast(u, 'section_editor') ? '' : 'AND ' + mine} ORDER BY publish_at LIMIT 8`),
    all(`SELECT s.id, s.title, v.count FROM views v JOIN stories s ON s.id = v.story_id WHERE v.day = ? AND s.status = 'published' ORDER BY v.count DESC LIMIT 5`, U.todayLocal()),
    P.atLeast(u, 'section_editor') ? q("s.status = 'published'", 's.published_at DESC', 5) : [],
  ]);
  // Readers this week (editors): reactions, poll votes, most-reacted stories and the open poll.
  let readers = null;
  if (P.atLeast(u, 'section_editor')) {
    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    const E = require('../engage');
    const [reactions, votes, topReacted, openPoll] = await Promise.all([
      get('SELECT COUNT(*) AS n FROM reactions WHERE created_at >= ?', since),
      get('SELECT COUNT(*) AS n FROM poll_votes WHERE created_at >= ?', since),
      all(`SELECT s.id, s.title, COUNT(*) AS n, GROUP_CONCAT(r.emoji) AS kinds FROM reactions r JOIN stories s ON s.id = r.story_id
        WHERE r.created_at >= ? AND s.status = 'published' GROUP BY s.id ORDER BY n DESC LIMIT 5`, since),
      E.latestOpenPoll(),
    ]);
    const emoji = Object.fromEntries(E.REACTIONS.map((r) => [r[0], r[1]]));
    // Each story's most common reaction, to show next to it.
    for (const s of topReacted) {
      const tally = {};
      for (const k of String(s.kinds || '').split(',')) tally[k] = (tally[k] || 0) + 1;
      s.top = emoji[Object.entries(tally).sort((a, b) => b[1] - a[1])[0][0]] || '';
    }
    readers = { reactions: reactions.n, votes: votes.n, topReacted, poll: openPoll ? await E.pollView(openPoll, null) : null };
  }
  res.render('admin/dashboard', { title: 'Dashboard', drafts, review, scheduled, mostReadToday, recent, readers });
});

router.get('/help', requireUser, (req, res) => res.render('admin/help', { title: 'How to publish' }));

// ---------- Media library ----------
router.get('/media', requireUser, async (req, res) => {
  const type = req.query.type || '';
  const qtext = (req.query.q || '').trim();
  const where = ['1=1'], params = [];
  if (type) { where.push('m.type = ?'); params.push(type); }
  if (qtext) { where.push('(m.alt LIKE ? OR m.caption LIKE ? OR m.original_name LIKE ?)'); params.push(...Array(3).fill(`%${qtext}%`)); }
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const [count, items, people] = await Promise.all([
    get(`SELECT COUNT(*) AS n FROM media m WHERE ${where.join(' AND ')}`, ...params),
    all(`SELECT m.*, p.name AS credit_name FROM media m LEFT JOIN people p ON p.id = m.credit_person_id WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 48 OFFSET ?`, ...params, (page - 1) * 48),
    activePeople(),
  ]);
  res.render('admin/media', { title: 'Media library', items, type, q: qtext, people, pager: { page, pages: Math.max(1, Math.ceil(count.n / 48)) }, error: req.query.error, saved: req.query.saved });
});

function activePeople() { return all("SELECT id, name FROM people WHERE status = 'active' ORDER BY name"); }

// A file can arrive the normal way (multer) or, on Vercel, already uploaded straight to Blob by the
// browser: then the form carries "<field>__direct" with {url, name, type, size}.
function directInfo(body, field) {
  try { return body[field + '__direct'] ? JSON.parse(body[field + '__direct']) : null; } catch { return null; }
}
async function saveAny(file, direct, fields, userId) {
  if (file) return saveUpload(file, fields, userId);
  if (direct) return saveDirectUpload(direct, fields, userId);
  return null;
}

function validateUpload(req, direct) {
  if (!req.file && !direct) return 'Choose a file (images, MP4/WebM/MOV video or PDF).';
  if (req.file && req.file.mimetype.startsWith('image/') && !String(req.body.alt || '').trim()) {
    require('node:fs').rm(req.file.path, { force: true }, () => {});
    return 'Alt text is required for images. Describe what the photo shows for readers who can’t see it.';
  }
  return null;
}

router.post('/media', requireUser, upload.single('file'), async (req, res) => {
  const direct = directInfo(req.body, 'file');
  const err = validateUpload(req, direct);
  if (err) return res.redirect('/admin/media?error=' + encodeURIComponent(err));
  try { await saveAny(req.file, direct, req.body, req.user.id); }
  catch (e) { return res.redirect('/admin/media?error=' + encodeURIComponent(e.message)); }
  res.redirect('/admin/media?saved=1');
});

// On Vercel: lets a signed-in staff member's browser upload a big video or PDF straight to Blob.
router.post('/api/direct-upload', requireUser, async (req, res) => {
  if (!storage.BLOB) return res.status(404).json({ error: 'Direct uploads are only used with Vercel Blob.' });
  const { handleUpload } = require('@vercel/blob/client');
  try {
    res.json(await handleUpload({
      body: req.body, request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!/^uploads\/[\w.-]+$/.test(pathname)) throw new Error('Bad file name.');
        return directUploadRules();
      },
    }));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// JSON versions for the pickers in the story editor.
router.get('/api/media', requireUser, async (req, res) => {
  const where = ['1=1'], params = [];
  if (req.query.type) { where.push('m.type = ?'); params.push(req.query.type); }
  if (req.query.q) { where.push('(m.alt LIKE ? OR m.caption LIKE ? OR m.original_name LIKE ?)'); params.push(...Array(3).fill(`%${req.query.q}%`)); }
  const rows = await all(`SELECT m.*, p.name AS credit_name FROM media m LEFT JOIN people p ON p.id = m.credit_person_id WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 60`, ...params);
  res.json(rows.map(storiesRouter.mediaJson));
});
router.post('/api/media', requireUser, upload.single('file'), async (req, res) => {
  const direct = directInfo(req.body, 'file');
  const err = validateUpload(req, direct);
  if (err) return res.status(400).json({ error: err });
  try { const m = await saveAny(req.file, direct, req.body, req.user.id); res.json(storiesRouter.mediaJson(await U.getMedia(m.id))); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

router.get('/media/:id', requireUser, async (req, res) => {
  const m = await U.getMedia(req.params.id);
  if (!m) throw httpError(404, 'Not found');
  const [usedIn, people] = await Promise.all([
    all(`SELECT id, title FROM stories WHERE featured_image_id = ? OR body LIKE ? LIMIT 20`, m.id, `%"media_id":${m.id}%`),
    activePeople(),
  ]);
  res.render('admin/media-edit', { title: 'Edit media', m, people, usedIn, error: req.query.error, saved: req.query.saved, canDelete: P.atLeast(req.user, 'eic') || m.uploaded_by === req.user.id });
});
router.post('/media/:id/captions', requireUser, captionUpload.single('captions'), async (req, res) => {
  const m = await U.getMedia(req.params.id);
  if (!m || m.type !== 'video') throw httpError(404, 'Not found');
  if (req.body.action === 'remove') {
    await storage.remove(m.captions);
    await run('UPDATE media SET captions = NULL WHERE id = ?', m.id);
    return res.redirect(`/admin/media/${m.id}?saved=captions`);
  }
  const err = await saveCaptions(m, req.file);
  res.redirect(`/admin/media/${m.id}?` + (err ? 'error=' + encodeURIComponent(err) : 'saved=captions'));
});

router.post('/media/:id', requireUser, async (req, res) => {
  const m = await U.getMedia(req.params.id);
  if (!m) throw httpError(404, 'Not found');
  if (req.body.action === 'delete') {
    if (!(P.atLeast(req.user, 'eic') || m.uploaded_by === req.user.id)) throw httpError(403, 'Only the uploader or the editor-in-chief can delete media.');
    await tx(async () => {
      // Clear references explicitly instead of relying on database cascades.
      await run('UPDATE stories SET featured_image_id = NULL WHERE featured_image_id = ?', m.id);
      await run('UPDATE people SET photo_id = NULL WHERE photo_id = ?', m.id);
      await run('UPDATE print_issues SET cover_id = NULL WHERE cover_id = ?', m.id);
      await run('DELETE FROM media WHERE id = ?', m.id);
    });
    await deleteMediaFiles(m);
    return res.redirect('/admin/media?saved=deleted');
  }
  if (m.type === 'image' && !String(req.body.alt || '').trim()) return res.redirect(`/admin/media/${m.id}?error=alt`);
  await run('UPDATE media SET alt = ?, caption = ?, credit_person_id = ?, credit_text = ? WHERE id = ?',
    String(req.body.alt || '').trim(), String(req.body.caption || '').trim(), parseInt(req.body.credit_person_id, 10) || null, String(req.body.credit_text || '').trim(), m.id);
  res.redirect('/admin/media?saved=1');
});

// ---------- Sections ----------
router.get('/sections', requireRole('eic'), async (req, res) => {
  const sections = await all('SELECT s.*, (SELECT COUNT(*) FROM stories WHERE section_id = s.id) AS n FROM sections s ORDER BY nav_order, id');
  const lists = await Promise.all(sections.map((s) => all("SELECT id, title FROM stories WHERE section_id = ? AND status = 'published' ORDER BY published_at DESC LIMIT 40", s.id)));
  sections.forEach((s, i) => { s.stories = lists[i]; });
  res.render('admin/sections', { title: 'Sections', sections, error: req.query.error });
});
router.post('/sections', requireRole('eic'), async (req, res) => {
  const b = req.body;
  const deleteSection = async (id) => {
    const n = (await get('SELECT COUNT(*) AS n FROM stories WHERE section_id = ?', id)).n;
    if (n) return res.redirect('/admin/sections?error=' + encodeURIComponent('Move or delete this section’s stories first.'));
    await tx(async () => {
      await run('DELETE FROM user_sections WHERE section_id = ?', id);
      await run('DELETE FROM sections WHERE id = ?', id);
    });
    return res.redirect('/admin/sections');
  };
  if (b.action === 'add') {
    const name = String(b.name || '').trim();
    if (!name) return res.redirect('/admin/sections');
    const slug = await uniqueSlug('sections', b.slug || name);
    if (await get('SELECT 1 AS x FROM pages WHERE slug = ?', slug) || RESERVED.includes(slug)) return res.redirect('/admin/sections?error=' + encodeURIComponent(`The address /${slug} is already used.`));
    await run('INSERT INTO sections (name, slug, description, nav_order) VALUES (?, ?, ?, (SELECT COALESCE(MAX(nav_order), 0) + 1 FROM sections))', name, slug, String(b.description || ''));
  } else if (b.delete_id) {
    return deleteSection(b.delete_id);
  } else if (b.action === 'save') {
    const ids = [].concat(b.id || []);
    await tx(async () => {
      for (const [i, id] of ids.entries()) {
        const f = (k) => [].concat(b[k] || [])[i];
        await run('UPDATE sections SET name = ?, description = ?, color = ?, nav_order = ?, pinned_story_id = ?, in_nav = ? WHERE id = ?',
          String(f('name') || '').trim() || 'Untitled', String(f('description') || ''), /^#[0-9a-f]{6}$/i.test(f('color') || '') ? f('color') : '',
          parseInt(f('nav_order'), 10) || 0, parseInt(f('pinned_story_id'), 10) || null, [].concat(b.in_nav || []).includes(String(id)) ? 1 : 0, id);
      }
    });
  }
  res.redirect('/admin/sections');
});
const RESERVED = ['admin', 'search', 'tag', 'multimedia', 'print', 'staff', 'author', 'newsletter', 'static', 'uploads', 'story', 'contact', 'games', 'cron', 'polls', 'stories'];

// ---------- Print issues ----------
router.get('/print', requireRole('eic'), async (req, res) => {
  const issues = await all('SELECT * FROM print_issues ORDER BY date DESC, id DESC');
  const media = await U.getMediaMap(issues.flatMap((i) => [i.cover_id, i.pdf_id]));
  for (const i of issues) { i.cover = media[i.cover_id] || null; i.pdf = media[i.pdf_id] || null; }
  res.render('admin/print', { title: 'Print issues', issues, error: req.query.error });
});
router.post('/print', requireRole('eic'), upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'pdf', maxCount: 1 }]), async (req, res) => {
  const b = req.body;
  if (b.action === 'delete') { await run('DELETE FROM print_issues WHERE id = ?', b.id); return res.redirect('/admin/print'); }
  const cover = req.files && req.files.cover && req.files.cover[0];
  const pdf = req.files && req.files.pdf && req.files.pdf[0];
  try {
    const coverM = await saveAny(cover, directInfo(b, 'cover'), { alt: `Cover of volume ${b.volume}, issue ${b.number}` }, req.user.id);
    const pdfM = await saveAny(pdf, directInfo(b, 'pdf'), {}, req.user.id);
    if (b.id) {
      await run('UPDATE print_issues SET volume = ?, number = ?, date = ?, cover_id = COALESCE(?, cover_id), pdf_id = COALESCE(?, pdf_id) WHERE id = ?',
        parseInt(b.volume, 10) || null, parseInt(b.number, 10) || null, b.date || null, coverM && coverM.id, pdfM && pdfM.id, b.id);
    } else {
      if (!pdfM) return res.redirect('/admin/print?error=' + encodeURIComponent('Upload the issue PDF.'));
      await run('INSERT INTO print_issues (volume, number, date, cover_id, pdf_id) VALUES (?, ?, ?, ?, ?)', parseInt(b.volume, 10) || null, parseInt(b.number, 10) || null, b.date || null, coverM && coverM.id, pdfM.id);
    }
  } catch (e) { return res.redirect('/admin/print?error=' + encodeURIComponent(e.message)); }
  res.redirect('/admin/print');
});

// ---------- Fixed pages ----------
router.get('/pages', requireRole('eic'), async (req, res) => {
  res.render('admin/pages', { title: 'Pages', pages: await all('SELECT * FROM pages ORDER BY title') });
});
router.post('/pages/new', requireRole('eic'), async (req, res) => {
  const title = String(req.body.title || '').trim() || 'New page';
  const slug = await uniqueSlug('pages', title);
  if (await get('SELECT 1 AS x FROM sections WHERE slug = ?', slug) || RESERVED.includes(slug)) throw httpError(400, `The address /${slug} is already used. Pick another title.`);
  const r = await run('INSERT INTO pages (title, slug, body) VALUES (?, ?, ?)', title, slug, JSON.stringify([{ id: 'b1', type: 'paragraph', html: '' }]));
  res.redirect(`/admin/pages/${r.lastInsertRowid}`);
});
router.get('/pages/:id', requireRole('eic'), async (req, res) => {
  const page = await get('SELECT * FROM pages WHERE id = ?', req.params.id);
  if (!page) throw httpError(404, 'Not found');
  const blocks = U.parseBlocks(page.body);
  const media = await U.getMediaMap(blocks.flatMap((b) => [b.media_id, ...(b.media_ids || [])]));
  const mediaIndex = Object.fromEntries(Object.values(media).map((m) => [m.id, storiesRouter.mediaJson(m)]));
  res.render('admin/page-edit', { title: 'Edit page', page, blocksJson: JSON.stringify(blocks), mediaIndex: JSON.stringify(mediaIndex), saved: req.query.saved });
});
router.post('/pages/:id', requireRole('eic'), async (req, res) => {
  const page = await get('SELECT * FROM pages WHERE id = ?', req.params.id);
  if (!page) throw httpError(404, 'Not found');
  if (req.body.action === 'delete') {
    if (['about', 'contact', 'corrections-policy'].includes(page.slug)) throw httpError(400, 'This page is linked from the footer and can’t be deleted.');
    await run('DELETE FROM pages WHERE id = ?', page.id);
    return res.redirect('/admin/pages');
  }
  await run('UPDATE pages SET title = ?, body = ?, updated_at = ? WHERE id = ?', String(req.body.title || page.title).trim(), JSON.stringify(U.cleanBlocks(req.body.body)), now(), page.id);
  res.redirect(`/admin/pages/${page.id}?saved=1`);
});

// ---------- Staff profiles ----------
router.get('/staff', requireRole('eic'), async (req, res) => {
  const people = await all(`SELECT p.*, (SELECT COUNT(*) FROM story_authors WHERE person_id = p.id) AS n, (SELECT email FROM users WHERE person_id = p.id LIMIT 1) AS login FROM people p ORDER BY p.status, p.sort_order, p.name`);
  const photos = await U.getMediaMap(people.map((p) => p.photo_id));
  for (const p of people) p.photo = photos[p.photo_id] || null;
  res.render('admin/staff', { title: 'Staff', people });
});
router.get('/staff/:id', requireRole('eic'), async (req, res) => {
  const person = req.params.id === 'new' ? { id: null, name: '', title: '', masthead_role: 'writer', grad_year: '', bio: '', email: '', status: 'active', sort_order: 0 } : await get('SELECT * FROM people WHERE id = ?', req.params.id);
  if (!person) throw httpError(404, 'Not found');
  person.photo = await U.getMedia(person.photo_id);
  res.render('admin/person-edit', { title: person.id ? person.name : 'New staff member', person, error: req.query.error });
});
router.post('/staff/:id', requireRole('eic'), upload.single('photo'), async (req, res) => {
  const b = req.body;
  let id = req.params.id === 'new' ? null : parseInt(req.params.id, 10);
  if (b.action === 'delete' && id) {
    if (await get('SELECT 1 AS x FROM story_authors WHERE person_id = ?', id)) throw httpError(400, 'This person has bylines. Mark them as alumni instead of deleting, so their author page stays up.');
    await tx(async () => {
      await run('UPDATE users SET person_id = NULL WHERE person_id = ?', id);
      await run('UPDATE media SET credit_person_id = NULL WHERE credit_person_id = ?', id);
      await run('DELETE FROM people WHERE id = ?', id);
    });
    return res.redirect('/admin/staff');
  }
  const name = String(b.name || '').trim();
  if (!name) return res.redirect(`/admin/staff/${req.params.id}?error=name`);
  let photoId = null;
  if (req.file) {
    try { photoId = (await saveUpload(req.file, { alt: `Photo of ${name}` }, req.user.id)).id; }
    catch (e) { throw httpError(400, e.message); }
  }
  const vals = [name, String(b.title || ''), ['editor', 'writer', 'photographer', 'adviser', 'other'].includes(b.masthead_role) ? b.masthead_role : 'other',
    parseInt(b.grad_year, 10) || null, String(b.bio || ''), String(b.email || '').trim(), b.status === 'alumni' ? 'alumni' : 'active', parseInt(b.sort_order, 10) || 0];
  if (id) {
    await run('UPDATE people SET name = ?, title = ?, masthead_role = ?, grad_year = ?, bio = ?, email = ?, status = ?, sort_order = ?, photo_id = COALESCE(?, photo_id) WHERE id = ?', ...vals, photoId, id);
  } else {
    id = (await run('INSERT INTO people (name, title, masthead_role, grad_year, bio, email, status, sort_order, photo_id, slug) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...vals, photoId, await uniqueSlug('people', name))).lastInsertRowid;
  }
  res.redirect('/admin/staff');
});

// ---------- Inbox ----------
router.get('/inbox', requireRole('section_editor'), async (req, res) => {
  const show = req.query.show === 'handled' ? 1 : 0;
  res.render('admin/inbox', { title: 'Inbox', tips: await all('SELECT * FROM tips WHERE handled = ? ORDER BY received_at DESC LIMIT 200', show), show });
});
router.post('/inbox/:id', requireRole('section_editor'), async (req, res) => {
  if (req.body.action === 'delete' && P.atLeast(req.user, 'eic')) await run('DELETE FROM tips WHERE id = ?', req.params.id);
  else await run('UPDATE tips SET handled = 1 - handled WHERE id = ?', req.params.id);
  res.redirect('/admin/inbox' + (req.query.show ? '?show=' + req.query.show : ''));
});

// ---------- Users and settings ----------
router.get('/users', requireRole('admin'), async (req, res) => {
  const [users, links, people, sections, subscribers, emails, defaultPassword] = await Promise.all([
    all(`SELECT u.*, p.name AS person_name, p.status AS person_status FROM users u LEFT JOIN people p ON p.id = u.person_id ORDER BY u.active DESC, u.role DESC, u.email`),
    all('SELECT us.user_id, s.id, s.name FROM user_sections us JOIN sections s ON s.id = us.section_id'),
    all('SELECT id, name, status FROM people ORDER BY name'),
    all('SELECT id, name FROM sections ORDER BY nav_order'),
    get('SELECT COUNT(*) AS n FROM newsletter'),
    all('SELECT * FROM emails ORDER BY id DESC LIMIT 15'),
    auth.passwordIsDefault(),
  ]);
  for (const u of users) u.sections = links.filter((l) => l.user_id === u.id).map(({ id, name }) => ({ id, name }));
  res.render('admin/users', {
    title: 'Users and settings', users, people, sections, emails, defaultPassword,
    subscribers: subscribers.n,
    backups: LOCAL ? require('../../scripts/backup').listBackups() : null,
    saved: req.query.saved, error: req.query.error, googleOn: auth.googleConfigured(),
  });
});
router.post('/users', requireRole('admin'), async (req, res) => {
  const b = req.body;
  const role = P.ROLES.includes(b.role) ? b.role : 'contributor';
  if (b.action === 'add') {
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return res.redirect('/admin/users?error=' + encodeURIComponent('Enter a valid email.'));
    if (await get('SELECT 1 AS x FROM users WHERE email = ?', email)) return res.redirect('/admin/users?error=' + encodeURIComponent('That account already exists.'));
    await tx(async () => {
      let personId = parseInt(b.person_id, 10) || null;
      if (!personId && b.name) personId = (await run('INSERT INTO people (name, slug, masthead_role) VALUES (?, ?, ?)', b.name.trim(), await uniqueSlug('people', b.name), role === 'contributor' ? 'writer' : 'editor')).lastInsertRowid;
      const id = (await run('INSERT INTO users (email, name, role, person_id) VALUES (?, ?, ?, ?)', email, String(b.name || ''), role, personId)).lastInsertRowid;
      for (const s of [].concat(b.sections || [])) await run('INSERT OR IGNORE INTO user_sections (user_id, section_id) VALUES (?, ?)', id, s);
    });
    return res.redirect('/admin/users?saved=user');
  }
  if (b.action === 'update') {
    const id = parseInt(b.id, 10);
    if (id === req.user.id && (role !== 'admin' || !b.active)) return res.redirect('/admin/users?error=' + encodeURIComponent('You can’t remove your own admin access.'));
    await tx(async () => {
      await run('UPDATE users SET role = ?, person_id = ?, active = ? WHERE id = ?', role, parseInt(b.person_id, 10) || null, b.active ? 1 : 0, id);
      await run('DELETE FROM user_sections WHERE user_id = ?', id);
      for (const s of [].concat(b.sections || [])) await run('INSERT OR IGNORE INTO user_sections (user_id, section_id) VALUES (?, ?)', id, s);
    });
    return res.redirect('/admin/users?saved=user');
  }
  res.redirect('/admin/users');
});

router.post('/settings', requireRole('admin'), upload.single('logo'), async (req, res) => {
  const b = req.body;
  if (b.new_password || b.confirm_password) {
    if (String(b.new_password).length < 5) return res.redirect('/admin/users?error=' + encodeURIComponent('The new password must be at least 5 characters.'));
    if (b.new_password !== b.confirm_password) return res.redirect('/admin/users?error=' + encodeURIComponent('The two new passwords don’t match.'));
  }
  for (const k of ['site_name', 'tagline', 'founded_year', 'footer_text', 'timezone', 'allowed_domain']) if (b[k] !== undefined) await setSetting(k, String(b[k]).trim());
  for (const k of ['accent_color', 'opinion_color']) if (/^#[0-9a-f]{6}$/i.test(b[k] || '')) await setSetting(k, b[k]);
  await setSetting('admin_can_publish', b.admin_can_publish ? '1' : '0');
  // Password sign-in can only be turned off when Google sign-in works, so nobody gets locked out.
  await setSetting('password_login', b.password_login || !auth.googleConfigured() ? '1' : '0');
  if (b.new_password) {
    await auth.setPassword(b.new_password);
    // Everyone who signed in with the old password is signed out, except the person changing it.
    await run('DELETE FROM sessions WHERE sid != ?', req.sessionID);
  }
  try { Intl.DateTimeFormat('en-US', { timeZone: (await getSettings()).timezone }); } catch { await setSetting('timezone', 'America/New_York'); }
  await setSetting('social_links', JSON.stringify(parseLinks(b.social_links)));
  await setSetting('nav_extra', JSON.stringify(parseLinks(b.nav_extra)));
  if (b.remove_logo) await setSetting('logo_id', '');
  if (req.file) {
    try { await setSetting('logo_id', (await saveUpload(req.file, { alt: (await getSettings()).site_name }, req.user.id)).id); }
    catch (e) { return res.redirect('/admin/users?error=' + encodeURIComponent(e.message)); }
  }
  res.redirect('/admin/users?saved=settings');
});
// One link per line: "Label | https://url"
function parseLinks(text) {
  return String(text || '').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((p) => p[0] && p[1] && /^(https?:\/\/|\/)/.test(p[1])).map(([label, url]) => ({ label, url })).slice(0, 20);
}

// Everything the paper has published, to move to another tool if it ever needs to.
router.get('/export/wordpress.xml', requireRole('admin'), async (req, res) => {
  const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const xml = await require('../export').wordpressXml(base);
  res.type('application/xml').attachment(`${await slugifyName()}-wordpress-${new Date().toISOString().slice(0, 10)}.xml`);
  res.send(xml);
});
// Make a fresh backup and download it. With a local database it holds the database and every upload
// (unchanged photos are shared with last night's backup, so it's cheap). On Vercel it holds the
// database; the photos themselves stay in Vercel Blob.
router.get('/backup/download', requireRole('admin'), async (req, res) => {
  const backup = require('../../scripts/backup');
  let dest;
  try { dest = await backup.runBackup(); } catch (e) { console.error('backup failed', e); return res.redirect('/admin/users?error=' + encodeURIComponent('The backup failed: ' + e.message)); }
  const name = `${await slugifyName()}-backup-${require('node:path').basename(dest)}`;
  res.attachment(name + '.tar.gz');
  res.type('application/gzip');
  require('../tar').tarGz(dest, name, res, (err) => {
    if (err) { console.error('backup download failed:', err.message); res.destroy(); }
    if (!LOCAL) require('node:fs').rm(dest, { recursive: true, force: true }, () => {});
  });
});
router.get('/export/content.json', requireRole('admin'), async (req, res) => {
  const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  const data = await require('../export').fullJson(base);
  res.attachment(`${await slugifyName()}-content-${new Date().toISOString().slice(0, 10)}.json`);
  res.type('application/json').send(JSON.stringify(data, null, 2));
});
async function slugifyName() { return require('../db').slugify((await getSettings()).site_name); }

router.post('/newsletter/remove', requireRole('admin'), async (req, res) => {
  const r = await run('DELETE FROM newsletter WHERE email = ?', String(req.body.email || '').trim());
  res.redirect('/admin/users?' + (r.changes ? 'saved=unsubscribed' : 'error=' + encodeURIComponent('That email isn’t on the newsletter list.')) + '#newsletter');
});

router.get('/newsletter.csv', requireRole('admin'), async (req, res) => {
  const rows = await all('SELECT email, created_at FROM newsletter ORDER BY id');
  res.type('text/csv').attachment('newsletter-subscribers.csv');
  res.send('email,signed_up\n' + rows.map((r) => `"${r.email.replace(/"/g, '""')}",${r.created_at}`).join('\n'));
});

module.exports = router;
