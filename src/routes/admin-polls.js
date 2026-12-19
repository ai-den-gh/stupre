// Admin: reader polls. Section editors and up can make them. A poll is a draft until opened; the
// newest open poll shows on the homepage, and a poll linked to a story shows under that story.
const express = require('express');
const { get, all, run, now } = require('../db');
const E = require('../engage');
const { requireRole } = require('../auth');
const { toLocalInput, fromLocalInput } = require('../util');

const router = express.Router();
const editor = requireRole('section_editor');

router.get('/polls', editor, async (req, res) => {
  const polls = await all(`SELECT p.*, (SELECT COUNT(*) FROM poll_votes v WHERE v.poll_id = p.id) AS votes, s.title AS story_title
    FROM polls p LEFT JOIN stories s ON s.id = p.story_id ORDER BY CASE p.status WHEN 'draft' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, p.id DESC`);
  res.render('admin/polls', { title: 'Polls', polls: polls.map((p) => ({ ...p, isOpen: E.isOpen(p) })) });
});

router.post('/polls/new', editor, async (req, res) => {
  const r = await run('INSERT INTO polls (question, options, created_by) VALUES (?, ?, ?)', '', '[]', req.user.id);
  res.redirect(`/admin/polls/${r.lastInsertRowid}`);
});

async function render(res, poll, { errors = [], saved = false } = {}) {
  const stories = await all("SELECT id, title FROM stories WHERE status = 'published' ORDER BY published_at DESC LIMIT 60");
  if (poll.story_id && !stories.some((s) => s.id === poll.story_id)) {
    const s = await get('SELECT id, title FROM stories WHERE id = ?', poll.story_id);
    if (s) stories.push(s);
  }
  const view = await E.pollView(poll, null);
  res.render('admin/poll-edit', { title: poll.question || 'New poll', poll: view, closesLocal: toLocalInput(poll.closes_at), stories, errors, saved });
}

async function loadPoll(req, res) {
  const poll = await get('SELECT * FROM polls WHERE id = ?', req.params.id);
  if (!poll) res.status(404).render('admin/forbidden', { title: 'Not found', message: 'That poll doesn’t exist.' });
  return poll;
}

router.get('/polls/:id', editor, async (req, res) => {
  const poll = await loadPoll(req, res);
  if (poll) await render(res, poll, { saved: req.query.saved === '1' });
});

router.post('/polls/:id', editor, async (req, res) => {
  const poll = await loadPoll(req, res);
  if (!poll) return;
  const b = req.body;
  if (b.action === 'delete') {
    await run('DELETE FROM poll_votes WHERE poll_id = ?', poll.id);
    await run('DELETE FROM polls WHERE id = ?', poll.id);
    return res.redirect('/admin/polls');
  }
  const votes = (await get('SELECT COUNT(*) AS n FROM poll_votes WHERE poll_id = ?', poll.id)).n;
  const question = String(b.question || '').trim().slice(0, 200);
  // Once people have voted, the answers can't change: their votes point at them by position.
  const options = votes ? E.parsePoll(poll).options
    : String(b.options || '').split('\n').map((o) => o.trim().slice(0, 80)).filter(Boolean);
  const errors = [];
  if (!question) errors.push('Write the question.');
  if (options.length < 2) errors.push('Give at least 2 answers, one per line.');
  if (options.length > 6) errors.push('Use at most 6 answers.');
  const storyId = parseInt(b.story_id, 10) || null;
  const closesAt = fromLocalInput(b.closes_at);

  let status = poll.status;
  if (b.action === 'open') status = 'open';
  if (b.action === 'close') status = 'closed';
  if (b.action === 'reopen') status = 'open';
  if (status === 'open' && errors.length) {
    return render(res, { ...poll, question, options: JSON.stringify(options), story_id: storyId, closes_at: closesAt },
      { errors: [poll.status === 'open' ? 'Not saved: the live poll needs a question and 2–6 answers.' : 'Fix these before opening the poll:', ...errors] });
  }
  const publishedAt = status === 'open' ? poll.published_at || now() : poll.published_at;
  // Reopening a poll whose closing time has passed clears that time, or it would close again at once.
  const closes = b.action === 'reopen' && closesAt && closesAt <= now() ? null : closesAt;
  await run('UPDATE polls SET question = ?, options = ?, story_id = ?, closes_at = ?, status = ?, published_at = ? WHERE id = ?',
    question, JSON.stringify(options), storyId, closes, status, publishedAt, poll.id);
  if (errors.length) return render(res, await get('SELECT * FROM polls WHERE id = ?', poll.id), { errors: ['Saved as a draft. Before opening it:', ...errors] });
  res.redirect(`/admin/polls/${poll.id}?saved=1`);
});

module.exports = router;
