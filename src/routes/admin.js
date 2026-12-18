const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { get, all, run, tx, now, uniqueSlug, getSettings, setSetting, UPLOAD_DIR } = require('../db');
const S = require('../stories');
const P = require('../permissions');
const U = require('../util');
const auth = require('../auth');
const { requireUser, requireRole } = auth;
const { upload, saveUpload, deleteMediaFiles, captionUpload, saveCaptions } = require('../media');
const storiesRouter = require('./admin-stories');

const router = express.Router();
const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

router.use((req, res, next) => {
  if (!req.user) return next();
  res.locals.inboxCount = P.atLeast(req.user, 'section_editor') ? get('SELECT COUNT(*) AS n FROM tips WHERE handled = 0').n : 0;
  res.locals.ROLE_LABELS = P.ROLE_LABELS;
  next();
});

router.use(storiesRouter);
router.use(require('./admin-games'));

// ---------- Dashboard ----------
router.get('/', requireUser, (req, res) => {
  const u = req.user;
  const mine = `(s.created_by = ${u.id} OR s.id IN (SELECT story_id FROM story_authors WHERE person_id = ${u.person_id || -1}))`;
  const q = (where, order = 's.modified_at DESC', limit = 8) => S.decorate(all(`${S.CARD_SQL} WHERE ${where} ORDER BY ${order} LIMIT ${limit}`));
  let reviewWhere = "s.status = 'review'";
  if (u.role === 'section_editor') reviewWhere += ` AND s.section_id IN (${P.userSectionIds(u).join(',') || -1})`;
  else if (!P.atLeast(u, 'section_editor')) reviewWhere += ` AND ${mine}`;
  const scheduled = all(`SELECT s.id, s.title, s.publish_at FROM stories s WHERE s.status = 'scheduled' ${P.atLeast(u, 'section_editor') ? '' : 'AND ' + mine} ORDER BY publish_at LIMIT 8`);
  const today = U.todayLocal();
  const mostReadToday = all(`SELECT s.id, s.title, v.count FROM views v JOIN stories s ON s.id = v.story_id WHERE v.day = ? AND s.status = 'published' ORDER BY v.count DESC LIMIT 5`, today);
  res.render('admin/dashboard', {
    title: 'Dashboard',
    drafts: q(`s.status IN ('draft','changes') AND ${mine}`),
    review: q(reviewWhere, 's.modified_at ASC'),
    scheduled, mostReadToday,
    recent: P.atLeast(u, 'section_editor') ? q("s.status = 'published'", 's.published_at DESC', 5) : [],
  });
});

router.get('/help', requireUser, (req, res) => res.render('admin/help', { title: 'How to publish' }));

// ---------- Media library ----------
router.get('/media', requireUser, (req, res) => {
  const type = req.query.type || '';
  const qtext = (req.query.q || '').trim();
  const where = ['1=1'], params = [];
  if (type) { where.push('m.type = ?'); params.push(type); }
  if (qtext) { where.push('(m.alt LIKE ? OR m.caption LIKE ? OR m.original_name LIKE ?)'); params.push(...Array(3).fill(`%${qtext}%`)); }
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const total = get(`SELECT COUNT(*) AS n FROM media m WHERE ${where.join(' AND ')}`, ...params).n;
  const items = all(`SELECT m.*, p.name AS credit_name FROM media m LEFT JOIN people p ON p.id = m.credit_person_id WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 48 OFFSET ?`, ...params, (page - 1) * 48);
  res.render('admin/media', { title: 'Media library', items, type, q: qtext, people: activePeople(), pager: { page, pages: Math.max(1, Math.ceil(total / 48)) }, error: req.query.error, saved: req.query.saved });
});

function activePeople() { return all("SELECT id, name FROM people WHERE status = 'active' ORDER BY name"); }

function validateUpload(req) {
  if (!req.file) return 'Choose a file (images, MP4/WebM/MOV video or PDF).';
  if (req.file.mimetype.startsWith('image/') && !String(req.body.alt || '').trim()) {
    try { fs.unlinkSync(req.file.path); } catch {}
    return 'Alt text is required for images. Describe what the photo shows for readers who can’t see it.';
  }
  return null;
}

