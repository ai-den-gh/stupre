// Import an archive of old stories.
//
//   npm run import -- wordpress export.xml [options]   (WordPress: Tools → Export → Posts)
//   npm run import -- csv stories.csv [options]
//
// Options:
//   --download-images        Copy photos into the media library (otherwise images are left out)
//   --section-map "Campus News=news,Tech Talk=tech"   Match old categories to section slugs
//   Posts in a category like Opinion, Op-Ed, Editorial or Column are marked as opinion pieces.
//   --default-section news   Section for stories whose category doesn't match (default: news)
//   --dry-run                Show what would happen without changing anything
//
// CSV columns (header row required; only title and body are required):
//   title, dek, body, section, authors (separate with ;), published_at, tags (separate with ;), image_url, image_alt, slug
//
// Safe to run twice: stories whose web address already exists are skipped.
// Bylines for people who aren't on staff are added as alumni profiles, so their author pages work
// but they don't appear on the staff page.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { XMLParser } = require('fast-xml-parser');
// htmlparser2 and dom-serializer ship only as ES modules, so they're loaded with import() at startup.
let parseDocument, render;
const { get, all, run, tx, uniqueSlug, slugify } = require('../src/db');
const { cleanBlocks, blocksToText, plain } = require('../src/util');
const { saveUpload } = require('../src/media');

// ---------- Arguments ----------
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, d) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : d; };
const VALUE_OPTS = ['--section-map', '--default-section'];
const [format, file] = args.filter((a, i) => !a.startsWith('--') && !VALUE_OPTS.includes(args[i - 1]));
if (!['wordpress', 'csv'].includes(format) || !file) {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(1);
}
const DRY = flag('--dry-run');
const DOWNLOAD = flag('--download-images');
const sectionMap = Object.fromEntries(String(opt('--section-map', '')).split(',').filter(Boolean).map((p) => p.split('=').map((x) => x.trim().toLowerCase())));
let defaultSection = null; // looked up once the database is ready (see the end of the file)

// ---------- Helpers ----------
async function findSection(names) {
  for (const n of names) {
    const key = String(n || '').trim().toLowerCase();
    if (!key) continue;
    const slug = sectionMap[key] || slugify(key);
    const s = await get('SELECT * FROM sections WHERE slug = ? OR lower(name) = ?', slug, key);
    if (s) return s;
  }
  return defaultSection;
}

const personCache = new Map();
async function findPerson(name) {
  name = String(name || '').trim().replace(/^by\s+/i, '');
  if (!name) return null;
  if (personCache.has(name)) return personCache.get(name);
  let p = await get('SELECT id FROM people WHERE lower(name) = lower(?)', name);
  if (!p && !DRY) p = { id: (await run("INSERT INTO people (name, slug, masthead_role, status) VALUES (?, ?, 'writer', 'alumni')", name, await uniqueSlug('people', name))).lastInsertRowid };
  const id = p ? p.id : -1;
  personCache.set(name, id);
  return id;
}

const mediaCache = new Map();
async function download(url, alt, caption) {
  if (!DOWNLOAD || !url || DRY) return null;
  if (mediaCache.has(url)) return mediaCache.get(url);
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!/^image\//.test(type)) throw new Error('not an image: ' + type);
    const tmp = path.join(os.tmpdir(), 'paper-import-' + Math.random().toString(36).slice(2));
    fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
    const m = await saveUpload({ path: tmp, mimetype: type, originalname: path.basename(new URL(url).pathname), size: fs.statSync(tmp).size },
      { alt: alt || 'Archive photo', caption: caption || '' }, null);
    mediaCache.set(url, m.id);
    return m.id;
  } catch (e) {
    console.warn(`  ! image skipped (${e.message}): ${url}`);
    mediaCache.set(url, null);
    return null;
  }
}

// WordPress shortcodes and bare text → HTML the block converter understands.
function preprocess(html) {
  const hasParagraphs = /<p[\s>]/i.test(String(html || ''));
  html = String(html || '')
    .replace(/\[caption[^\]]*\]([\s\S]*?)\[\/caption\]/g, (m, inner) => {
      const img = (inner.match(/<img[^>]*>/) || [''])[0];
      return `<figure>${img}<figcaption>${inner.replace(/<a[^>]*>\s*<img[^>]*>\s*<\/a>|<img[^>]*>/, '').trim()}</figcaption></figure>`;
    })
    .replace(/\[embed\](.*?)\[\/embed\]/g, '<p data-embed="$1"></p>')
    .replace(/^\s*(https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|twitter\.com|x\.com|instagram\.com)\/\S+)\s*$/gm, '<p data-embed="$1"></p>')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[\/?[a-z_]+[^\]]*\]/g, '');
  // Old WordPress posts use blank lines instead of <p> tags.
  if (!hasParagraphs) {
    html = html.split(/\n\s*\n/).map((chunk) => {
      const t = chunk.trim();
      if (!t) return '';
      return /^<(h\d|blockquote|figure|ul|ol|div|iframe|img|p)/i.test(t) ? t : `<p>${t.replace(/\n/g, '<br>')}</p>`;
    }).join('\n');
  }
  return html;
}

