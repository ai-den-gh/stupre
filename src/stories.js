const { get, all, run, tx, now, getSettings } = require('./db');
const { getMedia, getMediaMap, sendEmail, todayLocal, fmtDateTime } = require('./util');

const STATUS_LABELS = {
  draft: 'Draft', review: 'In review', changes: 'Changes requested', scheduled: 'Scheduled',
  published: 'Published', unpublished: 'Unpublished', publishing: 'Publishing…',
};

const CARD_SQL = `
  SELECT s.id, s.title, s.slug, s.dek, s.format, s.is_opinion, s.opinion_role, s.published_at, s.updated_at, s.status,
         s.featured_image_id, sec.name AS section_name, sec.slug AS section_slug, sec.color AS section_color
  FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id`;

function authorsOf(storyId) {
  return all(`SELECT p.* FROM story_authors sa JOIN people p ON p.id = sa.person_id WHERE sa.story_id = ? ORDER BY sa.position`, storyId);
}

// Add authors and image to story rows for cards and lists: two queries for the whole list.
async function decorate(rows) {
  if (!rows.length) return rows;
  const ids = rows.map((r) => r.id);
  const authors = await all(`SELECT sa.story_id, p.* FROM story_authors sa JOIN people p ON p.id = sa.person_id
    WHERE sa.story_id IN (${ids.map(() => '?').join(',')}) ORDER BY sa.story_id, sa.position`, ...ids);
  const media = await getMediaMap(rows.map((r) => r.featured_image_id));
  for (const r of rows) {
    r.authors = authors.filter((a) => a.story_id === r.id).map(({ story_id, ...a }) => a);
    r.image = media[r.featured_image_id] || null;
    r.url = storyUrl(r);
  }
  return rows;
}

function storyUrl(s) {
  return `/${s.section_slug || 'story'}/${s.slug}`;
}

