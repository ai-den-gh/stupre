const sanitizeHtml = require('../vendor/sanitize-html');
const { get, all, run, cachedSettings } = require('./db');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Time ----------
function tz() { return cachedSettings().timezone || 'UTC'; }

function fmtDate(iso, opts = {}) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz(), month: 'long', day: 'numeric', year: 'numeric', ...opts }).format(new Date(iso));
}
function fmtDateTime(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz(), month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}
function fmtShort(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz(), weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

// Parts of a UTC instant as seen in the site's time zone.
function zonedParts(date, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return p;
}
// ISO (UTC) -> value for <input type="datetime-local"> in the site's time zone.
function toLocalInput(iso) {
  if (!iso) return '';
  const p = zonedParts(new Date(iso), tz());
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
// <input type="datetime-local"> value in the site's time zone -> ISO (UTC).
function fromLocalInput(value) {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  // Work out the zone's offset at that moment (twice, to settle across DST changes).
  let guess = asUtc;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), tz());
    const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    guess = asUtc - (seen - guess);
  }
  return new Date(guess).toISOString();
}
function todayLocal() {
  const p = zonedParts(new Date(), tz());
  return `${p.year}-${p.month}-${p.day}`;
}

// ---------- Colors ----------
// WCAG contrast ratio of a hex color against white.
function contrastOnWhite(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 0;
  const ch = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  return 1.05 / (L + 0.05);
}
// A section color that is readable as small text on white (WCAG AA, 4.5:1), or '' to fall back to the accent.
function sectionColor(hex) { return contrastOnWhite(hex) >= 4.5 ? hex : ''; }

// ---------- Story body blocks ----------
const INLINE = {
  allowedTags: ['b', 'strong', 'i', 'em', 'u', 'a', 'br', 's', 'sup', 'sub'],
  allowedAttributes: { a: ['href', 'target', 'rel'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: { a: sanitizeHtml.simpleTransform('a', { rel: 'noopener' }) },
};
const cleanInline = (html) => sanitizeHtml(String(html || ''), INLINE);
const plain = (html) => sanitizeHtml(String(html || ''), { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function parseBlocks(body) {
  if (Array.isArray(body)) return body;
  try { const b = JSON.parse(body || '[]'); return Array.isArray(b) ? b : []; } catch { return []; }
}

// Clean blocks coming from the editor so only known fields are stored.
function cleanBlocks(input) {
  const out = [];
  for (const b of parseBlocks(input)) {
    if (!b || typeof b !== 'object') continue;
    const id = String(b.id || Math.random().toString(36).slice(2, 10)).slice(0, 20);
    switch (b.type) {
      case 'paragraph': out.push({ id, type: 'paragraph', html: cleanInline(b.html) }); break;
      case 'heading': out.push({ id, type: 'heading', level: b.level === 3 ? 3 : 2, text: plain(b.text).slice(0, 300) }); break;
      case 'image': out.push({ id, type: 'image', media_id: parseInt(b.media_id, 10) || null, caption: String(b.caption || '').slice(0, 1000) }); break;
      case 'quote': out.push({ id, type: 'quote', text: String(b.text || '').slice(0, 1000), cite: String(b.cite || '').slice(0, 200) }); break;
      case 'embed': out.push({ id, type: 'embed', url: String(b.url || '').slice(0, 1000) }); break;
      case 'gallery': out.push({ id, type: 'gallery', media_ids: (Array.isArray(b.media_ids) ? b.media_ids : []).map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 60) }); break;
      default: break;
    }
  }
  return out;
}

function blocksToText(blocks) {
  return parseBlocks(blocks).map((b) => b.type === 'paragraph' ? plain(b.html) : b.type === 'heading' ? b.text : b.type === 'quote' ? b.text : b.caption || '').join('\n');
}

// A stored file name is either a local file under /uploads or, on Vercel, a full Blob URL.
const fileUrl = (f) => (!f ? '' : /^https?:\/\//.test(f) ? f : '/uploads/' + f);
function mediaUrl(m, thumb = false) {
  if (!m) return '';
  return fileUrl(thumb && m.thumb ? m.thumb : m.filename);
}
const MEDIA_SQL = 'SELECT m.*, p.name AS credit_name, p.slug AS credit_slug FROM media m LEFT JOIN people p ON p.id = m.credit_person_id';
async function getMedia(id) {
  if (!id) return null;
  return (await get(`${MEDIA_SQL} WHERE m.id = ?`, id)) || null;
}
// Many at once, as a map of id -> media (one query instead of one per photo).
async function getMediaMap(ids) {
  const list = [...new Set(ids.filter(Boolean).map(Number))];
  if (!list.length) return {};
  const rows = await all(`${MEDIA_SQL} WHERE m.id IN (${list.map(() => '?').join(',')})`, ...list);
  return Object.fromEntries(rows.map((m) => [m.id, m]));
}
function creditOf(m) {
  if (!m) return '';
  return m.credit_name || m.credit_text || '';
}

function figure(m, caption, cls = '') {
  if (!m) return '';
  const cap = caption || m.caption;
  const credit = creditOf(m);
  if (m.type === 'video') {
    const track = m.captions ? `<track kind="captions" src="${esc(fileUrl(m.captions))}" srclang="en" label="English" default>` : '';
    return `<figure class="${cls}"><video controls preload="metadata" src="${esc(mediaUrl(m))}">${track}</video>${cap || credit ? `<figcaption>${esc(cap)} ${credit ? `<span class="credit">${esc(credit)}</span>` : ''}</figcaption>` : ''}</figure>`;
  }
  return `<figure class="${cls}"><img src="${esc(mediaUrl(m))}" alt="${esc(m.alt)}" loading="lazy" width="${m.width || ''}" height="${m.height || ''}">` +
    (cap || credit ? `<figcaption>${esc(cap)} ${credit ? `<span class="credit">${esc(credit)}</span>` : ''}</figcaption>` : '') + '</figure>';
}

function embedHtml(url) {
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol)) return '';
  const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
  // YouTube
  let yt = null;
  if (host === 'youtu.be') yt = u.pathname.slice(1);
  else if (host.endsWith('youtube.com')) yt = u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]+)/) || [])[1];
  if (yt && /^[\w-]{6,20}$/.test(yt)) {
    return `<div class="embed embed-video"><iframe src="https://www.youtube-nocookie.com/embed/${yt}" title="YouTube video" allowfullscreen loading="lazy" allow="accelerometer; encrypted-media; picture-in-picture"></iframe></div>`;
  }
  // Google Maps (embed links from Share > Embed a map)
  if ((host === 'google.com' || host.endsWith('.google.com')) && u.pathname.startsWith('/maps/embed')) {
    return `<div class="embed embed-map"><iframe src="${esc(u.href)}" title="Map" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe></div>`;
  }
  // Instagram
  if (host === 'instagram.com' && /^\/(p|reel)\/[\w-]+/.test(u.pathname)) {
    const clean = `https://www.instagram.com${u.pathname.match(/^\/(p|reel)\/[\w-]+/)[0]}/`;
    return `<div class="embed embed-social"><blockquote class="instagram-media" data-instgrm-permalink="${esc(clean)}"><a href="${esc(clean)}">View this post on Instagram</a></blockquote><script async src="https://www.instagram.com/embed.js"></script></div>`;
  }
  // X / Twitter
  if ((host === 'x.com' || host === 'twitter.com') && /\/status\/\d+/.test(u.pathname)) {
    const clean = `https://twitter.com${u.pathname.match(/^\/\w+\/status\/\d+/)[0]}`;
    return `<div class="embed embed-social"><blockquote class="twitter-tweet"><a href="${esc(clean)}">View this post on X</a></blockquote><script async src="https://platform.twitter.com/widgets.js"></script></div>`;
  }
  return `<p class="embed-link"><a href="${esc(u.href)}" rel="noopener">${esc(u.href)}</a></p>`;
}