router.post('/media', requireUser, upload.single('file'), async (req, res) => {
  const err = validateUpload(req);
  if (err) return res.redirect('/admin/media?error=' + encodeURIComponent(err));
  try { await saveUpload(req.file, req.body, req.user.id); }
  catch (e) { return res.redirect('/admin/media?error=' + encodeURIComponent(e.message)); }
  res.redirect('/admin/media?saved=1');
});

// JSON versions for the pickers in the story editor.
router.get('/api/media', requireUser, (req, res) => {
  const where = ['1=1'], params = [];
  if (req.query.type) { where.push('m.type = ?'); params.push(req.query.type); }
  if (req.query.q) { where.push('(m.alt LIKE ? OR m.caption LIKE ? OR m.original_name LIKE ?)'); params.push(...Array(3).fill(`%${req.query.q}%`)); }
  const rows = all(`SELECT m.*, p.name AS credit_name FROM media m LEFT JOIN people p ON p.id = m.credit_person_id WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 60`, ...params);
  res.json(rows.map(storiesRouter.mediaJson));
});
router.post('/api/media', requireUser, upload.single('file'), async (req, res) => {
  const err = validateUpload(req);
  if (err) return res.status(400).json({ error: err });
  try { const m = await saveUpload(req.file, req.body, req.user.id); res.json(storiesRouter.mediaJson(U.getMedia(m.id))); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

router.get('/media/:id', requireUser, (req, res) => {
  const m = U.getMedia(req.params.id);
  if (!m) throw httpError(404, 'Not found');
  const usedIn = all(`SELECT id, title FROM stories WHERE featured_image_id = ? OR body LIKE ? LIMIT 20`, m.id, `%"media_id":${m.id}%`);
  res.render('admin/media-edit', { title: 'Edit media', m, people: activePeople(), usedIn, error: req.query.error, saved: req.query.saved, canDelete: P.atLeast(req.user, 'eic') || m.uploaded_by === req.user.id });
});
router.post('/media/:id/captions', requireUser, captionUpload.single('captions'), (req, res) => {
  const m = U.getMedia(req.params.id);
  if (!m || m.type !== 'video') throw httpError(404, 'Not found');
  if (req.body.action === 'remove') {
    if (m.captions) { try { fs.unlinkSync(path.join(UPLOAD_DIR, m.captions)); } catch {} }
    run('UPDATE media SET captions = NULL WHERE id = ?', m.id);
    return res.redirect(`/admin/media/${m.id}?saved=captions`);
  }
  const err = saveCaptions(m, req.file);
  res.redirect(`/admin/media/${m.id}?` + (err ? 'error=' + encodeURIComponent(err) : 'saved=captions'));
});

router.post('/media/:id', requireUser, (req, res) => {
  const m = U.getMedia(req.params.id);
  if (!m) throw httpError(404, 'Not found');
  if (req.body.action === 'delete') {
    if (!(P.atLeast(req.user, 'eic') || m.uploaded_by === req.user.id)) throw httpError(403, 'Only the uploader or the editor-in-chief can delete media.');
    run('DELETE FROM media WHERE id = ?', m.id);
    deleteMediaFiles(m);
    return res.redirect('/admin/media?saved=deleted');
  }
  if (m.type === 'image' && !String(req.body.alt || '').trim()) return res.redirect(`/admin/media/${m.id}?error=alt`);
  run('UPDATE media SET alt = ?, caption = ?, credit_person_id = ?, credit_text = ? WHERE id = ?',
    String(req.body.alt || '').trim(), String(req.body.caption || '').trim(), parseInt(req.body.credit_person_id, 10) || null, String(req.body.credit_text || '').trim(), m.id);
  res.redirect('/admin/media?saved=1');
});

// ---------- Sections ----------
router.get('/sections', requireRole('eic'), (req, res) => {
  const sections = all('SELECT s.*, (SELECT COUNT(*) FROM stories WHERE section_id = s.id) AS n FROM sections s ORDER BY nav_order, id');
  for (const s of sections) s.stories = all("SELECT id, title FROM stories WHERE section_id = ? AND status = 'published' ORDER BY published_at DESC LIMIT 40", s.id);
  res.render('admin/sections', { title: 'Sections', sections, error: req.query.error });
});
router.post('/sections', requireRole('eic'), (req, res) => {
  const b = req.body;
  if (b.action === 'add') {
    const name = String(b.name || '').trim();
    if (!name) return res.redirect('/admin/sections');
    const slug = uniqueSlug('sections', b.slug || name);
    if (get('SELECT 1 AS x FROM pages WHERE slug = ?', slug) || RESERVED.includes(slug)) return res.redirect('/admin/sections?error=' + encodeURIComponent(`The address /${slug} is already used.`));
    run('INSERT INTO sections (name, slug, description, nav_order) VALUES (?, ?, ?, (SELECT COALESCE(MAX(nav_order), 0) + 1 FROM sections))', name, slug, String(b.description || ''));
  } else if (b.delete_id) {
    const n = get('SELECT COUNT(*) AS n FROM stories WHERE section_id = ?', b.delete_id).n;
    if (n) return res.redirect('/admin/sections?error=' + encodeURIComponent('Move or delete this section’s stories first.'));
    run('DELETE FROM sections WHERE id = ?', b.delete_id);
  } else if (b.action === 'save') {
    const ids = [].concat(b.id || []);
    tx(() => ids.forEach((id, i) => {
      const f = (k) => [].concat(b[k] || [])[i];
      run('UPDATE sections SET name = ?, description = ?, color = ?, nav_order = ?, pinned_story_id = ?, in_nav = ? WHERE id = ?',
        String(f('name') || '').trim() || 'Untitled', String(f('description') || ''), /^#[0-9a-f]{6}$/i.test(f('color') || '') ? f('color') : '',
        parseInt(f('nav_order'), 10) || 0, parseInt(f('pinned_story_id'), 10) || null, [].concat(b.in_nav || []).includes(String(id)) ? 1 : 0, id);
    }));
  } else if (b.action === 'delete') {
    const n = get('SELECT COUNT(*) AS n FROM stories WHERE section_id = ?', b.delete_id).n;
    if (n) return res.redirect('/admin/sections?error=' + encodeURIComponent('Move or delete this section’s stories first.'));
    run('DELETE FROM sections WHERE id = ?', b.delete_id);
  }
  res.redirect('/admin/sections');
});
const RESERVED = ['admin', 'search', 'tag', 'multimedia', 'print', 'staff', 'author', 'newsletter', 'static', 'uploads', 'story', 'contact', 'games'];

// ---------- Print issues ----------
router.get('/print', requireRole('eic'), (req, res) => {
  const issues = all('SELECT * FROM print_issues ORDER BY date DESC, id DESC');
  for (const i of issues) { i.cover = U.getMedia(i.cover_id); i.pdf = U.getMedia(i.pdf_id); }
  res.render('admin/print', { title: 'Print issues', issues, error: req.query.error });
});
router.post('/print', requireRole('eic'), upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'pdf', maxCount: 1 }]), async (req, res) => {
  const b = req.body;
  if (b.action === 'delete') { run('DELETE FROM print_issues WHERE id = ?', b.id); return res.redirect('/admin/print'); }
  const cover = req.files && req.files.cover && req.files.cover[0];
  const pdf = req.files && req.files.pdf && req.files.pdf[0];
  try {
    const coverM = cover ? await saveUpload(cover, { alt: `Cover of volume ${b.volume}, issue ${b.number}` }, req.user.id) : null;
    const pdfM = pdf ? await saveUpload(pdf, {}, req.user.id) : null;
    if (b.id) {
      run('UPDATE print_issues SET volume = ?, number = ?, date = ?, cover_id = COALESCE(?, cover_id), pdf_id = COALESCE(?, pdf_id) WHERE id = ?',
        parseInt(b.volume, 10) || null, parseInt(b.number, 10) || null, b.date || null, coverM && coverM.id, pdfM && pdfM.id, b.id);
    } else {
      if (!pdfM) return res.redirect('/admin/print?error=' + encodeURIComponent('Upload the issue PDF.'));
      run('INSERT INTO print_issues (volume, number, date, cover_id, pdf_id) VALUES (?, ?, ?, ?, ?)', parseInt(b.volume, 10) || null, parseInt(b.number, 10) || null, b.date || null, coverM && coverM.id, pdfM.id);
    }
  } catch (e) { return res.redirect('/admin/print?error=' + encodeURIComponent(e.message)); }
  res.redirect('/admin/print');
});

