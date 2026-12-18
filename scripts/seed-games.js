// Demo puzzles. Called from seed.js, and can be run on its own on a site that has no games yet.
const { get, run, now, uniqueSlug } = require('../src/db');
const G = require('../src/games');

async function seedGames() {
  if (await get('SELECT 1 AS x FROM games')) return false;
  const by = ((await get("SELECT id FROM users WHERE role = 'eic' LIMIT 1")) || {}).id || null;
  const ids = {};
  for (const t of ['New library hours', 'Cafeteria adds plant-based', 'Board delays vote', 'Girls’ soccer', 'Cross-country']) ids[t] = ((await get('SELECT id FROM stories WHERE title LIKE ?', t + '%')) || {}).id || null;
  const story = (t) => ids[t];
  const add = async (type, title, intro, input, daysAgo, status = 'published') => {
    const { data, errors } = G.cleanGame(type, input, null);
    if (errors.length) throw new Error(`${title}: ${errors.join(' ')}`);
    const at = new Date(Date.now() - daysAgo * 86400000).toISOString();
    await run('INSERT INTO games (type, title, slug, intro, data, status, published_at, created_by, created_at, modified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      type, title, status === 'published' ? await uniqueSlug('games', title) : null, intro, JSON.stringify(data), status, status === 'published' ? at : null, by, at, now());
  };

  await add('quiz', 'News Quiz: This week at school', 'Five questions on stories we ran this week. No peeking.', { questions: [
    { q: 'Until what time will the library stay open Monday through Thursday?', options: ['6 p.m.', '7:30 p.m.', '9 p.m.', 'Midnight'], answer: 2,
      explain: 'The new late hours start next week and run through finals.', story_id: story('New library hours') },
    { q: 'About how many students signed the petition for a plant-based cafeteria station?', options: ['40', 'More than 400', '1,000', 'Every senior'], answer: 1,
      explain: 'More than 400 students signed it this fall.', story_id: story('Cafeteria adds plant-based') },
    { q: 'When does the board now expect to decide on later start times?', options: ['Next week', 'In January', 'Next fall', 'It already voted'], answer: 1,
      explain: 'After a packed meeting, the vote was pushed to January.', story_id: story('Board delays vote') },
    { q: 'In which minute did the winning goal send girls’ soccer to the regional final?', options: ['12th', '45th', '78th', 'Overtime'], answer: 2,
      explain: 'A header in the 78th minute.', story_id: story('Girls’ soccer') },
    { q: 'How many school records did the cross-country team set?', options: ['One', 'Two', 'Three', 'Five'], answer: 2,
      explain: 'Three records, and second place at the state meet.', story_id: story('Cross-country') },
  ] }, 1);

  await add('wordsearch', 'Word Search: In the newsroom', 'Twelve words every reporter knows.', {
    words: 'Headline\nByline\nDeadline\nEditor\nReporter\nSource\nScoop\nQuote\nCaption\nColumn\nDraft\nPress', size: 12 }, 3);

  await add('crossword', 'Mini Crossword: First bell', 'A five-by-five warm-up.', {
    grid: 'ADORE\nR#T#S\nGATES\nU#E#A\nEARLY',
    clues: {
      across: { 1: 'Love, and then some', 4: 'Ways in at the front of the school', 5: 'Like a 7:30 a.m. first bell' },
      down: { 1: 'What the debate team does for a living', 2: 'Playful river swimmer', 3: 'Five paragraphs, if you ask our opinion page' },
    } }, 5);
  return true;
}

module.exports = { seedGames };
if (require.main === module) seedGames().then((added) => console.log(added ? 'Added demo games.' : 'There are already games; nothing added.'));
