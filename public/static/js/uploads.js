/* Loaded only on Vercel, where a request over 4.5 MB is refused. Before a form with files is sent:
   - photos are shrunk in the browser to at most 2000 px (the server makes them 2000 px anyway);
   - videos and PDFs go straight to Blob storage, and the form sends only their address. */
(function () {
  const csrf = document.querySelector('meta[name="csrf"]').content;
  const SMALL = 3 * 1024 * 1024;
  const MEDIA = /^(image|video)\/|^application\/pdf$/;

  function safeName(n) {
    return String(n).toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(-80) || 'file';
  }

  async function shrinkImage(file) {
    if (file.size < SMALL) return file; // small enough already (keeps GIF animation too)
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const toBlob = (type) => new Promise((ok) => canvas.toBlob(ok, type, 0.9));
    let blob = await toBlob('image/webp');
    if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg'); // Safari can't make WebP
    const ext = blob.type === 'image/webp' ? '.webp' : '.jpg';
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + ext, { type: blob.type });
  }

  async function sendDirect(file) {
    const r = await window.BlobUpload.upload('uploads/' + Date.now() + '-' + safeName(file.name), file, {
      access: 'public', handleUploadUrl: '/admin/api/direct-upload', headers: { 'x-csrf-token': csrf }, contentType: file.type,
    });
    return JSON.stringify({ url: r.url, name: file.name, type: file.type, size: file.size });
  }

  // Used by the forms below and by the media picker in the story editor (blocks.js).
  // Resolves to { file } (send it as usual) or { direct } (send as "<field>__direct").
  window.prepareUpload = async function (file) {
    if (!MEDIA.test(file.type)) return { file };
    if (file.type.startsWith('image/')) return { file: await shrinkImage(file) };
    return { direct: await sendDirect(file) };
  };

  document.addEventListener('submit', async function (e) {
    const form = e.target;
    if (e.defaultPrevented || form.dataset.prepared || form.enctype !== 'multipart/form-data') return;
    const inputs = [...form.querySelectorAll('input[type=file]')].filter((i) => i.files.length && MEDIA.test(i.files[0].type));
    if (!inputs.length) return;
    e.preventDefault();
    const btn = e.submitter;
    const label = btn && btn.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Uploading…'; }
    try {
      for (const input of inputs) {
        const p = await window.prepareUpload(input.files[0]);
        if (p.file) {
          const dt = new DataTransfer(); dt.items.add(p.file); input.files = dt.files;
        } else {
          const hidden = Object.assign(document.createElement('input'), { type: 'hidden', name: input.name + '__direct', value: p.direct });
          form.append(hidden);
          input.disabled = true; // the file itself is already stored
        }
      }
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = label; }
      window.alert('The upload failed: ' + (err && err.message ? err.message : err) + '\nCheck your connection and try again.');
      return;
    }
    if (btn && btn.name) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: btn.name, value: btn.value }));
    form.dataset.prepared = '1';
    form.submit();
  });
})();
