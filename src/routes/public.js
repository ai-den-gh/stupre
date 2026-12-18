const express = require('express');
const { get, all, run, getSettings } = require('../db');
const S = require('../stories');
const G = require('../games');
const { getMedia, renderBlocks, plain, sendEmail } = require('../util');

const router = express.Router();
const PER_PAGE = 12;

// Simple per-visitor limit on the public forms: 5 posts per 10 minutes.
const hits = new Map();
function rateLimit(req, res, next) {
  const key = req.ip + req.path, t = Date.now();
  const list = (hits.get(key) || []).filter((x) => t - x < 600000);
  if (list.length >= 5) return res.status(429).render('public/message', { title: 'Slow down', heading: 'Too many messages', message: 'Please wait a few minutes and try again.' });
  list.push(t); hits.set(key, list);
  next();
}
setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.every((x) => t - x > 600000)) hits.delete(k); }, 600000).unref();

const xml = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const base = (req) => process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;

// RSS feed of the latest 30 stories (also /:section/feed.xml).
function feed(req, res, section) {
  const site = getSettings();
  const items = section ? S.cards('s.section_id = ?', [section.id], { limit: 30 }) : S.cards('1=1', [], { limit: 30 });
  const b = base(req);
  res.type('application/rss+xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${xml(site.site_name + (section ? ' – ' + section.name : ''))}</title><link>${b}/${section ? section.slug : ''}</link><description>${xml(section ? section.description : site.tagline)}</description>
${items.map((s) => `<item><title>${xml(s.title)}</title><link>${b}${s.url}</link><guid>${b}${s.url}</guid><pubDate>${new Date(s.published_at).toUTCString()}</pubDate><description>${xml(s.dek)}</description>${s.authors.length ? `<author>${xml(s.authors.map((a) => a.name).join(', '))}</author>` : ''}</item>`).join('\n')}
</channel></rss>`);
}
router.get('/feed.xml', (req, res) => feed(req, res, null));
router.get('/:slug/feed.xml', (req, res, next) => {
  const section = get('SELECT * FROM sections WHERE slug = ?', req.params.slug);
  return section ? feed(req, res, section) : next();
});

router.get('/sitemap.xml', (req, res) => {
  const b = base(req);
  const urls = ['/', '/staff', '/print', '/multimedia', '/games']
    .concat(all("SELECT slug FROM games WHERE status = 'published'").map((r) => '/games/' + r.slug), all('SELECT slug FROM sections').map((r) => '/' + r.slug), all('SELECT slug FROM pages').map((r) => '/' + r.slug))
    .map((u) => `<url><loc>${b}${u}</loc></url>`);
  for (const s of all(`SELECT s.slug, COALESCE(sec.slug, 'story') AS sec, COALESCE(s.updated_at, s.published_at) AS mod FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id WHERE s.status = 'published' ORDER BY s.published_at DESC LIMIT 5000`)) {
    urls.push(`<url><loc>${b}/${xml(s.sec)}/${xml(s.slug)}</loc><lastmod>${s.mod}</lastmod></url>`);
  }
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`);
});
router.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nSitemap: ${base(req)}/sitemap.xml\n`));

router.get('/', (req, res) => {
  const layout = S.getLayout('published');
  let lead = layout.lead ? S.cardsByIds([layout.lead])[0] : null;
  if (!lead) lead = S.cards('s.featured_image_id IS NOT NULL', [], { limit: 1 })[0] || S.cards('1=1', [], { limit: 1 })[0] || null;
  const used = new Set(lead ? [lead.id] : []);
  let top = S.cardsByIds(layout.top).filter((s) => !used.has(s.id));
  if (top.length < 3) top = top.concat(S.cards('1=1', [], { limit: 8 }).filter((s) => !used.has(s.id) && !top.some((t) => t.id === s.id))).slice(0, 4);
  top.forEach((s) => used.add(s.id));
  const rows = [];
  for (const r of layout.rows) {
    if (r.hidden) continue;
    const section = get('SELECT * FROM sections WHERE id = ?', r.section_id);
    if (!section) continue;
    const items = S.cards('s.section_id = ?', [section.id], { limit: 10 }).filter((s) => !used.has(s.id)).slice(0, 3);
    if (items.length) rows.push({ section, items });
  }
  res.render('public/home', {
    lead, top, rows,
    mostRead: S.mostRead({ limit: 5 }),
    games: G.latestGames(3), TYPES_LABELS: Object.fromEntries(Object.entries(G.TYPES).map(([k, v]) => [k, v.label])),
    issue: latestIssue(),
    multimedia: S.cards("s.format IN ('gallery','video')", [], { limit: 4 }),
  });
});

function latestIssue() {
  const i = get('SELECT * FROM print_issues ORDER BY date DESC, id DESC LIMIT 1');
  if (i) { i.cover = getMedia(i.cover_id); i.pdf = getMedia(i.pdf_id); }
  return i;
}
function pager(req, total) {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  return { page, pages: Math.max(1, Math.ceil(total / PER_PAGE)), offset: (page - 1) * PER_PAGE };
}

router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 200);
  let results = [], p = { page: 1, pages: 1 };
  const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 1 || /\d/.test(w)).slice(0, 8);
  if (words.length) {
    // Every word must appear in the headline, dek or text. Headline matches come first, then dek, then newest.
    const like = (w) => '%' + w.replace(/[%_\\]/g, (c) => '\\' + c) + '%';
    const one = "(s.title LIKE ? ESCAPE '\\' OR s.dek LIKE ? ESCAPE '\\' OR s.body_text LIKE ? ESCAPE '\\')";
    const where = words.map(() => one).join(' AND ');
    const params = words.flatMap((w) => [like(w), like(w), like(w)]);
    const inTitle = words.map(() => "(s.title LIKE ? ESCAPE '\\')").join(' + ');
    const inDek = words.map(() => "(s.dek LIKE ? ESCAPE '\\')").join(' + ');
    p = pager(req, S.countPublished(where, params));
    results = S.cards(where, [...params, ...words.map(like), ...words.map(like)], {
      limit: PER_PAGE, offset: p.offset, order: `(${inTitle}) DESC, (${inDek}) DESC, s.published_at DESC`,
    });
  }
  res.render('public/list', { title: q ? `Search: ${q}` : 'Search', heading: 'Search', q, stories: results, pager: p, searchPage: true });
});

router.get('/tag/:tag', (req, res) => {
  const tag = req.params.tag;
  const where = 's.id IN (SELECT story_id FROM story_tags WHERE tag = ?)';
  const p = pager(req, S.countPublished(where, [tag]));
  res.render('public/list', { title: `Tagged “${tag}”`, heading: `Tagged “${tag}”`, stories: S.cards(where, [tag], { limit: PER_PAGE, offset: p.offset }), pager: p });
});

router.get('/multimedia', (req, res) => {
  const where = "s.format IN ('gallery','video')";
  const p = pager(req, S.countPublished(where));
  res.render('public/list', { title: 'Multimedia', heading: 'Multimedia', intro: 'Photo galleries and video from our staff.', stories: S.cards(where, [], { limit: PER_PAGE, offset: p.offset }), pager: p });
});

router.get('/print', (req, res) => {
  const issues = all('SELECT * FROM print_issues ORDER BY date DESC, id DESC');
  for (const i of issues) { i.cover = getMedia(i.cover_id); i.pdf = getMedia(i.pdf_id); }
  res.render('public/print', { title: 'Print archive', issues });
});

router.get('/staff', (req, res) => {
  const people = all("SELECT * FROM people WHERE status = 'active' ORDER BY sort_order, name");
  for (const p of people) p.photo = getMedia(p.photo_id);
  const groups = [['editor', 'Editors'], ['writer', 'Writers'], ['photographer', 'Photographers'], ['other', 'Staff'], ['adviser', 'Adviser']]
    .map(([k, label]) => ({ label, people: people.filter((p) => (p.masthead_role || 'other') === k) })).filter((g) => g.people.length);
  res.render('public/staff', { title: 'Staff', groups });
});

router.get('/author/:slug', (req, res, next) => {
  const person = get('SELECT * FROM people WHERE slug = ?', req.params.slug);
  if (!person) return next();
  person.photo = getMedia(person.photo_id);
  const where = 's.id IN (SELECT story_id FROM story_authors WHERE person_id = ?)';
  const p = pager(req, S.countPublished(where, [person.id]));
  const photos = all("SELECT * FROM media WHERE credit_person_id = ? AND type = 'image' ORDER BY id DESC LIMIT 8", person.id);
  res.render('public/author', { title: person.name, person, stories: S.cards(where, [person.id], { limit: PER_PAGE, offset: p.offset }), pager: p, photos });
});

router.post('/newsletter', rateLimit, (req, res) => {
  const email = String(req.body.email || '').trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !req.body.website) run('INSERT OR IGNORE INTO newsletter (email) VALUES (?)', email);
  res.render('public/message', { title: 'Thanks!', heading: 'You’re signed up', message: 'Thanks for subscribing to our newsletter.' });
});

router.post('/contact', rateLimit, (req, res) => {
  const message = String(req.body.message || '').trim();
  if (req.body.website) return res.redirect('/contact'); // spam trap
  if (!message) return res.redirect('/contact?error=1#tip');
  run('INSERT INTO tips (name, email, message, type) VALUES (?, ?, ?, ?)',
    String(req.body.name || '').slice(0, 200), String(req.body.email || '').slice(0, 200), message.slice(0, 20000), req.body.type === 'letter' ? 'letter' : 'tip');
  // Let the editor-in-chief know. The message itself stays in the inbox, not in email, since tips can be sensitive.
  const kind = req.body.type === 'letter' ? 'letter to the editor' : 'news tip';
  const site = getSettings().site_name;
  for (const u of all("SELECT u.email FROM users u LEFT JOIN people pe ON pe.id = u.person_id WHERE u.role = 'eic' AND u.active = 1 AND (pe.status IS NULL OR pe.status != 'alumni')")) {
    sendEmail(u.email, `[${site}] New ${kind}`, `A new ${kind} arrived through the website.\n\nRead it in the inbox: ${process.env.BASE_URL || ''}/admin/inbox`);
  }
  res.render('public/message', { title: 'Thank you', heading: 'Thank you', message: 'Your message went to our editors. If you left an email, we may be in touch.' });
});

// Games: puzzles made by staff in the admin.
router.get('/games', (req, res) => {
  const total = get("SELECT COUNT(*) AS n FROM games WHERE status = 'published'").n;
  const p = pager(req, total);
  res.render('public/games', { title: 'Games', description: 'Quizzes and puzzles from our staff.', games: G.latestGames(PER_PAGE, p.offset), TYPES: G.TYPES, pager: p });
});
router.get('/games/:slug', (req, res, next) => {
  const game = get("SELECT * FROM games WHERE slug = ? AND status = 'published'", req.params.slug);
  if (!game) return next();
  const more = all("SELECT * FROM games WHERE status = 'published' AND id != ? ORDER BY published_at DESC LIMIT 3", game.id);
  res.render('public/game', { title: game.title, description: game.intro || G.TYPES[game.type].blurb, game, play: G.publicData(game), TYPES: G.TYPES, more });
});

// /:slug is a section or a fixed page.
router.get('/:slug', (req, res, next) => {
  const section = get('SELECT * FROM sections WHERE slug = ?', req.params.slug);
  if (section) {
    const pinned = section.pinned_story_id ? S.cardsByIds([section.pinned_story_id])[0] : null;
    const where = 's.section_id = ? AND s.id IS NOT ?';
    const params = [section.id, pinned ? pinned.id : null];
    const p = pager(req, S.countPublished(where, params));
    return res.render('public/section', {
      title: section.name, description: section.description, section, pinned: p.page === 1 ? pinned : null,
      stories: S.cards(where, params, { limit: PER_PAGE, offset: p.offset }), pager: p,
      mostRead: S.mostRead({ sectionId: section.id, limit: 5 }),
    });
  }
  const page = get('SELECT * FROM pages WHERE slug = ?', req.params.slug);
  if (page) return res.render('public/page', { title: page.title, page, bodyHtml: renderBlocks(page.body), showForm: page.slug === 'contact', error: req.query.error });
  next();
});

function renderArticle(res, story, preview = false) {
  const related = story.section_id ? S.cards('s.section_id = ? AND s.id != ?', [story.section_id, story.id], { limit: 3 }) : [];
  res.render('public/article', {
    title: story.seo_title || story.title, description: story.seo_description || story.dek || plain(story.body_text).slice(0, 160),
    story, bodyHtml: renderBlocks(story.body), related, mostRead: S.mostRead({ limit: 5 }), preview,
    ogImage: story.image ? story.image.filename : null,
  });
}

router.get('/:section/:slug', (req, res, next) => {
  const row = get(`SELECT s.id FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id
    WHERE s.slug = ? AND COALESCE(sec.slug, 'story') = ? AND s.status = 'published'`, req.params.slug, req.params.section);
  if (!row) return next();
  const story = S.loadStory(row.id);
  if (!req.user) S.recordView(story.id);
  renderArticle(res, story);
});

module.exports = router;
module.exports.renderArticle = renderArticle;
