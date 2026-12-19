const express = require('express');
const { get, all, run, tx, now, uniqueSlug } = require('../db');
const S = require('../stories');
const P = require('../permissions');
const U = require('../util');
const { requireUser, requireRole } = require('../auth');

const router = express.Router();
router.use(requireUser);

const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

async function storyOr404(req) {
  const s = await S.loadStory(parseInt(req.params.id, 10));
  if (!s) throw httpError(404, 'Story not found.');
  if (!P.canViewStory(req.user, s)) throw httpError(403, 'You can only open your own stories.');
  return s;
}

// ---------- Stories list ----------
router.get('/stories', async (req, res) => {
  const f = { status: req.query.status || '', section: req.query.section || '', author: req.query.author || '', q: (req.query.q || '').trim() };
  const where = ['1=1'], params = [];
  if (!P.atLeast(req.user, 'section_editor')) {
    where.push('(s.created_by = ? OR s.id IN (SELECT story_id FROM story_authors WHERE person_id = ?))');
    params.push(req.user.id, req.user.person_id || -1);
  }
  if (f.status) { where.push('s.status = ?'); params.push(f.status); }
  if (f.section) { where.push('s.section_id = ?'); params.push(f.section); }
  if (f.author) { where.push('s.id IN (SELECT story_id FROM story_authors WHERE person_id = ?)'); params.push(f.author); }
  if (f.q) { where.push('(s.title LIKE ? OR s.dek LIKE ?)'); params.push(`%${f.q}%`, `%${f.q}%`); }
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const total = (await get(`SELECT COUNT(*) AS n FROM stories s WHERE ${where.join(' AND ')}`, ...params)).n;
  const rows = await S.decorate(await all(`${S.CARD_SQL.replace('SELECT s.id,', 'SELECT s.publish_at, s.modified_at, s.id,')} WHERE ${where.join(' AND ')} ORDER BY s.modified_at DESC LIMIT 30 OFFSET ?`, ...params, (page - 1) * 30));
  const [sections, people] = await Promise.all([all('SELECT * FROM sections ORDER BY nav_order'), all('SELECT id, name FROM people ORDER BY name')]);
  res.render('admin/stories', {
    title: 'Stories', rows, f, pager: { page, pages: Math.max(1, Math.ceil(total / 30)) }, total, sections, people,
  });
});

router.post('/stories/new', async (req, res) => {
  const mySection = P.userSectionIds(req.user)[0] || null;
  const r = await run("INSERT INTO stories (title, slug, body, status, created_by, section_id) VALUES ('', ?, ?, 'draft', ?, ?)",
    'draft-' + Date.now().toString(36), JSON.stringify([{ id: 'b1', type: 'paragraph', html: '' }]), req.user.id, mySection);
  if (req.user.person_id) await run('INSERT INTO story_authors (story_id, person_id, position) VALUES (?, ?, 0)', r.lastInsertRowid, req.user.person_id);
  await run("INSERT INTO status_log (story_id, from_status, to_status, user_id) VALUES (?, NULL, 'draft', ?)", r.lastInsertRowid, req.user.id);
  res.redirect(`/admin/stories/${r.lastInsertRowid}`);
});

// ---------- Editor ----------
router.get('/stories/:id', async (req, res) => {
  const story = await storyOr404(req);
  const [autosave, sections, people, log, comments, mediaIndex] = await Promise.all([
    get("SELECT * FROM revisions WHERE story_id = ? AND kind = 'autosave' AND created_at > ? ORDER BY id DESC LIMIT 1", story.id, story.modified_at),
    all('SELECT * FROM sections ORDER BY nav_order'),
    all("SELECT id, name, status FROM people ORDER BY status, name"),
    all(`SELECT l.*, COALESCE(p.name, u.name, u.email) AS who FROM status_log l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN people p ON p.id = u.person_id WHERE story_id = ? ORDER BY l.id DESC LIMIT 30`, story.id),
    commentsFor(story.id),
    mediaIndexFor(story),
  ]);
  res.render('admin/editor', {
    title: story.title || 'Untitled story', story,
    canEdit: P.canEditStory(req.user, story), canPublish: P.canPublish(req.user, story), canDelete: P.canDelete(req.user, story),
    canCorrect: P.atLeast(req.user, 'eic') && !!story.published_at,
    sections, people, log, comments,
    autosave: autosave && (story.status === 'published' || story.status === 'scheduled') ? autosave : null,
    publishAtLocal: U.toLocalInput(story.publish_at),
    blocksJson: JSON.stringify(U.parseBlocks(story.body)),
    mediaIndex: JSON.stringify(mediaIndex),
    saved: req.query.saved, error: req.query.error,
  });
});

