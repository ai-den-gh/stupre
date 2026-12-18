const { get, all, run, tx, now, getSettings } = require('./db');
const { getMedia, sendEmail, todayLocal, fmtDateTime } = require('./util');

const STATUS_LABELS = {
  draft: 'Draft', review: 'In review', changes: 'Changes requested', scheduled: 'Scheduled',
  published: 'Published', unpublished: 'Unpublished',
};

const CARD_SQL = `
  SELECT s.id, s.title, s.slug, s.dek, s.format, s.is_opinion, s.opinion_role, s.published_at, s.updated_at, s.status,
         s.featured_image_id, sec.name AS section_name, sec.slug AS section_slug, sec.color AS section_color
  FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id`;

function authorsOf(storyId) {
  return all(`SELECT p.* FROM story_authors sa JOIN people p ON p.id = sa.person_id WHERE sa.story_id = ? ORDER BY sa.position`, storyId);
}

// Add authors and image to story rows for cards and lists.
function decorate(rows) {
  for (const r of rows) {
    r.authors = authorsOf(r.id);
    r.image = getMedia(r.featured_image_id);
    r.url = storyUrl(r);
  }
  return rows;
}

function storyUrl(s) {
  return `/${s.section_slug || 'story'}/${s.slug}`;
}

function cards(where = '1=1', params = [], { limit = 12, offset = 0, order = 's.published_at DESC' } = {}) {
  return decorate(all(`${CARD_SQL} WHERE s.status = 'published' AND (${where}) ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, limit, offset));
}
function countPublished(where = '1=1', params = []) {
  return get(`SELECT COUNT(*) AS n FROM stories s WHERE s.status = 'published' AND (${where})`, ...params).n;
}
function cardsByIds(ids) {
  const out = [];
  for (const id of ids || []) {
    const r = get(`${CARD_SQL} WHERE s.id = ? AND s.status = 'published'`, id);
    if (r) out.push(r);
  }
  return decorate(out);
}

function mostRead({ days = 7, sectionId = null, limit = 5 } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const params = [since];
  let extra = '';
  if (sectionId) { extra = 'AND s.section_id = ?'; params.push(sectionId); }
  return decorate(all(`${CARD_SQL} JOIN (SELECT story_id, SUM(count) AS views FROM views WHERE day >= ? GROUP BY story_id) v ON v.story_id = s.id
    WHERE s.status = 'published' ${extra} ORDER BY v.views DESC LIMIT ?`, ...params, limit));
}

function recordView(storyId) {
  run(`INSERT INTO views (story_id, day, count) VALUES (?, ?, 1) ON CONFLICT(story_id, day) DO UPDATE SET count = count + 1`, storyId, todayLocal());
}

function loadStory(id) {
  const s = get(`SELECT s.*, sec.name AS section_name, sec.slug AS section_slug, sec.color AS section_color FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id WHERE s.id = ?`, id);
  if (!s) return null;
  s.authors = authorsOf(s.id);
  s.tags = all('SELECT tag FROM story_tags WHERE story_id = ? ORDER BY tag', s.id).map((r) => r.tag);
  s.corrections = all('SELECT * FROM corrections WHERE story_id = ? ORDER BY created_at', s.id);
  s.image = getMedia(s.featured_image_id);
  s.url = storyUrl(s);
  return s;
}

function snapshot(story) {
  const s = loadStory(story.id || story);
  return JSON.stringify({
    title: s.title, dek: s.dek, body: s.body, section_id: s.section_id, featured_image_id: s.featured_image_id,
    format: s.format, is_opinion: s.is_opinion, opinion_role: s.opinion_role, seo_title: s.seo_title, seo_description: s.seo_description,
    authors: s.authors.map((a) => a.id), tags: s.tags,
  });
}
function addRevision(storyId, userId, kind = 'save', data = null) {
  run('INSERT INTO revisions (story_id, data, kind, user_id) VALUES (?, ?, ?, ?)', storyId, data || snapshot(storyId), kind, userId);
  // Keep the last 100 revisions per story.
  run(`DELETE FROM revisions WHERE story_id = ? AND id NOT IN (SELECT id FROM revisions WHERE story_id = ? ORDER BY id DESC LIMIT 100)`, storyId, storyId);
}

function notifyContributors(story, subject, body) {
  const emails = new Set();
  const creator = story.created_by && get('SELECT email FROM users WHERE id = ?', story.created_by);
  if (creator) emails.add(creator.email);
  for (const u of all(`SELECT u.email FROM users u JOIN story_authors sa ON sa.person_id = u.person_id WHERE sa.story_id = ? AND u.active = 1`, story.id)) emails.add(u.email);
  for (const e of emails) sendEmail(e, subject, body);
}

function setStatus(story, to, user, note = '') {
  const from = story.status;
  const t = now();
  const fields = { status: to };
  if (to === 'published') {
    fields.published_at = story.published_at || t;
    fields.publish_at = null;
  }
  tx(() => {
    run(`UPDATE stories SET status = ?, published_at = COALESCE(?, published_at), publish_at = CASE WHEN ? = 'published' THEN NULL ELSE publish_at END, modified_at = ? WHERE id = ?`,
      to, fields.published_at || null, to, t, story.id);
    run('INSERT INTO status_log (story_id, from_status, to_status, note, user_id) VALUES (?, ?, ?, ?, ?)', story.id, from, to, note, user ? user.id : null);
  });
  const base = process.env.BASE_URL || '';
  const site = getSettings().site_name;
  const fresh = loadStory(story.id);
  if (to === 'review') {
    // Tell the editors who can approve it: this section's editors and the editor-in-chief.
    const editors = all(`SELECT DISTINCT u.email FROM users u LEFT JOIN people p ON p.id = u.person_id
      WHERE u.active = 1 AND (p.status IS NULL OR p.status != 'alumni') AND u.id IS NOT ?
        AND (u.role = 'eic' OR (u.role = 'section_editor' AND u.id IN (SELECT user_id FROM user_sections WHERE section_id = ?)))`,
    user ? user.id : null, fresh.section_id ?? -1);
    const by = fresh.authors.map((a) => a.name).join(', ') || (user ? user.name || user.email : 'A writer');
    for (const e of editors) {
      sendEmail(e.email, `[${site}] Ready for review: ${fresh.title}`,
        `${by} submitted "${fresh.title}"${fresh.section_name ? ' for ' + fresh.section_name : ''}.\n\nReview it: ${base}/admin/stories/${fresh.id}`);
    }
  } else if (to === 'changes') {
    notifyContributors(fresh, `[${site}] Changes requested: ${fresh.title}`,
      `${user ? user.name || user.email : 'An editor'} asked for changes to "${fresh.title}".\n\n${note ? 'Note: ' + note + '\n\n' : ''}Open it: ${base}/admin/stories/${fresh.id}`);
  } else if (to === 'published' && from !== 'published') {
    notifyContributors(fresh, `[${site}] Published: ${fresh.title}`, `"${fresh.title}" is now live.\n\n${base}${fresh.url}`);
  } else if (to === 'scheduled') {
    notifyContributors(fresh, `[${site}] Scheduled: ${fresh.title}`, `"${fresh.title}" is scheduled to go live ${fmtDateTime(fresh.publish_at)}.\n\n${base}/admin/stories/${fresh.id}`);
  }
}

// Publish anything whose scheduled time has passed.
function publishDue() {
  const due = all(`SELECT * FROM stories WHERE status = 'scheduled' AND publish_at IS NOT NULL AND publish_at <= ?`, now());
  for (const s of due) {
    run('UPDATE stories SET published_at = COALESCE(published_at, publish_at) WHERE id = ?', s.id);
    setStatus(get('SELECT * FROM stories WHERE id = ?', s.id), 'published', null, 'Published on schedule');
  }
  return due.length;
}

// ---------- Homepage layout ----------
function emptyLayout() {
  return { lead: null, top: [], rows: all('SELECT id FROM sections ORDER BY nav_order, id').map((s) => ({ section_id: s.id, hidden: false })), banner: { text: '', link: '', color: '', expires_at: null } };
}
function getLayout(kind = 'published') {
  const r = get('SELECT data FROM homepage_layouts WHERE kind = ?', kind);
  let data = r ? JSON.parse(r.data) : (kind === 'draft' ? getLayout('published') : emptyLayout());
  // Make sure every section has a row (new sections show at the end).
  const known = new Set((data.rows || []).map((x) => x.section_id));
  const ids = all('SELECT id FROM sections ORDER BY nav_order, id').map((s) => s.id);
  data.rows = (data.rows || []).filter((x) => ids.includes(x.section_id));
  for (const id of ids) if (!known.has(id)) data.rows.push({ section_id: id, hidden: false });
  data.top = data.top || [];
  data.banner = data.banner || {};
  return data;
}
function saveLayout(kind, data, userId) {
  run(`INSERT INTO homepage_layouts (kind, data, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(kind) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    kind, JSON.stringify(data), userId, now());
}
function activeBanner() {
  const b = getLayout('published').banner;
  if (!b || !b.text) return null;
  if (b.expires_at && b.expires_at <= now()) return null;
  return b;
}

module.exports = {
  STATUS_LABELS, CARD_SQL, authorsOf, decorate, storyUrl, cards, countPublished, cardsByIds, mostRead, recordView,
  loadStory, snapshot, addRevision, setStatus, publishDue, getLayout, saveLayout, activeBanner, emptyLayout,
};