async function renderBlocks(body) {
  const blocks = parseBlocks(body);
  const media = await getMediaMap(blocks.flatMap((b) => [b.media_id, ...(b.media_ids || [])]));
  const getMedia = (id) => media[id] || null;
  return blocks.map((b) => {
    switch (b.type) {
      case 'paragraph': return b.html && b.html.trim() ? `<p>${cleanInline(b.html)}</p>` : '';
      case 'heading': return `<h${b.level === 3 ? 3 : 2}>${esc(b.text)}</h${b.level === 3 ? 3 : 2}>`;
      case 'image': return figure(getMedia(b.media_id), b.caption, 'inline-figure');
      case 'quote': return `<blockquote class="pull-quote"><p>${esc(b.text)}</p>${b.cite ? `<cite>${esc(b.cite)}</cite>` : ''}</blockquote>`;
      case 'embed': return embedHtml(b.url);
      case 'gallery': {
        const items = (b.media_ids || []).map(getMedia).filter(Boolean);
        return `<div class="gallery">${items.map((m) => figure(m, '', 'gallery-item')).join('')}</div>`;
      }
      default: return '';
    }
  }).join('\n');
}

// ---------- Email ----------
let transport = null;
if (process.env.SMTP_URL) {
  try { transport = require('nodemailer').createTransport(process.env.SMTP_URL); }
  catch { console.warn('SMTP_URL is set but nodemailer is not installed. Run: npm i nodemailer'); }
}
// Saves the email to the outbox and sends it. Waits for the mail server (up to 10 s), because on
// Vercel work left running after the page is sent can be cut off. A failed send never breaks the page.
async function sendEmail(to, subject, body) {
  if (!to) return;
  const info = await run('INSERT INTO emails (to_email, subject, body) VALUES (?, ?, ?)', to, subject, body);
  if (!transport) { console.log(`[email] to=${to} subject="${subject}" (no SMTP_URL set; saved to outbox)`); return; }
  try {
    await Promise.race([
      transport.sendMail({ from: process.env.MAIL_FROM || 'no-reply@localhost', to, subject, text: body }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), 10000)),
    ]);
    await run('UPDATE emails SET sent = 1 WHERE id = ?', info.lastInsertRowid);
  } catch (e) { console.error('[email] failed:', e.message); }
}

module.exports = {
  contrastOnWhite, sectionColor,
  esc, fmtDate, fmtDateTime, fmtShort, toLocalInput, fromLocalInput, todayLocal,
  cleanInline, plain, parseBlocks, cleanBlocks, blocksToText, renderBlocks, embedHtml,
  mediaUrl, fileUrl, getMedia, getMediaMap, creditOf, figure, sendEmail,
};
