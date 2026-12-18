// First-run setup: default sections, fixed pages, and (in development) a demo account for each role.
const { get, run, getSettings, setSetting, DEFAULT_SETTINGS } = require('./db');

module.exports = function bootstrap() {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (!get('SELECT 1 AS x FROM settings WHERE key = ?', k)) setSetting(k, v);
  }
  if (!get('SELECT 1 AS x FROM sections')) {
    [
      ['News', 'news', 'Campus and community news.'],
      ['Opinion', 'opinion', 'Columns, editorials and letters. Views are the writers\' own.'],
      ['Sports', 'sports', 'Scores, profiles and season coverage.'],
      ['Arts & Culture', 'arts', 'Theater, music, film, books and the arts on campus.'],
      ['Features', 'features', 'Profiles and longer stories about the people around us.'],
    ].forEach(([name, slug, d], i) => run('INSERT INTO sections (name, slug, description, nav_order) VALUES (?, ?, ?, ?)', name, slug, d, i));
  }
  const p = (t, s, text) => {
    if (!get('SELECT 1 AS x FROM pages WHERE slug = ?', s)) {
      run('INSERT INTO pages (title, slug, body) VALUES (?, ?, ?)', t, s, JSON.stringify(text.map((html, i) => ({ id: 'b' + i, type: 'paragraph', html }))));
    }
  };
  const name = getSettings().site_name;
  p('About', 'about', [`${name} is the student-run newspaper. Students report, write, photograph, edit and publish every story.`, 'Edit this page from the admin page under Pages.']);
  p('Contact', 'contact', ['Have a story idea, a tip or a letter to the editor? Use the form below. You can stay anonymous.']);
  p('Corrections policy', 'corrections-policy', ['We correct errors of fact promptly. Corrections are added to the bottom of the story with the date, and the story is marked as updated.', 'To report an error, use the contact form.']);

  if (!get('SELECT 1 AS x FROM users') && process.env.NODE_ENV !== 'production' && !process.env.ADMIN_EMAILS) {
    run("INSERT INTO users (email, name, role) VALUES ('admin@example.edu', 'Demo Admin', 'admin')");
    console.log('Created demo account admin@example.edu. Run `npm run seed` for sample content and one account per role.');
  }
};
