const express = require('express');
const { get, all, run, getSettings } = require('../db');
const { rateLimited } = require('../auth');
const S = require('../stories');
const G = require('../games');
const E = require('../engage');
const { getMedia, getMediaMap, renderBlocks, plain, sendEmail } = require('../util');

const router = express.Router();
const PER_PAGE = 12;

// Simple per-visitor limit on the public forms: 5 posts per 10 minutes (counted in the database,
// so it holds across server instances).
async function rateLimit(req, res, next) {
  if (await rateLimited('form:' + req.path + ':' + req.ip, 5, 600000)) {
    return res.status(429).render('public/message', { title: 'Slow down', heading: 'Too many messages', message: 'Please wait a few minutes and try again.' });
  }
  next();
}

const xml = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const base = (req) => process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;

// RSS feed of the latest 30 stories (also /:section/feed.xml).
async function feed(req, res, section) {
  const site = await getSettings();
  const items = await (section ? S.cards('s.section_id = ?', [section.id], { limit: 30 }) : S.cards('1=1', [], { limit: 30 }));
  const b = base(req);
  res.type('application/rss+xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${xml(site.site_name + (section ? ' – ' + section.name : ''))}</title><link>${b}/${section ? section.slug : ''}</link><description>${xml(section ? section.description : site.tagline)}</description>
${items.map((s) => `<item><title>${xml(s.title)}</title><link>${b}${s.url}</link><guid>${b}${s.url}</guid><pubDate>${new Date(s.published_at).toUTCString()}</pubDate><description>${xml(s.dek)}</description>${s.authors.length ? `<author>${xml(s.authors.map((a) => a.name).join(', '))}</author>` : ''}</item>`).join('\n')}
</channel></rss>`);
}
router.get('/feed.xml', (req, res) => feed(req, res, null));
router.get('/:slug/feed.xml', async (req, res, next) => {
  const section = await get('SELECT * FROM sections WHERE slug = ?', req.params.slug);
  return section ? feed(req, res, section) : next();
});

router.get('/sitemap.xml', async (req, res) => {
  const b = base(req);
  const [games, sections, pages] = await Promise.all([all("SELECT slug FROM games WHERE status = 'published'"), all('SELECT slug FROM sections'), all('SELECT slug FROM pages')]);
  const urls = ['/', '/staff', '/print', '/multimedia', '/games']
    .concat(games.map((r) => '/games/' + r.slug), sections.map((r) => '/' + r.slug), pages.map((r) => '/' + r.slug))
    .map((u) => `<url><loc>${b}${u}</loc></url>`);
  for (const s of await all(`SELECT s.slug, COALESCE(sec.slug, 'story') AS sec, COALESCE(s.updated_at, s.published_at) AS mod FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id WHERE s.status = 'published' ORDER BY s.published_at DESC LIMIT 5000`)) {
    urls.push(`<url><loc>${b}/${xml(s.sec)}/${xml(s.slug)}</loc><lastmod>${s.mod}</lastmod></url>`);
  }
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`);
});
router.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nSitemap: ${base(req)}/sitemap.xml\n`));

router.get('/', async (req, res) => {
  const layout = await S.getLayout('published');
  // Everything that doesn't depend on the layout is fetched at the same time.
  const [pinnedLead, picked, latest, withImage, sections, mostRead, games, issue, multimedia, openPoll] = await Promise.all([
    layout.lead ? S.cardsByIds([layout.lead]) : [],
    S.cardsByIds(layout.top),
    S.cards('1=1', [], { limit: 8 }),
    S.cards('s.featured_image_id IS NOT NULL', [], { limit: 1 }),
    all('SELECT * FROM sections'),
    S.mostRead({ limit: 5 }),
    G.latestGames(3),
    latestIssue(),
    S.cards("s.format IN ('gallery','video')", [], { limit: 4 }),
    E.latestOpenPoll(),
  ]);
  const poll = openPoll ? await E.pollView(openPoll, E.voterId(req, res)) : null;
  const lead = pinnedLead[0] || withImage[0] || latest[0] || null;
  const used = new Set(lead ? [lead.id] : []);
  let top = picked.filter((s) => !used.has(s.id));
  if (top.length < 3) top = top.concat(latest.filter((s) => !used.has(s.id) && !top.some((t) => t.id === s.id))).slice(0, 4);
  top.forEach((s) => used.add(s.id));
  const shown = layout.rows.filter((r) => !r.hidden).map((r) => sections.find((x) => x.id === r.section_id)).filter(Boolean);
  const perSection = await Promise.all(shown.map((section) => S.cards('s.section_id = ?', [section.id], { limit: 10 })));
  const rows = shown.map((section, i) => ({ section, items: perSection[i].filter((s) => !used.has(s.id)).slice(0, 3) })).filter((r) => r.items.length);
  res.render('public/home', {
    lead, top, rows, mostRead, games, issue, multimedia, poll,
    TYPES_LABELS: Object.fromEntries(Object.entries(G.TYPES).map(([k, v]) => [k, v.label])),
  });
});

async function withIssueFiles(issues) {
  const media = await getMediaMap(issues.flatMap((i) => [i.cover_id, i.pdf_id]));
  for (const i of issues) { i.cover = media[i.cover_id] || null; i.pdf = media[i.pdf_id] || null; }
  return issues;
}
async function latestIssue() {
  return (await withIssueFiles(await all('SELECT * FROM print_issues ORDER BY date DESC, id DESC LIMIT 1')))[0];
}
function pager(req, total) {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  return { page, pages: Math.max(1, Math.ceil(total / PER_PAGE)), offset: (page - 1) * PER_PAGE };
}

router.get('/search', async (req, res) => {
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
    p = pager(req, await S.countPublished(where, params));
    results = await S.cards(where, [...params, ...words.map(like), ...words.map(like)], {
      limit: PER_PAGE, offset: p.offset, order: `(${inTitle}) DESC, (${inDek}) DESC, s.published_at DESC`,
    });
  }
  res.render('public/list', { title: q ? `Search: ${q}` : 'Search', heading: 'Search', q, stories: results, pager: p, searchPage: true });
});

router.get('/tag/:tag', async (req, res) => {
  const tag = req.params.tag;
  const where = 's.id IN (SELECT story_id FROM story_tags WHERE tag = ?)';
  const p = pager(req, await S.countPublished(where, [tag]));
  res.render('public/list', { title: `Tagged “${tag}”`, heading: `Tagged “${tag}”`, stories: await S.cards(where, [tag], { limit: PER_PAGE, offset: p.offset }), pager: p });
});

router.get('/multimedia', async (req, res) => {
  const where = "s.format IN ('gallery','video')";
  const p = pager(req, await S.countPublished(where));
  res.render('public/list', { title: 'Multimedia', heading: 'Multimedia', intro: 'Photo galleries and video from our staff.', emptyText: 'No galleries or videos yet. Check back soon.', stories: await S.cards(where, [], { limit: PER_PAGE, offset: p.offset }), pager: p });
});

router.get('/print', async (req, res) => {
  const issues = await withIssueFiles(await all('SELECT * FROM print_issues ORDER BY date DESC, id DESC'));
  res.render('public/print', { title: 'Print archive', issues });
});

router.get('/staff', async (req, res) => {
  const people = await all("SELECT * FROM people WHERE status = 'active' ORDER BY sort_order, name");
  const photos = await getMediaMap(people.map((p) => p.photo_id));
  for (const p of people) p.photo = photos[p.photo_id] || null;
  const groups = [['editor', 'Editors'], ['writer', 'Writers'], ['photographer', 'Photographers'], ['other', 'Staff'], ['adviser', 'Adviser']]
    .map(([k, label]) => ({ label, people: people.filter((p) => (p.masthead_role || 'other') === k) })).filter((g) => g.people.length);
  res.render('public/staff', { title: 'Staff', groups });
});

router.get('/author/:slug', async (req, res, next) => {
  const person = await get('SELECT * FROM people WHERE slug = ?', req.params.slug);
  if (!person) return next();
  person.photo = await getMedia(person.photo_id);
  const where = 's.id IN (SELECT story_id FROM story_authors WHERE person_id = ?)';
  const p = pager(req, await S.countPublished(where, [person.id]));
  const [stories, photos] = await Promise.all([
    S.cards(where, [person.id], { limit: PER_PAGE, offset: p.offset }),
    all("SELECT * FROM media WHERE credit_person_id = ? AND type = 'image' ORDER BY id DESC LIMIT 8", person.id),
  ]);
  res.render('public/author', { title: person.name, person, stories, pager: p, photos });
});

router.post('/newsletter', rateLimit, async (req, res) => {
  const email = String(req.body.email || '').trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !req.body.website) await run('INSERT OR IGNORE INTO newsletter (email) VALUES (?)', email);
  res.render('public/message', { title: 'Thanks!', heading: 'You’re signed up', message: 'Thanks for subscribing to our newsletter.' });
});

router.post('/contact', rateLimit, async (req, res) => {
  const message = String(req.body.message || '').trim();
  if (req.body.website) return res.redirect('/contact'); // spam trap
  if (!message) return res.redirect('/contact?error=1#tip');
  await run('INSERT INTO tips (name, email, message, type) VALUES (?, ?, ?, ?)',
    String(req.body.name || '').slice(0, 200), String(req.body.email || '').slice(0, 200), message.slice(0, 20000), req.body.type === 'letter' ? 'letter' : 'tip');
  // Let the editor-in-chief know. The message itself stays in the inbox, not in email, since tips can be sensitive.
  const kind = req.body.type === 'letter' ? 'letter to the editor' : 'news tip';
  const site = (await getSettings()).site_name;
  const eics = await all("SELECT u.email FROM users u LEFT JOIN people pe ON pe.id = u.person_id WHERE u.role = 'eic' AND u.active = 1 AND (pe.status IS NULL OR pe.status != 'alumni')");
  await Promise.all(eics.map((u) => sendEmail(u.email, `[${site}] New ${kind}`, `A new ${kind} arrived through the website.\n\nRead it in the inbox: ${process.env.BASE_URL || ''}/admin/inbox`)));
  res.render('public/message', { title: 'Thank you', heading: 'Thank you', message: 'Your message went to our editors. If you left an email, we may be in touch.' });
});

// Games: puzzles made by staff in the admin.
router.get('/games', async (req, res) => {
  const total = (await get("SELECT COUNT(*) AS n FROM games WHERE status = 'published'")).n;
  const p = pager(req, total);
  res.render('public/games', { title: 'Games', description: 'Quizzes and puzzles from our staff.', games: await G.latestGames(PER_PAGE, p.offset), TYPES: G.TYPES, pager: p });
});
router.get('/games/:slug', async (req, res, next) => {
  const game = await get("SELECT * FROM games WHERE slug = ? AND status = 'published'", req.params.slug);
  if (!game) return next();
  const [more, play] = await Promise.all([
    all("SELECT * FROM games WHERE status = 'published' AND id != ? ORDER BY published_at DESC LIMIT 3", game.id),
    G.publicData(game),
  ]);
  res.render('public/game', { title: game.title, description: game.intro || G.TYPES[game.type].blurb, game, play, TYPES: G.TYPES, more });
});

// /:slug is a section or a fixed page.
router.get('/:slug', async (req, res, next) => {
  const section = await get('SELECT * FROM sections WHERE slug = ?', req.params.slug);
  if (section) {
    const pinned = section.pinned_story_id ? (await S.cardsByIds([section.pinned_story_id]))[0] : null;
    const where = 's.section_id = ? AND s.id IS NOT ?';
    const params = [section.id, pinned ? pinned.id : null];
    const p = pager(req, await S.countPublished(where, params));
    const [stories, mostRead] = await Promise.all([
      S.cards(where, params, { limit: PER_PAGE, offset: p.offset }),
      S.mostRead({ sectionId: section.id, limit: 5 }),
    ]);
    return res.render('public/section', {
      title: section.name, description: section.description, section, pinned: p.page === 1 ? pinned : null, stories, pager: p, mostRead,
    });
  }
  const page = await get('SELECT * FROM pages WHERE slug = ?', req.params.slug);
  if (page) return res.render('public/page', { title: page.title, page, bodyHtml: await renderBlocks(page.body), showForm: page.slug === 'contact', error: req.query.error });
  next();
});

// ---------- Reader extras: reactions and polls ----------
// Votes and reactions per address are capped, so clearing cookies doesn't allow endless votes.
const voteLimited = (req) => rateLimited('vote:' + req.ip, 120, 3600000);
const wantsJson = (req) => (req.get('accept') || '').includes('application/json');
const backTo = (next, fallback) => (typeof next === 'string' && /^\/(?!\/)/.test(next) ? next : fallback);
// With JavaScript the box is swapped in place; without it, the page reloads at the box.
function sendPart(req, res, view, locals, fallback) {
  if (!wantsJson(req)) return res.redirect(fallback);
  res.render(view, locals, (e, html) => (e ? res.status(500).json({ error: 'Something went wrong.' }) : res.json({ html })));
}

router.post('/stories/:id/react', async (req, res) => {
  const story = await get("SELECT id FROM stories WHERE id = ? AND status = 'published'", req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found.' });
  if (await voteLimited(req)) return res.status(429).json({ error: 'Too many reactions. Try again later.' });
  const voter = E.voterId(req, res, { create: true });
  await E.react(story.id, voter, String(req.body.emoji || ''));
  sendPart(req, res, 'partials/reactions', { r: await E.reactionSummary(story.id, voter) }, backTo(req.body.next, '/') + '#reactions');
});

router.get('/polls/:id', async (req, res, next) => {
  const p = await get("SELECT * FROM polls WHERE id = ? AND status IN ('open', 'closed')", req.params.id);
  if (!p) return next();
  const poll = await E.pollView(p, E.voterId(req, res));
  res.render('public/poll', { title: poll.question, description: 'Reader poll: ' + poll.question, poll });
});

router.post('/polls/:id/vote', async (req, res) => {
  const p = await get("SELECT * FROM polls WHERE id = ? AND status IN ('open', 'closed')", req.params.id);
  if (!p) return res.status(404).json({ error: 'Poll not found.' });
  const choice = parseInt(req.body.choice, 10);
  const parsed = E.parsePoll(p);
  if (await voteLimited(req)) return res.status(429).json({ error: 'Too many votes. Try again later.' });
  const voter = E.voterId(req, res, { create: true });
  if (E.isOpen(parsed) && choice >= 0 && choice < parsed.options.length) await E.vote(p.id, voter, choice);
  sendPart(req, res, 'partials/poll', { poll: await E.pollView(p, voter), next: backTo(req.body.next, '/polls/' + p.id) }, backTo(req.body.next, '/polls/' + p.id) + '#poll-' + p.id);
});

async function renderArticle(res, story, preview = false) {
  const voter = preview ? null : E.voterId(res.req, res);
  const [related, bodyHtml, mostRead, photos, reactions, storyPoll] = await Promise.all([
    story.section_id ? S.cards('s.section_id = ? AND s.id != ?', [story.section_id, story.id], { limit: 3 }) : [],
    renderBlocks(story.body),
    S.mostRead({ limit: 5 }),
    getMediaMap(story.authors.map((a) => a.photo_id)),
    E.reactionSummary(story.id, voter),
    E.pollForStory(story.id),
  ]);
  for (const a of story.authors) a.photo = photos[a.photo_id] || null;
  const poll = storyPoll ? await E.pollView(storyPoll, voter) : null;
  res.render('public/article', {
    title: story.seo_title || story.title, description: story.seo_description || story.dek || plain(story.body_text).slice(0, 160),
    story, bodyHtml, related, mostRead, preview, reactions, poll,
    ogImage: story.image ? story.image.filename : null,
  });
}

router.get('/:section/:slug', async (req, res, next) => {
  const row = await get(`SELECT s.id FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id
    WHERE s.slug = ? AND COALESCE(sec.slug, 'story') = ? AND s.status = 'published'`, req.params.slug, req.params.section);
  if (!row) return next();
  const story = await S.loadStory(row.id);
  if (!req.user) await S.recordView(story.id);
  await renderArticle(res, story);
});

module.exports = router;
module.exports.renderArticle = renderArticle;
