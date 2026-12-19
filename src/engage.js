// Reader extras: story reactions and polls. Readers don't sign in, so each browser gets a random
// reader ID in a cookie; only a hash of it is stored. One reaction per story (change or take it
// back by clicking) and one vote per poll. A per-address limit stops cookie-clearing floods.
const crypto = require('node:crypto');
const { get, all, run, now } = require('./db');

const REACTIONS = [
  ['clap', '👏', 'Applause'],
  ['fire', '🔥', 'Fire'],
  ['laugh', '😂', 'Funny'],
  ['wow', '😮', 'Surprising'],
  ['sad', '😢', 'Sad'],
];
const REACTION_KEYS = new Set(REACTIONS.map((r) => r[0]));

const COOKIE = 'reader';
function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// The reader's ID, hashed. With create: true, a new reader gets a cookie (when they vote or react).
function voterId(req, res, { create = false } = {}) {
  let id = readCookie(req, COOKIE);
  if (!/^[a-f0-9]{48}$/.test(id || '')) {
    if (!create) return null;
    id = crypto.randomBytes(24).toString('hex');
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 365 * 86400000 });
  }
  return crypto.createHash('sha256').update(id).digest('hex').slice(0, 40);
}

// ---------- Reactions ----------
async function reactionSummary(storyId, voter) {
  const [rows, mine] = await Promise.all([
    all('SELECT emoji, COUNT(*) AS n FROM reactions WHERE story_id = ? GROUP BY emoji', storyId),
    voter ? get('SELECT emoji FROM reactions WHERE story_id = ? AND voter = ?', storyId, voter) : null,
  ]);
  const counts = Object.fromEntries(REACTIONS.map(([k]) => [k, 0]));
  for (const r of rows) if (r.emoji in counts) counts[r.emoji] = r.n;
  return { storyId, counts, mine: mine ? mine.emoji : null, list: REACTIONS };
}

// Clicking your current reaction takes it back; clicking another switches to it.
async function react(storyId, voter, emoji) {
  if (!REACTION_KEYS.has(emoji)) return;
  const cur = await get('SELECT emoji FROM reactions WHERE story_id = ? AND voter = ?', storyId, voter);
  if (cur && cur.emoji === emoji) await run('DELETE FROM reactions WHERE story_id = ? AND voter = ?', storyId, voter);
  else await run('INSERT INTO reactions (story_id, voter, emoji) VALUES (?, ?, ?) ON CONFLICT(story_id, voter) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at', storyId, voter, emoji);
}

// ---------- Polls ----------
const isOpen = (p) => p.status === 'open' && (!p.closes_at || p.closes_at > now());

function parsePoll(p) {
  if (!p) return null;
  let options = [];
  try { options = JSON.parse(p.options || '[]'); } catch { /* bad data: no options */ }
  return { ...p, options };
}

// A poll with its results and whether this reader has voted.
async function pollView(p, voter) {
  const poll = parsePoll(p);
  const [rows, mine] = await Promise.all([
    all('SELECT choice, COUNT(*) AS n FROM poll_votes WHERE poll_id = ? GROUP BY choice', poll.id),
    voter ? get('SELECT choice FROM poll_votes WHERE poll_id = ? AND voter = ?', poll.id, voter) : null,
  ]);
  const counts = poll.options.map((_, i) => (rows.find((r) => r.choice === i) || {}).n || 0);
  const total = counts.reduce((a, b) => a + b, 0);
  return {
    ...poll, counts, total, open: isOpen(poll), mine: mine ? mine.choice : null,
    pct: counts.map((n) => (total ? Math.round((n / total) * 100) : 0)),
  };
}

// One vote per reader; a second vote is ignored.
async function vote(pollId, voter, choice) {
  await run('INSERT INTO poll_votes (poll_id, voter, choice) VALUES (?, ?, ?) ON CONFLICT(poll_id, voter) DO NOTHING', pollId, voter, choice);
}

const latestOpenPoll = () => get("SELECT * FROM polls WHERE status = 'open' AND (closes_at IS NULL OR closes_at > ?) ORDER BY published_at DESC, id DESC LIMIT 1", now());
const pollForStory = (storyId) => get("SELECT * FROM polls WHERE story_id = ? AND status IN ('open', 'closed') ORDER BY id DESC LIMIT 1", storyId);

module.exports = { REACTIONS, voterId, reactionSummary, react, parsePoll, pollView, vote, latestOpenPoll, pollForStory, isOpen };