function commentsFor(storyId) {
  return all(`SELECT c.*, COALESCE(p.name, u.name, u.email) AS who FROM story_comments c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN people p ON p.id = u.person_id WHERE story_id = ? ORDER BY c.resolved, c.id`, storyId);
}

// Media the editor needs to draw image and gallery blocks.
async function mediaIndexFor(story) {
  const ids = [story.featured_image_id];
  for (const b of U.parseBlocks(story.body)) { if (b.media_id) ids.push(b.media_id); (b.media_ids || []).forEach((i) => ids.push(i)); }
  const media = await U.getMediaMap(ids);
  return Object.fromEntries(Object.values(media).map((m) => [m.id, mediaJson(m)]));
}
function mediaJson(m) {
  return { id: m.id, type: m.type, url: U.mediaUrl(m), thumb: U.mediaUrl(m, true), alt: m.alt, caption: m.caption, credit: U.creditOf(m), name: m.original_name };
}

// Write the form fields to the story. Returns an error message or null.
async function applyFields(story, b, user, { touchUpdated = false } = {}) {
  const blocks = U.cleanBlocks(b.body);
  const title = String(b.title ?? story.title).trim().slice(0, 300);
  let slug = String(b.slug || '').trim();
  if (!story.published_at || slug) slug = await uniqueSlug('stories', slug || title || 'untitled', story.id);
  else slug = story.slug;
  const sectionId = parseInt(b.section_id, 10) || null;
  const authors = [].concat(b['authors[]'] || b.authors || []).map((x) => parseInt(x, 10)).filter(Boolean);
  const tags = String(b.tags || '').split(',').map((t) => t.trim().toLowerCase().replace(/^#/, '')).filter(Boolean).slice(0, 20);
  const opinionSection = sectionId && await get("SELECT 1 AS x FROM sections WHERE id = ? AND slug = 'opinion'", sectionId);
  const t = now();
  await tx(async () => {
    await run(`UPDATE stories SET title = ?, slug = ?, dek = ?, body = ?, body_text = ?, section_id = ?, featured_image_id = ?, format = ?,
      is_opinion = ?, opinion_role = ?, seo_title = ?, seo_description = ?, publish_at = CASE WHEN ? THEN ? ELSE publish_at END, modified_at = ?,
      content_at = ?, content_by = ?, updated_at = CASE WHEN ? THEN ? ELSE updated_at END WHERE id = ?`,
    title, slug, String(b.dek || '').trim().slice(0, 500), JSON.stringify(blocks), U.blocksToText(blocks), sectionId,
    parseInt(b.featured_image_id, 10) || null, ['standard', 'gallery', 'video'].includes(b.format) ? b.format : 'standard',
    b.is_opinion || opinionSection ? 1 : 0, String(b.opinion_role || '').slice(0, 80),
    String(b.seo_title || '').slice(0, 200), String(b.seo_description || '').slice(0, 300),
    // Only editors see the publish time field; an empty field clears it.
    b.publish_at !== undefined ? 1 : 0, U.fromLocalInput(b.publish_at), t, t, user.id, touchUpdated ? 1 : 0, t, story.id);
    await run('DELETE FROM story_authors WHERE story_id = ?', story.id);
    for (const [i, pid] of [...new Set(authors)].entries()) await run('INSERT INTO story_authors (story_id, person_id, position) VALUES (?, ?, ?)', story.id, pid, i);
    await run('DELETE FROM story_tags WHERE story_id = ?', story.id);
    for (const tag of new Set(tags)) await run('INSERT INTO story_tags (story_id, tag) VALUES (?, ?)', story.id, tag);
  });
  return t;
}

// The form fields as a revision snapshot, without saving them to the story.
function formSnapshot(b) {
  return JSON.stringify({
    title: b.title, dek: b.dek, body: JSON.stringify(U.cleanBlocks(b.body)), section_id: parseInt(b.section_id, 10) || null,
    featured_image_id: parseInt(b.featured_image_id, 10) || null, format: b.format, is_opinion: b.is_opinion ? 1 : 0, opinion_role: b.opinion_role,
    seo_title: b.seo_title, seo_description: b.seo_description, authors: [].concat(b['authors[]'] || b.authors || []).map(Number),
    tags: String(b.tags || '').split(',').map((x) => x.trim()).filter(Boolean),
  });
}

// Did someone else change the text after this editor page was opened? Returns their name, or null.
async function conflictWith(story, b, user) {
  if (!b.base_content || !story.content_at || story.content_at === b.base_content || story.content_by === user.id) return null;
  const who = await get('SELECT COALESCE(p.name, u.name, u.email) AS name FROM users u LEFT JOIN people p ON p.id = u.person_id WHERE u.id = ?', story.content_by);
  return who ? who.name : 'Someone';
}
// Keep the losing version so nothing typed is lost (one per person per story).
async function keepConflictCopy(story, b, user) {
  await run("DELETE FROM revisions WHERE story_id = ? AND kind = 'conflict' AND user_id = ?", story.id, user.id);
  await S.addRevision(story.id, user.id, 'conflict', formSnapshot(b));
}

async function readyToPublish(story) {
  const s = await S.loadStory(story.id);
  if (!s.title) return 'Add a headline before publishing.';
  if (!s.section_id) return 'Choose a section before publishing.';
  if (!s.authors.length) return 'Add at least one author before publishing.';
  return null;
}

router.post('/stories/:id', async (req, res) => {
  const story = await storyOr404(req);
  const b = req.body;
  const action = b.action || 'save';
  const back = (q) => res.redirect(`/admin/stories/${story.id}?${q}`);
  const canEdit = P.canEditStory(req.user, story);
  const canPub = P.canPublish(req.user, story);
  const isLive = story.status === 'published';

  if (action === 'correction') {
    if (!P.atLeast(req.user, 'eic') || !story.published_at) throw httpError(403, 'Only the editor-in-chief can add corrections.');
    const text = String(b.correction || '').trim();
    if (!text) return back('error=' + encodeURIComponent('Write the correction text first.'));
    await run('INSERT INTO corrections (story_id, text, created_by) VALUES (?, ?, ?)', story.id, text, req.user.id);
    await run('UPDATE stories SET updated_at = ?, modified_at = ? WHERE id = ?', now(), now(), story.id);
    await run("INSERT INTO status_log (story_id, from_status, to_status, note, user_id) VALUES (?, ?, ?, 'Correction added', ?)", story.id, story.status, story.status, req.user.id);
    return back('saved=correction');
  }

  // Stop if someone else changed the text since this page was opened.
  if (['save', 'submit', 'schedule', 'publish', 'request_changes'].includes(action) && canEdit && b.title !== undefined) {
    const other = await conflictWith(await get('SELECT * FROM stories WHERE id = ?', story.id), b, req.user);
    if (other) {
      await keepConflictCopy(story, b, req.user);
      return back('error=' + encodeURIComponent(`${other} changed this story after you opened it, so your changes weren’t saved. Your version is in Revision history (marked “Your unsaved version”). Compare the two and restore or copy what you need.`));
    }
  }

  // Everything else saves the fields first (when allowed).
  if (['save', 'submit', 'schedule', 'publish', 'request_changes'].includes(action) && canEdit && b.title !== undefined) {
    await applyFields(story, b, req.user, { touchUpdated: isLive && action === 'save' });
    await S.addRevision(story.id, req.user.id, 'save');
  } else if (action === 'save' && !canEdit) {
    throw httpError(403, 'You can’t edit this story right now.');
  }
  const fresh = await S.loadStory(story.id);
  // Check again against the saved fields: moving a story into another section must not let a section editor publish there.
  if (['schedule', 'publish', 'request_changes', 'unpublish', 'reopen'].includes(action) && !P.canPublish(req.user, fresh)) {
    if (canPub) return back('error=' + encodeURIComponent('Saved, but you can’t publish in that section. Ask its editor or the editor-in-chief.'));
    throw httpError(403, 'Only editors can do that.');
  }

  switch (action) {
    case 'save': return back('saved=1');
    case 'submit':
      if (!P.isOwnStory(req.user, fresh) && !canPub) throw httpError(403, 'Not allowed.');
      if (!['draft', 'changes'].includes(fresh.status)) return back('error=' + encodeURIComponent('Only drafts can be submitted.'));
      if (!fresh.title) return back('error=' + encodeURIComponent('Add a headline before submitting.'));
      await S.setStatus(fresh, 'review', req.user);
      return back('saved=submitted');
    case 'request_changes':
      if (!canPub) throw httpError(403, 'Only editors can request changes.');
      await S.setStatus(fresh, 'changes', req.user, String(b.note || '').trim());
      return back('saved=changes');
    case 'schedule': {
      if (!canPub) throw httpError(403, 'Only editors can schedule stories.');
      const err = await readyToPublish(fresh);
      if (err) return back('error=' + encodeURIComponent(err));
      if (!fresh.publish_at || fresh.publish_at <= now()) return back('error=' + encodeURIComponent('Pick a publish date and time in the future.'));
      await S.setStatus(fresh, 'scheduled', req.user, 'For ' + U.fmtDateTime(fresh.publish_at));
      return back('saved=scheduled');
    }
    case 'publish': {
      if (!canPub) throw httpError(403, 'Only editors can publish.');
      const err = await readyToPublish(fresh);
      if (err) return back('error=' + encodeURIComponent(err));
      await S.setStatus(fresh, 'published', req.user);
      return back('saved=published');
    }
    case 'unpublish':
      if (!canPub) throw httpError(403, 'Only editors can unpublish.');
      if (fresh.status === 'scheduled') { await run('UPDATE stories SET publish_at = NULL WHERE id = ?', fresh.id); await S.setStatus(fresh, 'review', req.user, 'Unscheduled'); }
      else await S.setStatus(fresh, 'unpublished', req.user);
      return back('saved=unpublished');
    case 'reopen':
      if (!canPub) throw httpError(403, 'Not allowed.');
      await S.setStatus(fresh, 'draft', req.user, 'Moved back to draft');
      return back('saved=1');
    default: return back('');
  }
});

// Autosave every 10 seconds from the editor. Live stories keep the autosave aside until someone clicks Update.
router.post('/stories/:id/autosave', async (req, res) => {
  const story = await storyOr404(req);
  if (!P.canEditStory(req.user, story)) return res.status(403).json({ error: 'You can’t edit this story.' });
  const other = await conflictWith(await get('SELECT * FROM stories WHERE id = ?', story.id), req.body, req.user);
  if (other) {
    await keepConflictCopy(story, req.body, req.user);
    return res.status(409).json({ conflict: other });
  }
  if (['published', 'scheduled'].includes(story.status)) {
    const data = formSnapshot(req.body);
    await run("DELETE FROM revisions WHERE story_id = ? AND kind = 'autosave'", story.id);
    await S.addRevision(story.id, req.user.id, 'autosave', data);
    return res.json({ ok: true, held: true, at: now() });
  }
  const at = await applyFields(story, req.body, req.user);
  const last = await get('SELECT created_at FROM revisions WHERE story_id = ? ORDER BY id DESC LIMIT 1', story.id);
  if (!last || Date.now() - new Date(last.created_at).getTime() > 5 * 60000) await S.addRevision(story.id, req.user.id, 'auto');
  res.json({ ok: true, at, content_at: at, slug: (await get('SELECT slug FROM stories WHERE id = ?', story.id)).slug });
});

router.get('/stories/:id/preview', async (req, res) => {
  const story = await storyOr404(req);
  await require('./public').renderArticle(res, story, true);
});

// ---------- Revisions ----------
router.get('/stories/:id/revisions', async (req, res) => {
  const story = await storyOr404(req);
  const revs = await all(`SELECT r.id, r.kind, r.created_at, r.data, COALESCE(p.name, u.name, u.email) AS who FROM revisions r LEFT JOIN users u ON u.id = r.user_id LEFT JOIN people p ON p.id = u.person_id WHERE story_id = ? ORDER BY r.id DESC`, story.id);
  for (const r of revs) { const d = JSON.parse(r.data); r.title = d.title; r.words = U.blocksToText(d.body).split(/\s+/).filter(Boolean).length; r.preview = U.blocksToText(d.body).slice(0, 220); delete r.data; }
  res.render('admin/revisions', { title: 'Revision history', story, revs, canEdit: P.canEditStory(req.user, story) });
});

router.post('/stories/:id/revisions/:rid/restore', async (req, res) => {
  const story = await storyOr404(req);
  if (!P.canEditStory(req.user, story)) throw httpError(403, 'You can’t edit this story.');
  const rev = await get('SELECT * FROM revisions WHERE id = ? AND story_id = ?', req.params.rid, story.id);
  if (!rev) throw httpError(404, 'Revision not found.');
  await S.addRevision(story.id, req.user.id, 'before-restore');
  const d = JSON.parse(rev.data);
  await applyFields(story, { ...d, body: d.body, authors: d.authors, tags: (d.tags || []).join(', '), is_opinion: d.is_opinion ? '1' : '', slug: story.slug }, req.user, { touchUpdated: story.status === 'published' });
  if (rev.kind === 'autosave') await run("DELETE FROM revisions WHERE id = ?", rev.id);
  res.redirect(`/admin/stories/${story.id}?saved=restored`);
});

// ---------- Inline comments (never shown publicly) ----------
router.post('/stories/:id/comments', async (req, res) => {
  const story = await storyOr404(req);
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Empty comment' });
  await run('INSERT INTO story_comments (story_id, block_id, quote, text, user_id) VALUES (?, ?, ?, ?, ?)', story.id, String(req.body.block_id || '').slice(0, 20), String(req.body.quote || '').slice(0, 300), text.slice(0, 4000), req.user.id);
  res.json({ comments: await commentsFor(story.id) });
});
router.post('/stories/:id/comments/:cid/resolve', async (req, res) => {
  const story = await storyOr404(req);
  await run('UPDATE story_comments SET resolved = 1 - resolved WHERE id = ? AND story_id = ?', req.params.cid, story.id);
  res.json({ comments: await commentsFor(story.id) });
});

router.post('/stories/:id/delete', async (req, res) => {
  const story = await storyOr404(req);
  if (!P.canDelete(req.user, story)) throw httpError(403, 'Only an admin can delete a story permanently. Editors can unpublish it instead.');
  // Delete the story's own rows explicitly rather than relying on the database's cascades,
  // which a hosted database may not enforce on every connection.
  await tx(async () => {
    await run('UPDATE sections SET pinned_story_id = NULL WHERE pinned_story_id = ?', story.id);
    await run('UPDATE polls SET story_id = NULL WHERE story_id = ?', story.id);
    for (const t of ['story_authors', 'story_tags', 'corrections', 'revisions', 'story_comments', 'status_log', 'views', 'reactions']) {
      await run(`DELETE FROM ${t} WHERE story_id = ?`, story.id);
    }
    await run('DELETE FROM stories WHERE id = ?', story.id);
  });
  res.redirect('/admin/stories');
});

// ---------- Homepage editor ----------
router.get('/homepage', requireRole('eic'), async (req, res) => {
  const draft = await S.getLayout('draft');
  const pub = await S.getLayout('published');
  const ids = [draft.lead, ...draft.top].filter(Boolean);
  const storyMap = {};
  for (const s of await S.cardsByIds(ids)) storyMap[s.id] = storyBrief(s);
  const meta = await get("SELECT updated_at, updated_by FROM homepage_layouts WHERE kind = 'published'");
  res.render('admin/homepage', {
    title: 'Homepage editor', layout: draft, storyMap, sections: await all('SELECT id, name FROM sections ORDER BY nav_order'),
    hasDraft: JSON.stringify(draft) !== JSON.stringify(pub), publishedAt: meta && meta.updated_at,
    bannerExpiresLocal: U.toLocalInput(draft.banner.expires_at),
  });
});

function storyBrief(s) {
  return { id: s.id, title: s.title, section: s.section_name, date: U.fmtDate(s.published_at, { month: 'short' }), thumb: s.image ? U.mediaUrl(s.image, true) : null };
}

router.get('/api/stories', async (req, res) => {
  if (!P.atLeast(req.user, 'section_editor')) return res.status(403).json([]);
  const q = String(req.query.q || '').trim();
  const rows = await (q ? S.cards('(s.title LIKE ? OR s.dek LIKE ?)', [`%${q}%`, `%${q}%`], { limit: 20 }) : S.cards('1=1', [], { limit: 20 }));
  res.json(rows.map(storyBrief));
});

router.post('/homepage', requireRole('eic'), async (req, res) => {
  const { action } = req.body;
  if (action === 'discard') { await run("DELETE FROM homepage_layouts WHERE kind = 'draft'"); return res.json({ ok: true }); }
  const l = req.body.layout || {};
  const clean = {
    lead: parseInt(l.lead, 10) || null,
    top: (Array.isArray(l.top) ? l.top : []).map((x) => parseInt(x, 10) || null).slice(0, 4),
    rows: (Array.isArray(l.rows) ? l.rows : []).map((r) => ({ section_id: parseInt(r.section_id, 10), hidden: !!r.hidden })).filter((r) => r.section_id),
    banner: {
      text: String((l.banner || {}).text || '').slice(0, 300), link: String((l.banner || {}).link || '').slice(0, 500),
      color: /^#[0-9a-f]{6}$/i.test((l.banner || {}).color || '') ? l.banner.color : '',
      expires_at: U.fromLocalInput((l.banner || {}).expires_local),
    },
  };
  clean.top = clean.top.filter(Boolean);
  await S.saveLayout('draft', clean, req.user.id);
  if (action === 'publish') await S.saveLayout('published', clean, req.user.id);
  res.json({ ok: true, published: action === 'publish' });
});

module.exports = router;
module.exports.mediaJson = mediaJson;
