// Source for public/static/js/blob-upload.js (build with `npm run build:client`).
// Exposes window.BlobUpload.upload so admin pages can send big files straight to Vercel Blob.
import { upload } from '@vercel/blob/client';
window.BlobUpload = { upload };
