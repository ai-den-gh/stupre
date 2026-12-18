// Admin: create, edit and publish puzzles. Section editors and up can manage games.
const express = require('express');
const { get, all, run, now, uniqueSlug } = require('../db');
const G = require('../games');
const { requireRole } = require('../auth');

const router = express.Router();
const editor = requireRole('section_editor');

router.get('/games', editor, async (req, res) => {
  const games = await all(`SELECT g.*, u.name AS author FROM games g LEFT JOIN users u ON u.id = g.created_by
    ORDER BY CASE g.status WHEN 'draft' THEN 0 ELSE 1 END, COALESCE(g.published_at, g.created_at) DESC`);
  res.render('admin/games', { title: 'Games', games, TYPES: G.TYPES });
});

router.post('/games/new', editor, async (req, res) => {
  const type = G.TYPES[req.body.type] ? req.body.type : 'quiz';
  const title = `${G.TYPES[type].label}: ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
  const r = await run('INSERT INTO games (type, title, data, created_by) VALUES (?, ?, ?, ?)', type, title, '{}', req.user.id);
  res.redirect(`/admin/games/${r.lastInsertRowid}`);
});

async function loadGame(req, res) {
  const game = await get('SELECT * FROM games WHERE id = ?', req.params.id);
  if (!game) { res.status(404).render('admin/forbidden', { title: 'Not found', message: 'That game doesn’t exist.' }); return null; }
  game.parsed = JSON.parse(game.data || '{}');
  return game;
}

async function render(res, game, { errors = [], saved = false } = {}) {
  let stories = await all("SELECT id, title FROM stories WHERE status = 'published' ORDER BY published_at DESC LIMIT 60");
  // Keep stories an older quiz already links to, even if they've dropped off the recent list.
  const linked = (game.parsed.questions || []).map((q) => q.story_id).filter((id) => id && !stories.some((x) => x.id === id));
  if (linked.length) stories = stories.concat(await all(`SELECT id, title FROM stories WHERE id IN (${linked.map(() => '?').join(',')})`, ...linked));
  res.render('admin/game-edit', { title: game.title || 'Game', game, d: game.parsed, xw: game.type === 'crossword' ? G.parseCrosswordGrid(game.parsed.gridText || '') : null, errors, saved, stories, TYPES: G.TYPES });
}

router.get('/games/:id', editor, async (req, res) => {
  const game = await loadGame(req, res);
  if (game) await render(res, game, { saved: req.query.saved === '1' });
});

// Form fields come in flat (q_0, opt_0_1 ...), so they work without JavaScript.
function quizInput(b) {
  const questions = [];
  for (let i = 0; i < 10; i++) {
    questions.push({ q: b[`q_${i}`], options: [0, 1, 2, 3].map((j) => b[`opt_${i}_${j}`]), answer: b[`ans_${i}`], explain: b[`exp_${i}`], story_id: b[`story_${i}`] });
  }
  return { questions };
}
function crosswordInput(b) {
  const clues = { across: {}, down: {} };
  for (const [k, v] of Object.entries(b)) {
    const m = /^clue_(across|down)_(\d+)$/.exec(k);
    if (m) clues[m[1]][m[2]] = v;
  }
  return { grid: b.grid, clues };
}

router.post('/games/:id', editor, async (req, res) => {
  const game = await loadGame(req, res);
  if (!game) return;
  const b = req.body;
  if (b.action === 'delete') {
    await run('DELETE FROM games WHERE id = ?', game.id);
    return res.redirect('/admin/games');
  }
  const title = String(b.title || '').trim().slice(0, 200) || G.TYPES[game.type].label;
  const intro = String(b.intro || '').trim().slice(0, 500);
  const input = game.type === 'quiz' ? quizInput(b) : game.type === 'crossword' ? crosswordInput(b) : b;
  // A word search keeps its layout unless the words or settings change, or the editor asks to reshuffle.
  const keep = game.type === 'wordsearch' && b.action !== 'reshuffle' ? game.parsed : null;
  const { data, errors } = G.cleanGame(game.type, input, keep);
  if (game.type === 'crossword' && errors.length) data.clues = input.clues;

  let status = game.status;
  if (b.action === 'unpublish') status = 'draft';
  // Drafts may be saved half-finished; publishing requires a complete, valid puzzle.
  const wantsPublish = b.action === 'publish' || (status === 'published' && b.action !== 'unpublish');
  if (wantsPublish && errors.length) {
    game.title = title; game.intro = intro; game.parsed = data;
    return await render(res, game, { errors: status === 'published' ? ['Not saved: the live puzzle would break.', ...errors] : errors });
  }
  if (b.action === 'publish') status = 'published';
  const slug = game.slug || (status === 'published' ? await uniqueSlug('games', title) : null);
  const publishedAt = status === 'published' ? game.published_at || now() : game.published_at;
  await run('UPDATE games SET title = ?, intro = ?, data = ?, status = ?, slug = ?, published_at = ?, modified_at = ? WHERE id = ?',
    title, intro, JSON.stringify(data), status, slug, publishedAt, now(), game.id);
  if (errors.length) {
    game.title = title; game.intro = intro; game.parsed = data; game.status = status;
    return await render(res, game, { errors: ['Saved as a draft. Fix these before publishing:', ...errors] });
  }
  res.redirect(`/admin/games/${game.id}?saved=1`);
});

module.exports = router;