const text = (node) => plain(render(node.children || [])).replace(/\s+/g, ' ').trim();

// Turn story HTML into editor blocks. Images are downloaded when --download-images is on.
async function htmlToBlocks(html, title) {
  const doc = parseDocument(preprocess(html), { decodeEntities: true });
  const blocks = [];
  let n = 0;
  const id = () => 'i' + (n++);
  async function walk(nodes) {
    for (const node of nodes) {
      if (node.type === 'text') { const t = node.data.trim(); if (t) blocks.push({ id: id(), type: 'paragraph', html: t }); continue; }
      if (node.type !== 'tag') continue;
      const tag = node.name;
      if (tag === 'p' && node.attribs['data-embed']) { blocks.push({ id: id(), type: 'embed', url: node.attribs['data-embed'] }); continue; }
      if (tag === 'p' || tag === 'li') {
        const imgs = [];
        (function find(ns) { for (const c of ns) { if (c.name === 'img') imgs.push(c); if (c.children) find(c.children); } })(node.children);
        for (const img of imgs) await addImage(img.attribs.src, img.attribs.alt, '');
        const inner = render(node.children.filter((c) => c.name !== 'img')).replace(/(\s*<br\s*\/?>\s*)+$/i, '');
        if (plain(inner).trim()) blocks.push({ id: id(), type: 'paragraph', html: inner });
        continue;
      }
      if (/^h[1-6]$/.test(tag)) { const t = text(node); if (t) blocks.push({ id: id(), type: 'heading', level: tag === 'h4' || tag === 'h5' || tag === 'h6' ? 3 : 2, text: t }); continue; }
      if (tag === 'blockquote') {
        if (/twitter-tweet|instagram-media/.test(node.attribs.class || '')) {
          const a = (render(node).match(/href="(https:\/\/(?:twitter|x|www\.instagram)\.com\/[^"]+)"/g) || []).pop();
          if (a) blocks.push({ id: id(), type: 'embed', url: a.slice(6, -1) });
          continue;
        }
        const t = text(node); if (t) blocks.push({ id: id(), type: 'quote', text: t, cite: '' });
        continue;
      }
      if (tag === 'figure' || tag === 'img') {
        const img = tag === 'img' ? node : (function find(ns) { for (const c of ns) { if (c.name === 'img') return c; const f = c.children && find(c.children); if (f) return f; } })(node.children);
        const cap = tag === 'figure' ? (node.children.find((c) => c.name === 'figcaption') || null) : null;
        if (img) await addImage(img.attribs.src, img.attribs.alt, cap ? text(cap) : '');
        continue;
      }
      if (tag === 'iframe') { if (node.attribs.src) blocks.push({ id: id(), type: 'embed', url: node.attribs.src.replace(/^\/\//, 'https://') }); continue; }
      if (['ul', 'ol', 'div', 'section', 'article', 'span', 'center'].includes(tag)) { await walk(node.children); continue; }
      if (tag === 'script' || tag === 'style') continue;
      const inner = render(node);
      if (plain(inner).trim()) blocks.push({ id: id(), type: 'paragraph', html: inner });
    }
  }
  async function addImage(src, alt, caption) {
    if (!src) return;
    const mid = await download(src.replace(/-\d+x\d+(\.\w+)$/, '$1'), alt || caption || `Photo from “${title}”`, caption);
    if (mid) blocks.push({ id: id(), type: 'image', media_id: mid, caption: caption || '' });
  }
  await walk(doc.children);
  return cleanBlocks(blocks);
}

// ---------- Save ----------
const stats = { imported: 0, skipped: 0, notPublished: 0 };
async function save(item) {
  const slug = slugify(item.slug || item.title);
  if (!item.title) { stats.skipped++; return; }
  if (await get('SELECT 1 AS x FROM stories WHERE slug = ?', slug)) { stats.skipped++; console.log(`  = already here: ${item.title}`); return; }
  const section = await findSection(item.sections);
  // Featured image first, so its alt text from the old site is the one kept.
  const featured = item.image ? await download(item.image, item.imageAlt || `Photo for “${item.title}”`, '') : null;
  const blocks = await htmlToBlocks(item.html, item.title);
  const authors = [];
  for (const a of item.authors) { const pid = await findPerson(a); if (pid && !authors.includes(pid)) authors.push(pid); }
  const when = item.date && !isNaN(new Date(item.date)) ? new Date(item.date).toISOString() : new Date().toISOString();
  console.log(`  + ${when.slice(0, 10)} [${section.name}] ${item.title}${authors.length ? '' : '  (no byline)'}`);
  stats.imported++;
  if (DRY) return;
  await tx(async () => {
    const sid = (await run(`INSERT INTO stories (title, slug, dek, body, body_text, section_id, featured_image_id, status, published_at, created_at, modified_at, is_opinion)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)`,
    item.title, slug, item.dek || '', JSON.stringify(blocks), blocksToText(blocks), section.id, featured || (blocks.find((b) => b.type === 'image') || {}).media_id || null,
    when, when, when, section.slug === 'opinion' || (item.sections || []).some((c) => /opinion|op-ed|editorial|column/i.test(c)) ? 1 : 0)).lastInsertRowid;
    for (const [i, pid] of authors.entries()) await run('INSERT OR IGNORE INTO story_authors (story_id, person_id, position) VALUES (?, ?, ?)', sid, pid, i);
    for (const t of new Set(item.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))) await run('INSERT OR IGNORE INTO story_tags (story_id, tag) VALUES (?, ?)', sid, t);
    await run("INSERT INTO status_log (story_id, from_status, to_status, note) VALUES (?, NULL, 'published', 'Imported from archive')", sid);
  });
}

// ---------- Formats ----------
function readWordPress(xmlText) {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', cdataPropName: false, isArray: (n) => ['item', 'category', 'wp:postmeta', 'wp:author'].includes(n), processEntities: true, htmlEntities: true });
  const ch = parser.parse(xmlText).rss.channel;
  const authorNames = Object.fromEntries((ch['wp:author'] || []).map((a) => [String(a['wp:author_login']), String(a['wp:author_display_name'] || a['wp:author_login'])]));
  const items = ch.item || [];
  const meta = (it, key) => { const m = (it['wp:postmeta'] || []).find((x) => x['wp:meta_key'] === key); return m ? String(m['wp:meta_value']) : null; };
  const attachments = {};
  for (const it of items) if (it['wp:post_type'] === 'attachment') attachments[String(it['wp:post_id'])] = { url: String(it['wp:attachment_url'] || ''), alt: meta(it, '_wp_attachment_image_alt') || '' };
  const out = [];
  for (const it of items) {
    if (it['wp:post_type'] !== 'post') continue;
    if (it['wp:status'] !== 'publish') { stats.notPublished++; continue; }
    const cats = (it.category || []).map((c) => (typeof c === 'object' ? { domain: c['@domain'], name: String(c['#text'] ?? '') } : { domain: 'category', name: String(c) }));
    const thumb = attachments[meta(it, '_thumbnail_id')];
    const creator = String(it['dc:creator'] || '');
    // Some papers keep the real byline in a custom field; fall back to the WordPress account name.
    const byline = meta(it, 'byline') || meta(it, 'author') || meta(it, 'writer');
    out.push({
      title: plain(String(it.title || '')).trim(), slug: String(it['wp:post_name'] || ''), dek: plain(String(it['excerpt:encoded'] || '')).trim(),
      html: String(it['content:encoded'] || ''), date: String(it['wp:post_date_gmt'] || '').replace(' ', 'T') + 'Z',
      sections: cats.filter((c) => c.domain === 'category').map((c) => c.name),
      tags: cats.filter((c) => c.domain === 'post_tag').map((c) => c.name),
      authors: byline ? byline.split(/,| and /) : [authorNames[creator] || creator],
      image: thumb ? thumb.url : null, imageAlt: thumb ? thumb.alt : '',
    });
  }
  return out;
}

function parseCsv(textIn) {
  const rows = []; let row = [], cell = '', q = false;
  const t = textIn.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift().map((h) => h.trim().toLowerCase());
  return rows.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}
function readCsv(textIn) {
  return parseCsv(textIn).map((r) => ({
    title: r.title, slug: r.slug, dek: r.dek, html: /<\w/.test(r.body || '') ? r.body : String(r.body || '').split(/\n\s*\n/).map((p) => `<p>${p.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</p>`).join(''),
    date: r.published_at || r.date, sections: [r.section], tags: String(r.tags || '').split(';'),
    authors: String(r.authors || r.author || '').split(';').filter((a) => a.trim()), image: r.image_url, imageAlt: r.image_alt,
  }));
}

(async () => {
  ({ parseDocument } = await import('htmlparser2'));
  ({ default: render } = await import('dom-serializer'));
  await require('../src/bootstrap')();
  defaultSection = (await get('SELECT * FROM sections WHERE slug = ?', opt('--default-section', 'news'))) || (await get('SELECT * FROM sections ORDER BY nav_order LIMIT 1'));
  const raw = fs.readFileSync(file, 'utf8');
  const items = format === 'wordpress' ? readWordPress(raw) : readCsv(raw);
  console.log(`${DRY ? '[dry run] ' : ''}Importing ${items.length} stories from ${path.basename(file)}${DOWNLOAD ? ', downloading images' : ''}…`);
  for (const it of items) {
    try { await save(it); } catch (e) { stats.skipped++; console.warn(`  ! failed: ${it.title}: ${e.message}`); }
  }
  console.log(`Done. Imported ${stats.imported}, skipped ${stats.skipped}${stats.notPublished ? `, ignored ${stats.notPublished} unpublished WordPress posts` : ''}.`);
  if (!DRY && stats.imported) console.log('Imported bylines that weren’t already on staff were added as alumni profiles. Check them under Staff.');
})().catch((e) => { console.error(e); process.exit(1); });