async function cards(where = '1=1', params = [], { limit = 12, offset = 0, order = 's.published_at DESC' } = {}) {
  return decorate(await all(`${CARD_SQL} WHERE s.status = 'published' AND (${where}) ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, limit, offset));
}
async function countPublished(where = '1=1', params = []) {
  return (await get(`SELECT COUNT(*) AS n FROM stories s WHERE s.status = 'published' AND (${where})`, ...params)).n;
}
// Published stories by id, in the order given.
async function cardsByIds(ids) {
  const list = (ids || []).filter(Boolean).map(Number);
  if (!list.length) return [];
  const rows = await all(`${CARD_SQL} WHERE s.id IN (${list.map(() => '?').join(',')}) AND s.status = 'published'`, ...list);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  return decorate(list.map((id) => byId[id]).filter(Boolean));
}

async function mostRead({ days = 7, sectionId = null, limit = 5 } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const params = [since];
  let extra = '';
  if (sectionId) { extra = 'AND s.section_id = ?'; params.push(sectionId); }
  return decorate(await all(`${CARD_SQL} JOIN (SELECT story_id, SUM(count) AS views FROM views WHERE day >= ? GROUP BY story_id) v ON v.story_id = s.id
    WHERE s.status = 'published' ${extra} ORDER BY v.views DESC LIMIT ?`, ...params, limit));
}

function recordView(storyId) {
  return run(`INSERT INTO views (story_id, day, count) VALUES (?, ?, 1) ON CONFLICT(story_id, day) DO UPDATE SET count = count + 1`, storyId, todayLocal());
}

async function loadStory(id) {
  const s = await get(`SELECT s.*, sec.name AS section_name, sec.slug AS section_slug, sec.color AS section_color FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id WHERE s.id = ?`, id);
  if (!s) return null;
  [s.authors, s.tags, s.corrections, s.image] = await Promise.all([
    authorsOf(s.id),
    all('SELECT tag FROM story_tags WHERE story_id = ? ORDER BY tag', s.id).then((r) => r.map((x) => x.tag)),
    all('SELECT * FROM corrections WHERE story_id = ? ORDER BY created_at', s.id),
    getMedia(s.featured_image_id),
  ]);
  s.url = storyUrl(s);
  return s;
}

// Every story with its authors, tags, corrections and featured image, in five queries
// (for exports, which would be far too slow one story at a time on a remote database).
async function loadAllStories() {
  const [stories, authors, tags, corrections] = await Promise.all([
    all(`SELECT s.*, sec.name AS section_name, sec.slug AS section_slug, sec.color AS section_color FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id ORDER BY s.id`),
    all('SELECT sa.story_id, p.* FROM story_authors sa JOIN people p ON p.id = sa.person_id ORDER BY sa.story_id, sa.position'),
    all('SELECT story_id, tag FROM story_tags ORDER BY tag'),
    all('SELECT * FROM corrections ORDER BY created_at'),
  ]);
  const media = await getMediaMap(stories.map((x) => x.featured_image_id));
  const group = (rows) => rows.reduce((m, r) => { (m[r.story_id] = m[r.story_id] || []).push(r); return m; }, {});
  const A = group(authors), T = group(tags), C = group(corrections);
  for (const x of stories) {
    x.authors = (A[x.id] || []).map(({ story_id, ...p }) => p);
    x.tags = (T[x.id] || []).map((t) => t.tag);
    x.corrections = C[x.id] || [];
    x.image = media[x.featured_image_id] || null;
    x.url = storyUrl(x);
  }
  return stories;
}

async function snapshot(story) {
  const s = await loadStory(story.id || story);
  return JSON.stringify({
    title: s.title, dek: s.dek, body: s.body, section_id: s.section_id, featured_image_id: s.featured_image_id,
    format: s.format, is_opinion: s.is_opinion, opinion_role: s.opinion_role, seo_title: s.seo_title, seo_description: s.seo_description,
    authors: s.authors.map((a) => a.id), tags: s.tags,
  });
}
async function addRevision(storyId, userId, kind = 'save', data = null) {
  await run('INSERT INTO revisions (story_id, data, kind, user_id) VALUES (?, ?, ?, ?)', storyId, data || await snapshot(storyId), kind, userId);
  // Keep the last 100 revisions per story.
  await run(`DELETE FROM revisions WHERE story_id = ? AND id NOT IN (SELECT id FROM revisions WHERE story_id = ? ORDER BY id DESC LIMIT 100)`, storyId, storyId);
}

async function notifyContributors(story, subject, body) {
  const emails = new Set();
  const creator = story.created_by && await get('SELECT email FROM users WHERE id = ?', story.created_by);
  if (creator) emails.add(creator.email);
  for (const u of await all(`SELECT u.email FROM users u JOIN story_authors sa ON sa.person_id = u.person_id WHERE sa.story_id = ? AND u.active = 1`, story.id)) emails.add(u.email);
  await Promise.all([...emails].map((e) => sendEmail(e, subject, body)));
}

async function setStatus(story, to, user, note = '') {
  const from = story.status;
  const t = now();
  const fields = { status: to };
  if (to === 'published') {
    fields.published_at = story.published_at || t;
    fields.publish_at = null;
  }
  await tx(async () => {
    await run(`UPDATE stories SET status = ?, published_at = COALESCE(?, published_at), publish_at = CASE WHEN ? = 'published' THEN NULL ELSE publish_at END, modified_at = ? WHERE id = ?`,
      to, fields.published_at || null, to, t, story.id);
    await run('INSERT INTO status_log (story_id, from_status, to_status, note, user_id) VALUES (?, ?, ?, ?, ?)', story.id, from, to, note, user ? user.id : null);
  });
  const base = process.env.BASE_URL || '';
  const site = (await getSettings()).site_name;
  const fresh = await loadStory(story.id);
  if (to === 'review') {
    // Tell the editors who can approve it: this section's editors and the editor-in-chief.
    const editors = await all(`SELECT DISTINCT u.email FROM users u LEFT JOIN people p ON p.id = u.person_id
      WHERE u.active = 1 AND (p.status IS NULL OR p.status != 'alumni') AND u.id IS NOT ?
        AND (u.role = 'eic' OR (u.role = 'section_editor' AND u.id IN (SELECT user_id FROM user_sections WHERE section_id = ?)))`,
    user ? user.id : null, fresh.section_id ?? -1);
    const by = fresh.authors.map((a) => a.name).join(', ') || (user ? user.name || user.email : 'A writer');
    await Promise.all(editors.map((e) => sendEmail(e.email, `[${site}] Ready for review: ${fresh.title}`,
      `${by} submitted "${fresh.title}"${fresh.section_name ? ' for ' + fresh.section_name : ''}.\n\nReview it: ${base}/admin/stories/${fresh.id}`)));
  } else if (to === 'changes') {
    await notifyContributors(fresh, `[${site}] Changes requested: ${fresh.title}`,
      `${user ? user.name || user.email : 'An editor'} asked for changes to "${fresh.title}".\n\n${note ? 'Note: ' + note + '\n\n' : ''}Open it: ${base}/admin/stories/${fresh.id}`);
  } else if (to === 'published' && from !== 'published') {
    await notifyContributors(fresh, `[${site}] Published: ${fresh.title}`, `"${fresh.title}" is now live.\n\n${base}${fresh.url}`);
  } else if (to === 'scheduled') {
    await notifyContributors(fresh, `[${site}] Scheduled: ${fresh.title}`, `"${fresh.title}" is scheduled to go live ${fmtDateTime(fresh.publish_at)}.\n\n${base}/admin/stories/${fresh.id}`);
  }
}

// Publish anything whose scheduled time has passed.
// On Vercel nothing runs in the background, so this is also called as pages are requested
// (at most every 30 s per server instance); see server.js.
async function publishDue() {
  // A claim left over from an instance that stopped mid-publish is retried after 5 minutes.
  await run(`UPDATE stories SET status = 'scheduled' WHERE status = 'publishing' AND modified_at < ?`, new Date(Date.now() - 300000).toISOString());
  const due = await all(`SELECT * FROM stories WHERE status = 'scheduled' AND publish_at IS NOT NULL AND publish_at <= ?`, now());
  let n = 0;
  for (const s of due) {
    // Claim the story first, so two server instances can't both publish it (and both send emails).
    const claimed = await run(`UPDATE stories SET published_at = COALESCE(published_at, publish_at), status = 'publishing', modified_at = ? WHERE id = ? AND status = 'scheduled'`, now(), s.id);
    if (!claimed.changes) continue;
    await setStatus({ ...s, status: 'scheduled' }, 'published', null, 'Published on schedule');
    n++;
  }
  return n;
}

// ---------- Homepage layout ----------
async function emptyLayout() {
  return { lead: null, top: [], rows: (await all('SELECT id FROM sections ORDER BY nav_order, id')).map((s) => ({ section_id: s.id, hidden: false })), banner: { text: '', link: '', color: '', expires_at: null } };
}
async function getLayout(kind = 'published') {
  const r = await get('SELECT data FROM homepage_layouts WHERE kind = ?', kind);
  let data = r ? JSON.parse(r.data) : (kind === 'draft' ? await getLayout('published') : await emptyLayout());
  // Make sure every section has a row (new sections show at the end).
  const known = new Set((data.rows || []).map((x) => x.section_id));
  const ids = (await all('SELECT id FROM sections ORDER BY nav_order, id')).map((s) => s.id);
  data.rows = (data.rows || []).filter((x) => ids.includes(x.section_id));
  for (const id of ids) if (!known.has(id)) data.rows.push({ section_id: id, hidden: false });
  data.top = data.top || [];
  data.banner = data.banner || {};
  return data;
}
function saveLayout(kind, data, userId) {
  return run(`INSERT INTO homepage_layouts (kind, data, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(kind) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    kind, JSON.stringify(data), userId, now());
}
async function activeBanner() {
  const b = (await getLayout('published')).banner;
  if (!b || !b.text) return null;
  if (b.expires_at && b.expires_at <= now()) return null;
  return b;
}

module.exports = {
  STATUS_LABELS, CARD_SQL, authorsOf, decorate, storyUrl, cards, countPublished, cardsByIds, mostRead, recordView,
  loadStory, loadAllStories, snapshot, addRevision, setStatus, publishDue, getLayout, saveLayout, activeBanner, emptyLayout,
};
