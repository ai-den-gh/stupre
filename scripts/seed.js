// Demo content: staff, one account per role, stories in every section, a print issue.
// Run on a fresh database: `npm run seed`. Placeholder photos are generated, not real.
const sharp = require('sharp');
const { get, all, run, now, uniqueSlug } = require('../src/db');
const S = require('../src/stories');
const storage = require('../src/storage');
const { blocksToText } = require('../src/util');

const palette = ['#2b4c7e', '#7e2b3b', '#2b7e5a', '#7e5f2b', '#4b2b7e', '#2b6f7e', '#5a5a5a', '#8a3d1e'];
async function placeholder(label, i, w = 1600, hgt = 1000) {
  const c = palette[i % palette.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c}"/><stop offset="1" stop-color="#111"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.75}" cy="${hgt * 0.3}" r="${hgt * 0.22}" fill="rgba(255,255,255,.08)"/>
    <text x="60" y="${hgt - 70}" font-family="Georgia, serif" font-size="64" fill="rgba(255,255,255,.85)">${label.replace(/&/g, '&amp;')}</text></svg>`;
  const name = `seed-${i}-${Date.now().toString(36)}`;
  return {
    main: await storage.put(name + '.webp', await sharp(Buffer.from(svg)).webp({ quality: 80 }).toBuffer(), 'image/webp'),
    thumb: await storage.put(name + '-640.webp', await sharp(Buffer.from(svg)).resize({ width: 640 }).webp({ quality: 75 }).toBuffer(), 'image/webp'),
  };
}

(async () => {
  await require('../src/bootstrap')();
  if (await get('SELECT 1 AS x FROM stories')) { console.log('Stories already exist; not seeding. Delete the data/ folder to start over.'); process.exit(0); }
  const people = [
    ['Maya Okafor', 'Editor-in-chief', 'editor', 2027, 'maya@example.edu', 'eic'],
    ['Daniel Reyes', 'News editor', 'editor', 2027, 'daniel@example.edu', 'section_editor', 'news'],
    ['Priya Shah', 'Tech editor', 'editor', 2028, 'priya@example.edu', 'section_editor', 'tech'],
    ['Leo Park', 'Sports editor', 'editor', 2028, 'leo@example.edu', 'section_editor', 'sports'],
    ['Ava Johnson', 'Staff writer', 'writer', 2029, 'ava@example.edu', 'contributor'],
    ['Sam Whitfield', 'Staff writer', 'writer', 2028, 'sam@example.edu', 'contributor'],
    ['Nora Kim', 'Photographer', 'photographer', 2029, 'nora@example.edu', 'contributor'],
    ['Ms. Elena Torres', 'Faculty adviser', 'adviser', null, 'adviser@example.edu', 'admin'],
  ];
  const ids = {};
  for (const [i, [name, title, mrole, year, email, role, sectionSlug]] of people.entries()) {
    const pid = (await run('INSERT INTO people (name, slug, title, masthead_role, grad_year, bio, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
      name, await uniqueSlug('people', name), title, mrole, year, `${name.split(' ').slice(-2)[0]} covers campus life for the paper.`, i)).lastInsertRowid;
    ids[name] = pid;
    await run('DELETE FROM users WHERE email = ?', email);
    const uid = (await run('INSERT INTO users (email, name, role, person_id) VALUES (?, ?, ?, ?)', email, name, role, pid)).lastInsertRowid;
    if (sectionSlug) await run('INSERT INTO user_sections (user_id, section_id) SELECT ?, id FROM sections WHERE slug = ?', uid, sectionSlug);
  }
  // An alumni profile keeps bylines but has no access.
  ids.alum = (await run("INSERT INTO people (name, slug, title, masthead_role, grad_year, status) VALUES ('Jordan Blake', 'jordan-blake', 'Former news editor', 'editor', 2025, 'alumni')")).lastInsertRowid;
  await run("UPDATE users SET name = 'Web Editor (demo admin)' WHERE email = 'admin@example.edu'");

  // Demo section colors (all dark enough to read on white).
  for (const [slug, color] of [['sports', '#1d6b3a'], ['arts', '#6b2d8a'], ['features', '#8a4b0f']]) await run('UPDATE sections SET color = ? WHERE slug = ?', color, slug);
  const sec = Object.fromEntries((await all('SELECT id, slug FROM sections')).map((s) => [s.slug, s.id]));
  const p = (t) => ({ id: Math.random().toString(36).slice(2, 10), type: 'paragraph', html: t });
  const lorem = [
    'Students packed the auditorium on Tuesday evening as the board took up the question for the third time this year.',
    'Several speakers urged members to slow down. “We want to be heard before anything is final,” said one junior who spoke during public comment.',
    'Administrators said the plan would be reviewed again next month, after a survey of families closes.',
    'The paper will keep following the story. Have information? Send us a tip through the contact page.',
  ];
  const stories = [
    ['news', 'Board delays vote on later start times after packed meeting', 'Hundreds of students and parents spoke; a decision is now expected in January.', ['Ava Johnson'], ['schedule', 'school board']],
    ['news', 'New library hours begin next week, with late nights during finals', 'The library will stay open until 9 p.m. Monday through Thursday.', ['Sam Whitfield'], ['library']],
    ['news', 'Cafeteria adds plant-based station after student petition', 'More than 400 students signed the petition this fall.', ['Ava Johnson', 'Sam Whitfield'], ['food']],
    ['news', 'What the new phone policy means for you', 'Phones go in lockers during class starting second semester.', ['Daniel Reyes'], ['phones', 'policy']],
    ['news', 'The phone ban misses the point', 'Taking phones away won’t teach anyone to use them better.', ['Priya Shah'], ['phones'], 'Columnist'],
    ['news', 'Editorial: Students deserve a seat at the board table', 'A student representative would make better decisions possible.', ['Maya Okafor'], ['school board'], 'Editorial board'],
    ['tech', 'How the new AI tutor pilot actually works', 'Three classes are testing it this semester. Here’s what it can and can’t do.', ['Priya Shah'], ['AI']],
    ['tech', 'Inside the startup two seniors built from the robotics lab', 'Their sensor kit is now in four local schools.', ['Priya Shah', 'Ava Johnson'], ['startups', 'robotics']],
    ['tech', 'What a summer internship at a chip maker taught me', 'Clean rooms, night shifts and a lot of coffee.', ['Sam Whitfield'], ['careers']],
    ['sports', 'Girls’ soccer advances to regional final on late goal', 'A header in the 78th minute sent the team through.', ['Leo Park'], ['soccer']],
    ['sports', 'Cross-country runners set three school records', 'The team finished second at the state meet.', ['Leo Park', 'Ava Johnson'], ['cross-country']],
    ['sports', 'Meet the new basketball coach', 'Coach Rivera wants a faster team and more fans in the stands.', ['Sam Whitfield'], ['basketball']],
    ['arts', 'Fall musical sells out all four nights', 'The cast of 40 rehearsed for ten weeks.', ['Ava Johnson'], ['theater']],
    ['arts', 'Student artists fill the gallery for the winter show', 'More than 60 pieces are on display through January.', ['Nora Kim'], ['art']],
    ['arts', 'Review: The band’s jazz night was the best concert of the year', 'Bold arrangements and a standout trumpet solo.', ['Sam Whitfield'], ['music', 'review']],
    ['features', 'The custodian who knows every student’s name', 'After 22 years, Mr. Hale is retiring in June.', ['Jordan Blake'], ['profile']],
    ['features', 'Inside the robotics lab at midnight', 'Six weeks to build a robot. Two days left.', ['Ava Johnson'], ['robotics', 'stem']],
  ];
  const t0 = Date.now();
  for (let i = 0; i < stories.length; i++) {
    const [section, title, dek, authors, tags, opRole] = stories[i];
    const file = await placeholder(title.split(' ').slice(0, 4).join(' '), i);
    const mid = (await run(`INSERT INTO media (filename, thumb, original_name, type, mime, width, height, alt, caption, credit_person_id) VALUES (?, ?, ?, 'image', 'image/webp', 1600, 1000, ?, ?, ?)`,
      file.main, file.thumb, 'placeholder.webp', `Placeholder image for “${title}”`, 'Placeholder photo for the demo.', ids['Nora Kim'])).lastInsertRowid;
    const body = [p(lorem[0]), p(lorem[1]), { id: 'q' + i, type: 'quote', text: 'We want to be heard before anything is final.', cite: 'A junior, during public comment' }, p(lorem[2]), { id: 'h' + i, type: 'heading', level: 2, text: 'What happens next' }, p(lorem[3])];
    const pub = new Date(t0 - i * 26 * 3600000).toISOString();
    const sid = (await run(`INSERT INTO stories (title, slug, dek, body, body_text, section_id, featured_image_id, status, published_at, is_opinion, opinion_role, created_at, modified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?, ?)`,
    title, await uniqueSlug('stories', title), dek, JSON.stringify(body), blocksToText(body), sec[section], mid, pub, opRole ? 1 : 0, opRole || '', pub, pub)).lastInsertRowid;
    for (const [j, a] of authors.entries()) await run('INSERT INTO story_authors (story_id, person_id, position) VALUES (?, ?, ?)', sid, a === 'Jordan Blake' ? ids.alum : ids[a], j);
    for (const t of tags) await run('INSERT INTO story_tags (story_id, tag) VALUES (?, ?)', sid, t);
    await run("INSERT INTO status_log (story_id, from_status, to_status, note) VALUES (?, 'review', 'published', 'Seeded')", sid);
    for (let d = 0; d < 7; d++) await run('INSERT INTO views (story_id, day, count) VALUES (?, ?, ?)', sid, new Date(t0 - d * 86400000).toISOString().slice(0, 10), Math.floor(Math.random() * 80) + (stories.length - i) * 5);
  }
  // A gallery for the multimedia strip.
  const gIds = [];
  for (let i = 0; i < 4; i++) {
    const f = await placeholder('Homecoming ' + (i + 1), 20 + i);
    gIds.push((await run(`INSERT INTO media (filename, thumb, original_name, type, mime, width, height, alt, caption, credit_person_id) VALUES (?, ?, 'placeholder.webp', 'image', 'image/webp', 1600, 1000, ?, '', ?)`, f.main, f.thumb, `Placeholder homecoming photo ${i + 1}`, ids['Nora Kim'])).lastInsertRowid);
  }
  const gBody = [p('Scenes from homecoming weekend.'), { id: 'gal', type: 'gallery', media_ids: gIds }];
  const g = (await run(`INSERT INTO stories (title, slug, dek, body, body_text, section_id, featured_image_id, status, published_at, format) VALUES ('Photos: Homecoming weekend', 'photos-homecoming-weekend', 'The parade, the game and the dance.', ?, ?, ?, ?, 'published', ?, 'gallery')`,
    JSON.stringify(gBody), blocksToText(gBody), sec.features, gIds[0], new Date(t0 - 3 * 86400000).toISOString())).lastInsertRowid;
  await run('INSERT INTO story_authors (story_id, person_id) VALUES (?, ?)', g, ids['Nora Kim']);

  // Workflow examples: a draft, one waiting for review, one scheduled.
  const ava = (await get("SELECT id FROM users WHERE email = 'ava@example.edu'")).id;
  const mk = async (title, status, extra = '') => {
    const body = [p('This is a sample ' + status + ' story. Open it to try the editor.')];
    const id = (await run(`INSERT INTO stories (title, slug, dek, body, body_text, section_id, status, created_by, publish_at) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?)`,
      title, await uniqueSlug('stories', title), JSON.stringify(body), blocksToText(body), sec.news, status, ava, extra || null)).lastInsertRowid;
    await run('INSERT INTO story_authors (story_id, person_id) VALUES (?, ?)', id, ids['Ava Johnson']);
    await run('INSERT INTO status_log (story_id, from_status, to_status, user_id) VALUES (?, NULL, ?, ?)', id, status, ava);
  };
  await mk('Budget vote: what each option would cut', 'draft');
  await mk('Homecoming recap: record turnout at the dance', 'review');
  await mk('Spring play auditions open Friday', 'scheduled', new Date(t0 + 2 * 86400000).toISOString());

  // Print issue
  const cover = await placeholder('Vol. 12 No. 3', 30, 850, 1100);
  const coverId = (await run(`INSERT INTO media (filename, thumb, original_name, type, mime, width, height, alt) VALUES (?, ?, 'cover.webp', 'image', 'image/webp', 850, 1100, 'Cover of volume 12, issue 3')`, cover.main, cover.thumb)).lastInsertRowid;
  const pdfName = await storage.put('seed-issue.pdf', Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'), 'application/pdf');
  const pdfId = (await run(`INSERT INTO media (filename, original_name, type, mime) VALUES (?, 'issue.pdf', 'pdf', 'application/pdf')`, pdfName)).lastInsertRowid;
  await run('INSERT INTO print_issues (volume, number, date, cover_id, pdf_id) VALUES (12, 3, ?, ?, ?)', new Date().toISOString().slice(0, 10), coverId, pdfId);

  // Homepage layout: lead + top stories chosen by an editor.
  const first = (await all("SELECT id FROM stories WHERE status = 'published' ORDER BY published_at DESC LIMIT 5")).map((r) => r.id);
  const layout = await S.emptyLayout();
  layout.lead = first[0]; layout.top = first.slice(1, 4);
  await S.saveLayout('published', layout, null);
  await run("INSERT INTO tips (name, email, message, type) VALUES ('', '', 'The vending machines by the gym have been broken for three weeks.', 'tip')");
  await run("INSERT INTO tips (name, email, message, type) VALUES ('A parent', 'parent@example.com', 'Thank you for the coverage of the board meeting. I would like to respond to the editorial…', 'letter')");
  await require('./seed-games').seedGames();
  console.log('Seeded demo content. Sign in at /admin with any demo account.');
})().catch((e) => { console.error(e); process.exit(1); });
