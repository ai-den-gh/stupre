// Where uploaded files are kept. Locally (and on Docker or Render) they go in DATA_DIR/uploads and are
// served at /uploads/<name>. On Vercel, whose disk isn't kept, set BLOB_READ_WRITE_TOKEN and they go
// to Vercel Blob instead; the stored "name" is then the file's full https URL.
const fs = require('node:fs');
const path = require('node:path');
const { UPLOAD_DIR } = require('./db');

const BLOB = !!process.env.BLOB_READ_WRITE_TOKEN;

// Save a Buffer under `name`. Returns what to store in the database.
async function put(name, data, contentType) {
  if (!BLOB && process.env.VERCEL) throw new Error('Uploads on Vercel need a Blob store. In the Vercel project, open Storage, create a Blob store, connect it to this project, and redeploy.');
  if (BLOB) {
    const { put: blobPut } = require('@vercel/blob');
    const r = await blobPut('uploads/' + name, data, { access: 'public', contentType, addRandomSuffix: false, allowOverwrite: true });
    return r.url;
  }
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, name), data);
  return name;
}

// Delete a stored file (a local name or a Blob URL). Never throws.
async function remove(stored) {
  if (!stored) return;
  try {
    if (/^https?:\/\//.test(stored)) { if (BLOB) await require('@vercel/blob').del(stored); }
    else fs.unlinkSync(path.join(UPLOAD_DIR, path.basename(stored)));
  } catch (e) { if (e.code !== 'ENOENT') console.warn('Could not delete', stored, e.message); }
}

// Read a stored file back (for backups and exports).
async function read(stored) {
  if (/^https?:\/\//.test(stored)) { const r = await fetch(stored); if (!r.ok) throw new Error(`${r.status} for ${stored}`); return Buffer.from(await r.arrayBuffer()); }
  return fs.readFileSync(path.join(UPLOAD_DIR, path.basename(stored)));
}

// Only accept direct-to-Blob uploads that landed in our own store's uploads/ folder.
// The store's ID is part of the token (vercel_blob_rw_<store>_<secret>) and of every file address
// (https://<store>.public.blob.vercel-storage.com/...), so files from other people's stores are refused.
const STORE_ID = (/^vercel_blob_rw_([a-z0-9]+)_/i.exec(process.env.BLOB_READ_WRITE_TOKEN || '') || [])[1];

function isOurBlobUrl(url) {
  try {
    const u = new URL(url);
    if (!BLOB || u.protocol !== 'https:' || !u.pathname.startsWith('/uploads/')) return false;
    if (!/\.public\.blob\.vercel-storage\.com$/.test(u.hostname)) return false;
    return !STORE_ID || u.hostname.startsWith(STORE_ID.toLowerCase() + '.');
  } catch { return false; }
}

module.exports = { BLOB, put, remove, read, isOurBlobUrl };
