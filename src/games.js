// Puzzles that editors make from the admin: news quiz, word search, mini crossword.
// Each game stores its content as JSON in games.data. These functions check editor input
// and build what the public page needs.
const { db, get, all } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', slug TEXT UNIQUE,
  intro TEXT DEFAULT '', data TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'draft',
  published_at TEXT, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  modified_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS games_status ON games(status, published_at);
`);

const TYPES = {
  quiz: { label: 'News Quiz', blurb: 'How closely did you read this week?' },
  wordsearch: { label: 'Word Search', blurb: 'Find the hidden words.' },
  crossword: { label: 'Mini Crossword', blurb: 'A small crossword, made by our staff.' },
};

// ---------- News quiz ----------
// questions: [{ q, options: [up to 4], answer: index, explain, story_id }]
function cleanQuiz(input) {
  const errors = [];
  const questions = [];
  for (const [i, raw] of (input.questions || []).entries()) {
    const q = String(raw.q || '').trim();
    const options = (raw.options || []).map((o) => String(o || '').trim());
    if (!q && !options.some(Boolean)) continue; // empty row
    const filled = options.map((o, j) => ({ o, j })).filter((x) => x.o);
    const answer = parseInt(raw.answer, 10);
    if (!q) errors.push(`Question ${i + 1} has answers but no question.`);
    if (filled.length < 2) errors.push(`Question ${i + 1} needs at least two answers.`);
    if (!filled.some((x) => x.j === answer)) errors.push(`Question ${i + 1}: mark which answer is right.`);
    questions.push({
      q: q.slice(0, 300),
      options: filled.map((x) => x.o.slice(0, 200)),
      answer: Math.max(0, filled.findIndex((x) => x.j === answer)),
      explain: String(raw.explain || '').trim().slice(0, 500),
      story_id: parseInt(raw.story_id, 10) || null,
    });
  }
  if (!questions.length) errors.push('Add at least one question.');
  return { data: { questions }, errors };
}

// ---------- Word search ----------
// A small seeded random generator, so the same puzzle comes out the same way every time it's saved.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
const normWord = (w) => String(w || '').toUpperCase().replace(/[^A-Z]/g, '');

// Words random filler letters must never spell (ROT13, so the list isn't plain text in the code).
const rot13 = (w) => w.replace(/[A-Z]/g, (ch) => String.fromCharCode(((ch.charCodeAt(0) - 52) % 26) + 65));
const BLOCKED = ['SHPX', 'FUVG', 'PHAG', 'QVPX', 'PBPX', 'CVFF', 'GJNG', 'FYHG', 'JUBER', 'OVGPU', 'AVTTRE', 'AVTTN', 'SNT', 'CBEA', 'ENCR', 'GVGF', 'NAHF', 'CRAVF', 'IHYIN', 'QVYQB', 'XXX'].map(rot13);

// True if a blocked word shows up anywhere in the grid, in any direction, using at least one
// filler square. (An editor's own words are left alone: "grapes" won't trip the filter.)
function hasBlockedWord(rows, isWord) {
  const n = rows.length;
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [-1, 1]]) {
    for (let r0 = 0; r0 < n; r0++) {
      for (let c0 = 0; c0 < n; c0++) {
        // Only start lines at the grid's edge, so each line is read once.
        if (r0 - dr >= 0 && r0 - dr < n && c0 - dc >= 0 && c0 - dc < n) continue;
        const cells = [];
        for (let r = r0, c = c0; r >= 0 && r < n && c >= 0 && c < n; r += dr, c += dc) cells.push([r, c]);
        const line = cells.map(([r, c]) => rows[r][c]).join('');
        for (const text of [line, [...line].reverse().join('')]) {
          const at = text === line ? cells : [...cells].reverse();
          for (const bad of BLOCKED) {
            for (let i = text.indexOf(bad); i >= 0; i = text.indexOf(bad, i + 1)) {
              if (at.slice(i, i + bad.length).some(([r, c]) => !isWord[r][c])) return true;
            }
          }
        }
      }
    }
  }
  return false;
}

// Directions: right, down, down-right, up-right (and their reverses when "hard" is on).
const EASY = [[0, 1], [1, 0], [1, 1], [-1, 1]];
const HARD = [...EASY, [0, -1], [-1, 0], [-1, -1], [1, -1]];

function buildWordSearch(wordsIn, size, { hard = false, seed = 1 } = {}) {
  const words = [...new Set(wordsIn.map(normWord).filter((w) => w.length >= 3))];
  const errors = [];
  if (words.length < 3) errors.push('Add at least three words (three letters or longer).');
  if (words.length > 20) errors.push('Use at most 20 words.');
  const tooLong = words.filter((w) => w.length > size);
  if (tooLong.length) errors.push(`These words are longer than the grid (${size} letters): ${tooLong.join(', ')}.`);
  if (errors.length) return { errors };
  const dirs = hard ? HARD : EASY;
  // Longest words first fit best. Try a few layouts before giving up.
  const order = [...words].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)); // fixed order: same words + seed = same grid
  for (let attempt = 0; attempt < 40; attempt++) {
    const rand = rng(seed + attempt * 7919);
    const grid = Array.from({ length: size }, () => Array(size).fill(''));
    const placements = [];
    let ok = true;
    for (const word of order) {
      let placed = false;
      for (let tries = 0; tries < 400 && !placed; tries++) {
        const [dr, dc] = dirs[Math.floor(rand() * dirs.length)];
        const r = Math.floor(rand() * size), c = Math.floor(rand() * size);
        const er = r + dr * (word.length - 1), ec = c + dc * (word.length - 1);
        if (er < 0 || er >= size || ec < 0 || ec >= size) continue;
        let fits = true;
        for (let k = 0; k < word.length; k++) {
          const cell = grid[r + dr * k][c + dc * k];
          if (cell && cell !== word[k]) { fits = false; break; }
        }
        if (!fits) continue;
        for (let k = 0; k < word.length; k++) grid[r + dr * k][c + dc * k] = word[k];
        placements.push({ word, r, c, dr, dc });
        placed = true;
      }
      if (!placed) { ok = false; break; }
    }
    if (!ok) continue;
    const ABC = 'ABCDEFGHIJKLMNOPRSTUWY'; // fewer rare letters so filler doesn't spell oddities as often
    const rows = grid.map((row) => row.map((ch) => ch || ABC[Math.floor(rand() * ABC.length)]).join(''));
    if (hasBlockedWord(rows, grid.map((row) => row.map(Boolean)))) continue; // try another layout
    return { data: { size, hard, words: [...words].sort(), rows, placements }, errors: [] };
  }
  return { errors: ['Those words don’t all fit. Use a bigger grid or fewer or shorter words.'] };
}

// ---------- Mini crossword ----------
// Editors type the grid as lines of letters, with # for black squares, e.g. "CAT#S".
function parseCrosswordGrid(text) {
  const lines = String(text || '').toUpperCase().split(/\r?\n/).map((l) => l.replace(/\s+/g, '').replace(/[.]/g, '#')).filter(Boolean);
  const errors = [];
  if (lines.length < 3 || lines.length > 9) errors.push('The grid needs 3 to 9 rows.');
  const width = lines[0] ? lines[0].length : 0;
  if (lines.some((l) => l.length !== width)) errors.push('Every row must be the same length.');
  if (width < 3 || width > 9) errors.push('The grid needs 3 to 9 columns.');
  if (lines.some((l) => /[^A-Z#]/.test(l))) errors.push('Use only letters and # (for black squares).');
  if (errors.length) return { errors };
  const cell = (r, c) => (r >= 0 && r < lines.length && c >= 0 && c < width ? lines[r][c] : '#');
  const across = [], down = [];
  let n = 0;
  const numbers = lines.map(() => Array(width).fill(0));
  for (let r = 0; r < lines.length; r++) {
    for (let c = 0; c < width; c++) {
      if (cell(r, c) === '#') continue;
      const startsAcross = cell(r, c - 1) === '#' && cell(r, c + 1) !== '#';
      const startsDown = cell(r - 1, c) === '#' && cell(r + 1, c) !== '#';
      if (!startsAcross && !startsDown) continue;
      numbers[r][c] = ++n;
      if (startsAcross) { let a = ''; for (let k = c; cell(r, k) !== '#'; k++) a += cell(r, k); across.push({ num: n, row: r, col: c, answer: a }); }
      if (startsDown) { let a = ''; for (let k = r; cell(k, c) !== '#'; k++) a += cell(k, c); down.push({ num: n, row: r, col: c, answer: a }); }
    }
  }
  // Every letter should belong to some word of 2+ letters, or players can't get it from a clue.
  for (let r = 0; r < lines.length; r++) {
    for (let c = 0; c < width; c++) {
      if (cell(r, c) === '#') continue;
      const inAcross = cell(r, c - 1) !== '#' || cell(r, c + 1) !== '#';
      const inDown = cell(r - 1, c) !== '#' || cell(r + 1, c) !== '#';
      if (!inAcross && !inDown) errors.push(`The letter at row ${r + 1}, column ${c + 1} isn’t part of any word.`);
    }
  }
  if (!across.length || !down.length) errors.push('The grid needs words both across and down.');
  return { rows: lines, numbers, across, down, errors };
}

function cleanCrossword(input) {
  const g = parseCrosswordGrid(input.grid);
  if (g.errors.length) return { data: { gridText: String(input.grid || ''), across: [], down: [] }, errors: g.errors };
  const clue = (dir, e) => String(((input.clues || {})[dir] || {})[e.num] || '').trim().slice(0, 200);
  const across = g.across.map((e) => ({ ...e, clue: clue('across', e) }));
  const down = g.down.map((e) => ({ ...e, clue: clue('down', e) }));
  const errors = [];
  const missing = [...across.filter((e) => !e.clue).map((e) => `${e.num} Across`), ...down.filter((e) => !e.clue).map((e) => `${e.num} Down`)];
  if (missing.length) errors.push(`Write clues for: ${missing.join(', ')}.`);
  return { data: { gridText: g.rows.join('\n'), rows: g.rows, numbers: g.numbers, across, down }, errors };
}

// ---------- Saving ----------
function cleanGame(type, body, existing) {
  if (type === 'quiz') return cleanQuiz(body);
  if (type === 'wordsearch') {
    const size = Math.min(15, Math.max(8, parseInt(body.size, 10) || 12));
    const words = String(body.words || '').split(/[\n,]+/);
    const seed = (existing && existing.seed) || Math.floor(Math.random() * 1e9);
    const r = buildWordSearch(words, size, { hard: !!body.hard, seed });
    return { data: r.errors.length ? { size, hard: !!body.hard, words: words.map(normWord).filter(Boolean), wordsText: String(body.words || ''), seed } : { ...r.data, seed }, errors: r.errors };
  }
  if (type === 'crossword') return cleanCrossword(body);
  return { data: {}, errors: ['Unknown game type.'] };
}

// What the public page gets. Quiz answers and crossword letters are included, because checking
// happens in the browser; that's fine for a casual puzzle.
function publicData(game) {
  const d = JSON.parse(game.data || '{}');
  if (game.type === 'quiz') {
    for (const q of d.questions || []) {
      if (q.story_id) {
        const s = get(`SELECT s.title, s.slug, sec.slug AS section_slug FROM stories s LEFT JOIN sections sec ON sec.id = s.section_id WHERE s.id = ? AND s.status = 'published'`, q.story_id);
        q.story = s ? { title: s.title, url: `/${s.section_slug || 'story'}/${s.slug}` } : null;
      }
      delete q.story_id;
    }
  }
  if (game.type === 'wordsearch') return { size: d.size, rows: d.rows, words: d.words, placements: d.placements };
  if (game.type === 'crossword') return { rows: d.rows, numbers: d.numbers, across: d.across, down: d.down };
  return d;
}

function latestGames(limit = 12, offset = 0) {
  return all("SELECT * FROM games WHERE status = 'published' ORDER BY published_at DESC LIMIT ? OFFSET ?", limit, offset);
}

module.exports = { hasBlockedWord, TYPES, cleanGame, cleanQuiz, buildWordSearch, parseCrosswordGrid, cleanCrossword, publicData, latestGames, normWord };