// ---------- Fixed pages ----------
router.get('/pages', requireRole('eic'), (req, res) => {
  res.render('admin/pages', { title: 'Pages', pages: all('SELECT * FROM pages ORDER BY title') });
});
router.post('/pages/new', requireRole('eic'), (req, res) => {
  const title = String(req.body.title || '').trim() || 'New page';
  const slug = uniqueSlug('pages', title);
  if (get('SELECT 1 AS x FROM sections WHERE slug = ?', slug) || RESERVED.includes(slug)) throw httpError(400, `The address /${slug} is already used. Pick another title.`);
  const r = run('INSERT INTO pages (title, slug, body) VALUES (?, ?, ?)', title, slug, JSON.stringify([{ id: 'b1', type: 'paragraph', html: '' }]));
  res.redirect(`/admin/pages/${r.lastInsertRowid}`);
});
router.get('/pages/:id', requireRole('eic'), (req, res) => {
  const page = get('SELECT * FROM pages WHERE id = ?', req.params.id);
  if (!page) throw httpError(404, 'Not found');
  const blocks = U.parseBlocks(page.body);
  const mediaIndex = {};
  for (const b of blocks) for (const id of [b.media_id, ...(b.media_ids || [])]) { const m = U.getMedia(id); if (m) mediaIndex[id] = storiesRouter.mediaJson(m); }
  res.render('admin/page-edit', { title: 'Edit page', page, blocksJson: JSON.stringify(blocks), mediaIndex: JSON.stringify(mediaIndex), saved: req.query.saved });
});
router.post('/pages/:id', requireRole('eic'), (req, res) => {
  const page = get('SELECT * FROM pages WHERE id = ?', req.params.id);
  if (!page) throw httpError(404, 'Not found');
  if (req.body.action === 'delete') {
    if (['about', 'contact', 'corrections-policy'].includes(page.slug)) throw httpError(400, 'This page is linked from the footer and can’t be deleted.');
    run('DELETE FROM pages WHERE id = ?', page.id);
    return res.redirect('/admin/pages');
  }
  run('UPDATE pages SET title = ?, body = ?, updated_at = ? WHERE id = ?', String(req.body.title || page.title).trim(), JSON.stringify(U.cleanBlocks(req.body.body)), now(), page.id);
  res.redirect(`/admin/pages/${page.id}?saved=1`);
});

