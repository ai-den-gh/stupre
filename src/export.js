// Export all content, so the paper can move to another tool without losing its archive.
//  - wordpressXml(): a WordPress (WXR 1.2) file for WordPress's Tools → Import → WordPress
//  - fullJson(): everything as JSON, for any other tool
const { all, getSettings, slugify } = require('./db');
require('./games'); // makes sure the games table exists
const S = require('./stories');
const U = require('./util');

const cdata = (s) => `<![CDATA[${String(s ?? '').replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
const xml = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const wpDate = (iso) => (iso ? new Date(iso).toISOString().slice(0, 19).replace('T', ' ') : '0000-00-00 00:00:00');

// Story HTML with absolute links to images, so they still load from the new site's importer.
function storyHtml(story, base) {
  return U.renderBlocks(story.body)
    .replace(/(src|href)="\/(uploads\/[^"]+)"/g, `$1="${base}/$2"`)
    .replace(/ loading="lazy"/g, '');
}

function wordpressXml(base) {
  const site = getSettings();
  const people = all('SELECT * FROM people ORDER BY id');
  const login = (p) => p.slug;
  const stories = all('SELECT id FROM stories ORDER BY id').map((r) => S.loadStory(r.id));
  const media = new Map();
  for (const s of stories) if (s.image) media.set(s.image.id, s.image);
  const statusOf = (s) => (s.status === 'published' ? 'publish' : s.status === 'scheduled' ? 'future' : 'draft');
  const items = [];
  for (const m of media.values()) {
    items.push(`<item><title>${cdata(m.original_name || m.filename)}</title><wp:post_id>${1000000 + m.id}</wp:post_id>
<wp:post_type>${cdata('attachment')}</wp:post_type><wp:status>${cdata('inherit')}</wp:status>
<wp:attachment_url>${cdata(base + U.mediaUrl(m))}</wp:attachment_url><excerpt:encoded>${cdata(m.caption)}</excerpt:encoded>
<wp:postmeta><wp:meta_key>${cdata('_wp_attachment_image_alt')}</wp:meta_key><wp:meta_value>${cdata(m.alt)}</wp:meta_value></wp:postmeta></item>`);
  }
  for (const s of stories) {
    const first = s.authors[0];
    const corrections = s.corrections.map((c) => `<p><strong>Correction, ${U.fmtDate(c.created_at)}:</strong> ${xml(c.text)}</p>`).join('');
    items.push(`<item><title>${cdata(s.title)}</title><link>${xml(base + s.url)}</link>
<dc:creator>${cdata(first ? login(first) : 'staff')}</dc:creator>
<content:encoded>${cdata(storyHtml(s, base) + corrections)}</content:encoded><excerpt:encoded>${cdata(s.dek)}</excerpt:encoded>
<wp:post_id>${s.id}</wp:post_id><wp:post_date_gmt>${cdata(wpDate(s.published_at || s.publish_at || s.created_at))}</wp:post_date_gmt>
<wp:post_date>${cdata(wpDate(s.published_at || s.publish_at || s.created_at))}</wp:post_date>
<wp:post_name>${cdata(s.slug)}</wp:post_name><wp:status>${cdata(statusOf(s))}</wp:status><wp:post_type>${cdata('post')}</wp:post_type>
${s.section_slug ? `<category domain="category" nicename="${xml(s.section_slug)}">${cdata(s.section_name)}</category>` : ''}
${s.tags.map((t) => `<category domain="post_tag" nicename="${xml(slugify(t))}">${cdata(t)}</category>`).join('')}
${s.authors.length ? `<wp:postmeta><wp:meta_key>${cdata('byline')}</wp:meta_key><wp:meta_value>${cdata(s.authors.map((a) => a.name).join(', '))}</wp:meta_value></wp:postmeta>` : ''}
${s.image ? `<wp:postmeta><wp:meta_key>${cdata('_thumbnail_id')}</wp:meta_key><wp:meta_value>${cdata(1000000 + s.image.id)}</wp:meta_value></wp:postmeta>` : ''}
${s.is_opinion ? `<wp:postmeta><wp:meta_key>${cdata('opinion_role')}</wp:meta_key><wp:meta_value>${cdata(s.opinion_role || 'Opinion')}</wp:meta_value></wp:postmeta>` : ''}
</item>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/"
 xmlns:wfw="http://wellformedweb.org/CommentAPI/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel>
<title>${cdata(site.site_name)}</title><link>${xml(base)}</link><description>${cdata(site.tagline)}</description>
<wp:wxr_version>1.2</wp:wxr_version><wp:base_site_url>${xml(base)}</wp:base_site_url><wp:base_blog_url>${xml(base)}</wp:base_blog_url>
${people.map((p) => `<wp:author><wp:author_id>${p.id}</wp:author_id><wp:author_login>${cdata(login(p))}</wp:author_login><wp:author_email>${cdata(p.email)}</wp:author_email><wp:author_display_name>${cdata(p.name)}</wp:author_display_name></wp:author>`).join('\n')}
${all('SELECT * FROM sections ORDER BY nav_order').map((c) => `<wp:category><wp:category_nicename>${cdata(c.slug)}</wp:category_nicename><wp:cat_name>${cdata(c.name)}</wp:cat_name><wp:category_description>${cdata(c.description)}</wp:category_description></wp:category>`).join('\n')}
${items.join('\n')}
</channel>
</rss>
`;
}

function fullJson(base) {
  const stories = all('SELECT id FROM stories ORDER BY id').map((r) => {
    const s = S.loadStory(r.id);
    return {
      id: s.id, title: s.title, slug: s.slug, url: base + s.url, dek: s.dek, status: s.status, format: s.format,
      section: s.section_slug, is_opinion: !!s.is_opinion, opinion_role: s.opinion_role,
      published_at: s.published_at, updated_at: s.updated_at, publish_at: s.publish_at, created_at: s.created_at,
      authors: s.authors.map((a) => a.slug), tags: s.tags, featured_image: s.featured_image_id,
      corrections: s.corrections.map((c) => ({ text: c.text, created_at: c.created_at })),
      seo_title: s.seo_title, seo_description: s.seo_description,
      blocks: U.parseBlocks(s.body), html: storyHtml(s, base),
    };
  });
  const media = all('SELECT * FROM media ORDER BY id').map((m) => ({
    id: m.id, type: m.type, url: base + U.mediaUrl(m), original_name: m.original_name, width: m.width, height: m.height,
    alt: m.alt, caption: m.caption, credit: U.creditOf(U.getMedia(m.id)), captions_url: m.captions ? `${base}/uploads/${m.captions}` : null, created_at: m.created_at,
  }));
  return {
    exported_at: new Date().toISOString(), site: { name: getSettings().site_name, url: base },
    sections: all('SELECT name, slug, description, color, nav_order FROM sections ORDER BY nav_order'),
    people: all('SELECT name, slug, title, masthead_role, grad_year, bio, email, status, photo_id FROM people ORDER BY name'),
    stories, media,
    pages: all('SELECT title, slug, body, updated_at FROM pages').map((p) => ({ ...p, body: U.parseBlocks(p.body), html: U.renderBlocks(p.body) })),
    print_issues: all('SELECT volume, number, date, cover_id, pdf_id FROM print_issues ORDER BY date'),
    games: all("SELECT type, title, slug, intro, data, published_at FROM games WHERE status = 'published' ORDER BY published_at").map((g) => ({ ...g, data: JSON.parse(g.data) })),
  };
}

module.exports = { wordpressXml, fullJson };
