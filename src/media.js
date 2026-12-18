const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const sharp = require('sharp');
const { run, get, UPLOAD_DIR } = require('./db');

const MAX_MB = parseInt(process.env.MAX_UPLOAD_MB || '200', 10);
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, 'tmp-' + crypto.randomBytes(8).toString('hex')),
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^(image\/(jpeg|png|webp|gif|avif)|video\/(mp4|webm|quicktime)|application\/pdf)$/.test(file.mimetype)),
});

function stamp() {
  const d = new Date();
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}-${crypto.randomBytes(5).toString('hex')}`;
}

// Turn an uploaded temp file into a media row. Images are resized (max 2000 px) and compressed to WebP, with a 640 px thumbnail.
async function saveUpload(file, fields, userId) {
  const base = stamp();
  let filename, thumb = null, type, mime = file.mimetype, width = null, height = null, size;
  const tmp = file.path;
  try {
    if (file.mimetype.startsWith('image/') && file.mimetype !== 'image/gif') {
      type = 'image';
      filename = base + '.webp';
      const info = await sharp(tmp).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(path.join(UPLOAD_DIR, filename));
      width = info.width; height = info.height; size = info.size; mime = 'image/webp';
      thumb = base + '-640.webp';
      await sharp(tmp).rotate().resize({ width: 640, withoutEnlargement: true }).webp({ quality: 78 }).toFile(path.join(UPLOAD_DIR, thumb));
      fs.unlinkSync(tmp);
    } else {
      type = file.mimetype.startsWith('image/') ? 'image' : file.mimetype.startsWith('video/') ? 'video' : 'pdf';
      const ext = { 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'application/pdf': '.pdf' }[file.mimetype] || '';
      filename = base + ext;
      fs.renameSync(tmp, path.join(UPLOAD_DIR, filename));
      size = file.size;
      if (type === 'image') { const m = await sharp(path.join(UPLOAD_DIR, filename)).metadata(); width = m.width; height = m.height; }
    }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw new Error(`Could not process ${file.originalname}: ${e.message}`);
  }
  const r = run(`INSERT INTO media (filename, thumb, original_name, type, mime, width, height, size, alt, caption, credit_person_id, credit_text, uploaded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  filename, thumb, file.originalname, type, mime, width, height, size,
  String(fields.alt || '').trim(), String(fields.caption || '').trim(),
  parseInt(fields.credit_person_id, 10) || null, String(fields.credit_text || '').trim(), userId);
  return get('SELECT * FROM media WHERE id = ?', r.lastInsertRowid);
}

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
function saveCaptions(media, file) {
  if (!file) return 'Choose a caption file (.vtt or .srt).';
  const vtt = toWebVtt(file.buffer.toString('utf8'));
  if (!vtt || !/-->/.test(vtt)) return 'That file doesn’t look like captions. Use a WebVTT (.vtt) or SubRip (.srt) file.';
  const name = media.filename.replace(/\.[^.]+$/, '') + '.vtt';
  fs.writeFileSync(path.join(UPLOAD_DIR, name), vtt);
  run('UPDATE media SET captions = ? WHERE id = ?', name, media.id);
  return null;
}

function deleteMediaFiles(m) {
  for (const f of [m.filename, m.thumb, m.captions]) if (f) { try { fs.unlinkSync(path.join(UPLOAD_DIR, f)); } catch {} }
}

module.exports = { upload, saveUpload, deleteMediaFiles, captionUpload, saveCaptions, toWebVtt };
