// Uploads: photos, videos and PDFs. Files are kept through storage.js (local folder or Vercel Blob).
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const multer = require('multer');
const sharp = require('sharp');
const { run, get } = require('./db');
const storage = require('./storage');

const MAX_MB = parseInt(process.env.MAX_UPLOAD_MB || '200', 10);
const TYPES = /^(image\/(jpeg|png|webp|gif|avif)|video\/(mp4|webm|quicktime)|application\/pdf)$/;
// Uploads land in the system temp folder first (the only writable place on Vercel).
const upload = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (req, file, cb) => cb(null, 'upload-' + crypto.randomBytes(8).toString('hex')),
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, TYPES.test(file.mimetype)),
});

function stamp() {
  const d = new Date();
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}-${crypto.randomBytes(5).toString('hex')}`;
}
const EXT = { 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'application/pdf': '.pdf' };
const kindOf = (mime) => (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'pdf');

async function insertMedia(f, fields, userId) {
  const r = await run(`INSERT INTO media (filename, thumb, original_name, type, mime, width, height, size, alt, caption, credit_person_id, credit_text, uploaded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  f.filename, f.thumb || null, f.original_name, f.type, f.mime, f.width || null, f.height || null, f.size || null,
  String(fields.alt || '').trim(), String(fields.caption || '').trim(),
  parseInt(fields.credit_person_id, 10) || null, String(fields.credit_text || '').trim(), userId);
  return get('SELECT * FROM media WHERE id = ?', r.lastInsertRowid);
}

// Turn an uploaded file into a media row. Photos are resized (max 2000 px) and compressed to WebP,
// with a 640 px thumbnail. `file` is a multer file; see saveDirectUpload for big files sent straight to Blob.
async function saveUpload(file, fields, userId) {
  const base = stamp();
  const tmp = file.path;
  const f = { original_name: file.originalname, mime: file.mimetype, type: kindOf(file.mimetype) };
  try {
    if (file.mimetype.startsWith('image/') && file.mimetype !== 'image/gif') {
      const img = await sharp(tmp).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
      const thumb = await sharp(tmp).rotate().resize({ width: 640, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
      Object.assign(f, { mime: 'image/webp', width: img.info.width, height: img.info.height, size: img.info.size });
      f.filename = await storage.put(base + '.webp', img.data, 'image/webp');
      f.thumb = await storage.put(base + '-640.webp', thumb, 'image/webp');
    } else {
      const data = fs.readFileSync(tmp);
      if (f.type === 'image') { const m = await sharp(data).metadata(); f.width = m.width; f.height = m.height; }
      f.size = file.size;
      f.filename = await storage.put(base + (EXT[file.mimetype] || ''), data, file.mimetype);
    }
  } catch (e) {
    throw new Error(`Could not process ${file.originalname}: ${e.message}`);
  } finally {
    fs.rm(tmp, { force: true }, () => {});
  }
  return insertMedia(f, fields, userId);
}

// A video or PDF the browser uploaded straight to Vercel Blob (too big to pass through a Vercel
// function). `info` is { url, name, type, size } from the browser; the URL must be in our own store.
async function saveDirectUpload(info, fields, userId) {
  if (!storage.isOurBlobUrl(info.url)) throw new Error('That upload didn’t come from this site’s file storage.');
  const mime = String(info.type || '');
  if (!TYPES.test(mime) || mime.startsWith('image/')) throw new Error('Only videos and PDFs can be sent this way.');
  return insertMedia({ filename: info.url, original_name: String(info.name || 'upload').slice(0, 200), mime, type: kindOf(mime), size: parseInt(info.size, 10) || null }, fields, userId);
}

// What the browser may send straight to Blob: videos and PDFs under the size limit, into uploads/.
const directUploadRules = () => ({
  allowedContentTypes: ['video/mp4', 'video/webm', 'video/quicktime', 'application/pdf'],
  maximumSizeInBytes: MAX_MB * 1024 * 1024,
  addRandomSuffix: true,
});

// Captions for a video: accepts WebVTT or SRT (converted to WebVTT). Returns an error message or null.
const captionUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });
function toWebVtt(text) {
  text = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (/^WEBVTT/.test(text)) return text + '\n';
  // SRT: numbered cues with comma decimal timestamps.
  if (/^\d+\n\d{2}:\d{2}:\d{2},\d{3} --> /m.test(text)) {
    return 'WEBVTT\n\n' + text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2') + '\n';
  }
  return null;
}
async function saveCaptions(media, file) {
  if (!file) return 'Choose a caption file (.vtt or .srt).';
  const vtt = toWebVtt(file.buffer.toString('utf8'));
  if (!vtt || !/-->/.test(vtt)) return 'That file doesn’t look like captions. Use a WebVTT (.vtt) or SubRip (.srt) file.';
  const old = media.captions;
  // Named after the video (clip.mp4 -> clip.vtt). For a Blob URL, use the file name at its end.
  const base = (/^https?:\/\//.test(media.filename) ? new URL(media.filename).pathname.split('/').pop() : media.filename).replace(/\.[^.]+$/, '');
  const name = await storage.put(base + '.vtt', Buffer.from(vtt), 'text/vtt');
  await run('UPDATE media SET captions = ? WHERE id = ?', name, media.id);
  if (old && old !== name) await storage.remove(old);
  return null;
}

async function deleteMediaFiles(m) {
  await Promise.all([m.filename, m.thumb, m.captions].map((f) => storage.remove(f)));
}

module.exports = { upload, saveUpload, saveDirectUpload, directUploadRules, deleteMediaFiles, captionUpload, saveCaptions, toWebVtt };
