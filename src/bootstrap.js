// First-run setup: default sections, fixed pages, and (in development) a demo account for each role.
const { get, run, getSettings, DEFAULT_SETTINGS } = require('./db');

// Safe to run on every start, and on several server instances at once: it only adds what's missing.
module.exports = async function bootstrap() {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', k, v);
  }
  await require('./auth').ensurePassword();
  if (!(await get('SELECT 1 AS x FROM sections'))) {
    const rows = [
      ['News', 'news', 'Campus and community news.'],
      ['Opinion', 'opinion', 'Columns, editorials and letters. Views are the writers\' own.'],
      ['Sports', 'sports', 'Scores, profiles and season coverage.'],
      ['Arts & Culture', 'arts', 'Theater, music, film, books and the arts on campus.'],
      ['Features', 'features', 'Profiles and longer stories about the people around us.'],
    ];
    for (const [i, [name, slug, d]] of rows.entries()) await run('INSERT INTO sections (name, slug, description, nav_order) VALUES (?, ?, ?, ?) ON CONFLICT(slug) DO NOTHING', name, slug, d, i);
  }
  const p = async (t, s, text) => {
    if (!(await get('SELECT 1 AS x FROM pages WHERE slug = ?', s))) {
      await run('INSERT INTO pages (title, slug, body) VALUES (?, ?, ?)', t, s, JSON.stringify(text.map((html, i) => ({ id: 'b' + i, type: 'paragraph', html }))));
    }
  };
  const name = (await getSettings()).site_name;
  await p('About', 'about', [`${name} is the student-run newspaper. Students report, write, photograph, edit and publish every story.`, 'Edit this page from the admin page under Pages.']);
  await p('Contact', 'contact', ['Have a story idea, a tip or a letter to the editor? Use the form below. You can stay anonymous.']);
  await p('Corrections policy', 'corrections-policy', ['We correct errors of fact promptly. Corrections are added to the bottom of the story with the date, and the story is marked as updated.', 'To report an error, use the contact form.']);

  if (!(await get('SELECT 1 AS x FROM users')) && process.env.NODE_ENV !== 'production' && !process.env.ADMIN_EMAILS) {
    await run("INSERT INTO users (email, name, role) VALUES ('admin@example.edu', 'Demo Admin', 'admin')");
    console.log('Created demo account admin@example.edu. Run `npm run seed` for sample content and one account per role.');
  }
};