// ---------- Staff profiles ----------
router.get('/staff', requireRole('eic'), (req, res) => {
  const people = all(`SELECT p.*, (SELECT COUNT(*) FROM story_authors WHERE person_id = p.id) AS n, (SELECT email FROM users WHERE person_id = p.id LIMIT 1) AS login FROM people p ORDER BY p.status, p.sort_order, p.name`);
  for (const p of people) p.photo = U.getMedia(p.photo_id);
  res.render('admin/staff', { title: 'Staff', people });
});
router.get('/staff/:id', requireRole('eic'), (req, res) => {
  const person = req.params.id === 'new' ? { id: null, name: '', title: '', masthead_role: 'writer', grad_year: '', bio: '', email: '', status: 'active', sort_order: 0 } : get('SELECT * FROM people WHERE id = ?', req.params.id);
  if (!person) throw httpError(404, 'Not found');
  person.photo = U.getMedia(person.photo_id);
  res.render('admin/person-edit', { title: person.id ? person.name : 'New staff member', person, error: req.query.error });
});
router.post('/staff/:id', requireRole('eic'), upload.single('photo'), async (req, res) => {
  const b = req.body;
  let id = req.params.id === 'new' ? null : parseInt(req.params.id, 10);
  if (b.action === 'delete' && id) {
    if (get('SELECT 1 AS x FROM story_authors WHERE person_id = ?', id)) throw httpError(400, 'This person has bylines. Mark them as alumni instead of deleting, so their author page stays up.');
    run('DELETE FROM people WHERE id = ?', id);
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
    run('UPDATE people SET name = ?, title = ?, masthead_role = ?, grad_year = ?, bio = ?, email = ?, status = ?, sort_order = ?, photo_id = COALESCE(?, photo_id) WHERE id = ?', ...vals, photoId, id);
  } else {
    id = run('INSERT INTO people (name, title, masthead_role, grad_year, bio, email, status, sort_order, photo_id, slug) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...vals, photoId, uniqueSlug('people', name)).lastInsertRowid;
  }
  res.redirect('/admin/staff');
});

// ---------- Inbox ----------
router.get('/inbox', requireRole('section_editor'), (req, res) => {
  const show = req.query.show === 'handled' ? 1 : 0;
  res.render('admin/inbox', { title: 'Inbox', tips: all('SELECT * FROM tips WHERE handled = ? ORDER BY received_at DESC LIMIT 200', show), show });
});
router.post('/inbox/:id', requireRole('section_editor'), (req, res) => {
  if (req.body.action === 'delete' && P.atLeast(req.user, 'eic')) run('DELETE FROM tips WHERE id = ?', req.params.id);
  else run('UPDATE tips SET handled = 1 - handled WHERE id = ?', req.params.id);
  res.redirect('/admin/inbox' + (req.query.show ? '?show=' + req.query.show : ''));
});

// ---------- Users and settings ----------
router.get('/users', requireRole('admin'), (req, res) => {
  const users = all(`SELECT u.*, p.name AS person_name, p.status AS person_status FROM users u LEFT JOIN people p ON p.id = u.person_id ORDER BY u.active DESC, u.role DESC, u.email`);
  for (const u of users) u.sections = all('SELECT s.id, s.name FROM user_sections us JOIN sections s ON s.id = us.section_id WHERE us.user_id = ?', u.id);
  res.render('admin/users', {
    title: 'Users and settings', users, people: all('SELECT id, name, status FROM people ORDER BY name'), sections: all('SELECT id, name FROM sections ORDER BY nav_order'),
    subscribers: get('SELECT COUNT(*) AS n FROM newsletter').n,
    emails: all('SELECT * FROM emails ORDER BY id DESC LIMIT 15'),
    backups: require('../../scripts/backup').listBackups(),
    saved: req.query.saved, error: req.query.error, googleOn: auth.googleConfigured(), defaultPassword: auth.passwordIsDefault(),
  });
});
router.post('/users', requireRole('admin'), (req, res) => {
  const b = req.body;
  const role = P.ROLES.includes(b.role) ? b.role : 'contributor';
  if (b.action === 'add') {
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return res.redirect('/admin/users?error=' + encodeURIComponent('Enter a valid email.'));
    if (get('SELECT 1 AS x FROM users WHERE email = ?', email)) return res.redirect('/admin/users?error=' + encodeURIComponent('That account already exists.'));
    let personId = parseInt(b.person_id, 10) || null;
    if (!personId && b.name) personId = run('INSERT INTO people (name, slug, masthead_role) VALUES (?, ?, ?)', b.name.trim(), uniqueSlug('people', b.name), role === 'contributor' ? 'writer' : 'editor').lastInsertRowid;
    const id = run('INSERT INTO users (email, name, role, person_id) VALUES (?, ?, ?, ?)', email, String(b.name || ''), role, personId).lastInsertRowid;
    for (const s of [].concat(b.sections || [])) run('INSERT OR IGNORE INTO user_sections (user_id, section_id) VALUES (?, ?)', id, s);
    return res.redirect('/admin/users?saved=user');
  }
  if (b.action === 'update') {
    const id = parseInt(b.id, 10);
    if (id === req.user.id && (role !== 'admin' || !b.active)) return res.redirect('/admin/users?error=' + encodeURIComponent('You can’t remove your own admin access.'));
    tx(() => {
      run('UPDATE users SET role = ?, person_id = ?, active = ? WHERE id = ?', role, parseInt(b.person_id, 10) || null, b.active ? 1 : 0, id);
      run('DELETE FROM user_sections WHERE user_id = ?', id);
      for (const s of [].concat(b.sections || [])) run('INSERT OR IGNORE INTO user_sections (user_id, section_id) VALUES (?, ?)', id, s);
    });
    return res.redirect('/admin/users?saved=user');
  }
  res.redirect('/admin/users');
});

router.post('/settings', requireRole('admin'), upload.single('logo'), async (req, res) => {
  const b = req.body;
  for (const k of ['site_name', 'tagline', 'founded_year', 'footer_text', 'timezone', 'allowed_domain']) if (b[k] !== undefined) setSetting(k, String(b[k]).trim());
  for (const k of ['accent_color', 'opinion_color']) if (/^#[0-9a-f]{6}$/i.test(b[k] || '')) setSetting(k, b[k]);
  setSetting('admin_can_publish', b.admin_can_publish ? '1' : '0');
  // Password sign-in can only be turned off when Google sign-in works, so nobody gets locked out.
  setSetting('password_login', b.password_login || !auth.googleConfigured() ? '1' : '0');
  if (b.new_password || b.confirm_password) {
    if (String(b.new_password).length < 5) return res.redirect('/admin/users?error=' + encodeURIComponent('The new password must be at least 5 characters.'));
    if (b.new_password !== b.confirm_password) return res.redirect('/admin/users?error=' + encodeURIComponent('The two new passwords don’t match.'));
    auth.setPassword(b.new_password);
    // Everyone who signed in with the old password is signed out, except the person changing it.
    run('DELETE FROM sessions WHERE sid != ?', req.sessionID);
  }
  try { Intl.DateTimeFormat('en-US', { timeZone: getSettings().timezone }); } catch { setSetting('timezone', 'America/New_York'); }
  setSetting('social_links', JSON.stringify(parseLinks(b.social_links)));
  setSetting('nav_extra', JSON.stringify(parseLinks(b.nav_extra)));
  if (b.remove_logo) setSetting('logo_id', '');
  if (req.file) {
    try { setSetting('logo_id', (await saveUpload(req.file, { alt: getSettings().site_name }, req.user.id)).id); }
    catch (e) { return res.redirect('/admin/users?error=' + encodeURIComponent(e.message)); }
  }
  res.redirect('/admin/users?saved=settings');
});
// One link per line: "Label | https://url"
function parseLinks(text) {
  return String(text || '').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((p) => p[0] && p[1] && /^(https?:\/\/|\/)/.test(p[1])).map(([label, url]) => ({ label, url })).slice(0, 20);
}

// Everything the paper has published, to move to another tool if it ever needs to.
router.get('/export/wordpress.xml', requireRole('admin'), (req, res) => {
  const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  res.type('application/xml').attachment(`${slugifyName()}-wordpress-${new Date().toISOString().slice(0, 10)}.xml`);
  res.send(require('../export').wordpressXml(base));
});
// Make a fresh backup (cheap: unchanged photos are shared with last night's) and download it.
router.get('/backup/download', requireRole('admin'), (req, res) => {
  const backup = require('../../scripts/backup');
  let dest;
  try { dest = backup.runBackup(); } catch (e) { console.error('backup failed', e); return res.redirect('/admin/users?error=' + encodeURIComponent('The backup failed: ' + e.message)); }
  const name = `${slugifyName()}-backup-${require('node:path').basename(dest)}`;
  res.attachment(name + '.tar.gz');
  res.type('application/gzip');
  require('../tar').tarGz(dest, name, res, (err) => { if (err) { console.error('backup download failed:', err.message); res.destroy(); } });
});
router.get('/export/content.json', requireRole('admin'), (req, res) => {
  const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  res.attachment(`${slugifyName()}-content-${new Date().toISOString().slice(0, 10)}.json`);
  res.type('application/json').send(JSON.stringify(require('../export').fullJson(base), null, 2));
});
function slugifyName() { return require('../db').slugify(getSettings().site_name); }

router.post('/newsletter/remove', requireRole('admin'), (req, res) => {
  const r = run('DELETE FROM newsletter WHERE email = ?', String(req.body.email || '').trim());
  res.redirect('/admin/users?' + (r.changes ? 'saved=unsubscribed' : 'error=' + encodeURIComponent('That email isn’t on the newsletter list.')) + '#newsletter');
});

router.get('/newsletter.csv', requireRole('admin'), (req, res) => {
  res.type('text/csv').attachment('newsletter-subscribers.csv');
  res.send('email,signed_up\n' + all('SELECT email, created_at FROM newsletter ORDER BY id').map((r) => `"${r.email.replace(/"/g, '""')}",${r.created_at}`).join('\n'));
});

module.exports = router;
