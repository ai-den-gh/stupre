/* Block editor for story bodies and fixed pages, plus the shared media picker.
   Blocks: paragraph, heading, image, quote, embed, gallery. Stored as JSON. */
(function () {
  const csrf = document.querySelector('meta[name=csrf]').content;
  const uid = () => Math.random().toString(36).slice(2, 10);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, ''); else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : document.createTextNode(k));
    return el;
  };
  window.h = h;

  // ---------- Media picker (modal) ----------
  function pickMedia({ type = 'image', multiple = false, people = [] } = {}) {
    return new Promise((resolve) => {
      const chosen = new Map();
      const grid = h('div', { class: 'picker-grid' });
      const search = h('input', { type: 'search', placeholder: 'Search alt text, captions, file names', 'aria-label': 'Search media' });
      const status = h('p', { class: 'small muted' });
      const close = (val) => { overlay.remove(); document.removeEventListener('keydown', onKey); resolve(val); };
      const onKey = (e) => { if (e.key === 'Escape') close(null); };
      const load = async () => {
        const r = await fetch(`/admin/api/media?type=${type}&q=${encodeURIComponent(search.value)}`);
        const items = await r.json();
        grid.replaceChildren(...items.map(tile));
        if (!items.length) grid.append(h('p', { class: 'muted' }, 'Nothing here yet. Upload a file below.'));
      };
      const tile = (m) => {
        const t = h('button', { type: 'button', class: 'picker-tile' + (chosen.has(m.id) ? ' on' : ''), title: m.alt || m.name },
          m.type === 'image' ? h('img', { src: m.thumb, alt: m.alt }) : h('span', { class: 'file-tile' }, m.type.toUpperCase(), h('small', {}, m.name)));
        t.onclick = () => {
          if (!multiple) return close(m);
          if (chosen.has(m.id)) chosen.delete(m.id); else chosen.set(m.id, m);
          t.classList.toggle('on');
          done.textContent = `Insert ${chosen.size} selected`;
        };
        return t;
      };
      // Upload form inside the picker. Alt text is required for images.
      const file = h('input', { type: 'file', accept: type === 'image' ? 'image/*' : type === 'video' ? 'video/*' : '.pdf,application/pdf', required: true });
      const alt = h('input', { placeholder: 'Alt text: describe the image (required)' });
      const caption = h('input', { placeholder: 'Caption' });
      const credit = h('select', { 'aria-label': 'Photo credit' }, h('option', { value: '' }, 'Photo credit (staff)…'), ...people.map((p) => h('option', { value: p.id }, p.name)));
      const creditText = h('input', { placeholder: 'or credit someone else' });
      const up = h('button', { type: 'button', class: 'btn btn-primary btn-small' }, 'Upload');
      up.onclick = async () => {
        if (!file.files[0]) return (status.textContent = 'Choose a file first.');
        if (type === 'image' && !alt.value.trim()) { status.textContent = 'Alt text is required.'; alt.focus(); return; }
        const fd = new FormData();
        fd.append('alt', alt.value); fd.append('caption', caption.value);
        fd.append('credit_person_id', credit.value); fd.append('credit_text', creditText.value);
        up.disabled = true; status.textContent = 'Uploading…';
        let r, m;
        try {
          // On Vercel, uploads.js shrinks photos and sends videos/PDFs straight to file storage.
          const p = window.prepareUpload ? await window.prepareUpload(file.files[0]) : { file: file.files[0] };
          if (p.file) fd.append('file', p.file); else fd.append('file__direct', p.direct);
          r = await fetch('/admin/api/media', { method: 'POST', body: fd, headers: { 'x-csrf-token': csrf } });
          m = await r.json();
        } catch (err) {
          up.disabled = false;
          return (status.textContent = 'Upload failed: ' + (err.message || err));
        }
        up.disabled = false;
        if (!r.ok) return (status.textContent = m.error || 'Upload failed.');
        status.textContent = 'Uploaded.';
        if (!multiple) return close(m);
        chosen.set(m.id, m); file.value = ''; alt.value = ''; caption.value = ''; load();
        done.textContent = `Insert ${chosen.size} selected`;
      };
      const done = h('button', { type: 'button', class: 'btn btn-primary' }, 'Insert selected');
      done.onclick = () => close([...chosen.values()]);
      search.oninput = () => { clearTimeout(search._t); search._t = setTimeout(load, 250); };
      const overlay = h('div', { class: 'modal-overlay', onclick: (e) => e.target === overlay && close(null) },
        h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose media' },
          h('div', { class: 'modal-head' }, h('h2', {}, multiple ? 'Choose images' : `Choose ${type === 'image' ? 'an image' : 'a file'}`), h('button', { type: 'button', class: 'linklike', onclick: () => close(null) }, 'Close ✕')),
          search, grid,
          h('fieldset', { class: 'picker-upload' }, h('legend', {}, 'Upload new'), file, type === 'image' ? alt : null, caption, type !== 'pdf' ? credit : null, type !== 'pdf' ? creditText : null, up, status),
          multiple ? h('div', { class: 'modal-foot' }, done) : null));
      document.body.append(overlay);
      document.addEventListener('keydown', onKey);
      search.focus();
      load();
    });
  }
  window.pickMedia = pickMedia;

  // ---------- Block editor ----------
  window.BlockEditor = function (root, { blocks = [], media = {}, readOnly = false, people = [], onChange = () => {}, onComment = null } = {}) {
    const mediaIndex = { ...media };
    let lastFocused = null;
    const list = h('div', { class: 'blocks' });
    const changed = () => onChange(serialize());

    // Toolbar: formatting plus inserting blocks after the current one.
    const fmt = (cmd) => h('button', { type: 'button', class: 'tb', title: cmd, onmousedown: (e) => { e.preventDefault(); document.execCommand(cmd); changed(); } }, cmd === 'bold' ? h('b', {}, 'B') : h('i', {}, 'I'));
    const linkBtn = h('button', { type: 'button', class: 'tb', title: 'Link', onmousedown: (e) => {
      e.preventDefault();
      const url = prompt('Link address (https://…)');
      if (url && /^(https?:\/\/|mailto:)/.test(url)) document.execCommand('createLink', false, url);
      else if (url === '') document.execCommand('unlink');
      changed();
    } }, '🔗');
    const ins = (label, type) => h('button', { type: 'button', class: 'tb tb-text', onclick: () => insertAfter(lastFocused, newBlock(type), true) }, label);
    const toolbar = h('div', { class: 'block-toolbar' }, fmt('bold'), fmt('italic'), linkBtn, h('span', { class: 'tb-sep' }),
      ins('+ Paragraph', 'paragraph'), ins('+ Heading', 'heading'), ins('+ Image', 'image'), ins('+ Pull quote', 'quote'), ins('+ Embed', 'embed'), ins('+ Gallery', 'gallery'));
    if (!readOnly) root.append(toolbar);
    root.append(list);

    function newBlock(type) {
      const b = { id: uid(), type };
      if (type === 'paragraph') b.html = '';
      if (type === 'heading') { b.text = ''; b.level = 2; }
      if (type === 'gallery') b.media_ids = [];
      return b;
    }

    function controls(el, b) {
      if (readOnly) return null;
      const up = h('button', { type: 'button', title: 'Move up', onclick: () => { if (el.previousSibling) { list.insertBefore(el, el.previousSibling); changed(); } } }, '↑');
      const down = h('button', { type: 'button', title: 'Move down', onclick: () => { if (el.nextSibling) { list.insertBefore(el.nextSibling, el); changed(); } } }, '↓');
      const del = h('button', { type: 'button', title: 'Delete block', onclick: () => { el.remove(); if (!list.children.length) insertAfter(null, newBlock('paragraph')); changed(); } }, '✕');
      const com = onComment ? h('button', { type: 'button', title: 'Comment on this block', onclick: () => onComment(b.id, textOf(el)) }, '💬') : null;
      return h('div', { class: 'block-controls' }, com, up, down, del);
    }
    function textOf(el) { return (el.querySelector('[contenteditable], input, textarea') || {}).innerText || (el.querySelector('input,textarea') || {}).value || ''; }

    function render(b) {
      const el = h('div', { class: `block block-${b.type}`, 'data-id': b.id, 'data-type': b.type });
      el.addEventListener('focusin', () => { lastFocused = el; });
      let body;
      switch (b.type) {
        case 'paragraph': {
          body = h('div', { class: 'b-p', contenteditable: readOnly ? 'false' : 'true', 'data-placeholder': 'Write…', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Paragraph' });
          body.innerHTML = b.html || '';
          body.addEventListener('input', changed);
          body.addEventListener('keydown', (e) => onParaKey(e, el, body));
          body.addEventListener('paste', (e) => onPaste(e, el));
          break;
        }
        case 'heading': {
          const lvl = h('select', { disabled: readOnly, onchange: changed, 'aria-label': 'Heading level' }, h('option', { value: '2' }, 'H2'), h('option', { value: '3' }, 'H3'));
          lvl.value = String(b.level || 2);
          const inp = h('input', { class: 'b-h', value: b.text || '', placeholder: 'Subheading', 'aria-label': 'Subheading', readonly: readOnly, oninput: changed });
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); insertAfter(el, newBlock('paragraph'), true); } });
          body = h('div', { class: 'b-row' }, lvl, inp);
          break;
        }
        case 'image': {
          el.dataset.media = b.media_id || '';
          const img = h('div', { class: 'b-img' });
          const cap = h('input', { class: 'b-cap', value: b.caption || '', placeholder: 'Caption (leave empty to use the one from the media library)', readonly: readOnly, oninput: changed });
          const draw = () => {
            const m = mediaIndex[el.dataset.media];
            img.replaceChildren(m ? h('img', { src: m.url, alt: m.alt }) : h('div', { class: 'b-empty' }, 'No image chosen'));
            if (m && m.credit) img.append(h('div', { class: 'small muted' }, 'Credit: ' + m.credit));
          };
          const pick = h('button', { type: 'button', class: 'btn btn-small', onclick: async () => {
            const m = await pickMedia({ type: 'image', people });
            if (m) { mediaIndex[m.id] = m; el.dataset.media = m.id; draw(); changed(); }
          } }, 'Choose image');
          draw();
          body = h('div', {}, img, readOnly ? null : pick, cap);
          if (!b.media_id && !readOnly) setTimeout(() => pick.click(), 0);
          break;
        }
        case 'quote':
          body = h('div', {}, h('textarea', { class: 'b-quote', rows: 2, placeholder: 'Pull quote', readonly: readOnly, oninput: changed }, b.text || ''),
            h('input', { class: 'b-cite', value: b.cite || '', placeholder: 'Who said it (optional)', readonly: readOnly, oninput: changed }));
          break;
        case 'embed': {
          const inp = h('input', { class: 'b-url', value: b.url || '', placeholder: 'Paste a YouTube, Instagram, X or Google Maps embed link', readonly: readOnly, oninput: () => { hint(); changed(); } });
          const note = h('div', { class: 'small muted' });
          const hint = () => {
            const v = inp.value;
            note.textContent = /youtu/.test(v) ? 'YouTube video' : /instagram\.com/.test(v) ? 'Instagram post' : /(x|twitter)\.com/.test(v) ? 'Post on X' : /google\.[^/]+\/maps\/embed/.test(v) ? 'Google Map' : /google\.[^/]+\/maps/.test(v) ? 'For maps, use Share → Embed a map, and paste the link from src="…"' : v ? 'Will show as a plain link' : '';
          };
          hint();
          body = h('div', {}, inp, note);
          break;
        }
        case 'gallery': {
          el.dataset.media = (b.media_ids || []).join(',');
          const strip = h('div', { class: 'b-gallery' });
          const draw = () => {
            const ids = el.dataset.media ? el.dataset.media.split(',') : [];
            strip.replaceChildren(...ids.map((id) => {
              const m = mediaIndex[id];
              return h('div', { class: 'g-item' }, m ? h('img', { src: m.thumb, alt: m.alt }) : '?',
                readOnly ? null : h('button', { type: 'button', title: 'Remove', onclick: () => { el.dataset.media = ids.filter((x) => x !== id).join(','); draw(); changed(); } }, '×'));
            }));
            if (!ids.length) strip.append(h('div', { class: 'b-empty' }, 'No images yet'));
          };
          const add = h('button', { type: 'button', class: 'btn btn-small', onclick: async () => {
            const ms = await pickMedia({ type: 'image', multiple: true, people });
            if (ms && ms.length) {
              const ids = el.dataset.media ? el.dataset.media.split(',') : [];
              for (const m of ms) { mediaIndex[m.id] = m; if (!ids.includes(String(m.id))) ids.push(String(m.id)); }
              el.dataset.media = ids.join(','); draw(); changed();
            }
          } }, 'Add images');
          draw();
          body = h('div', {}, h('div', { class: 'small muted' }, 'Photo gallery'), strip, readOnly ? null : add);
          break;
        }
      }
      el.append(body);
      const c = controls(el, b);
      if (c) el.append(c);
      return el;
    }

    function insertAfter(ref, b, focus = false) {
      const el = render(b);
      if (ref && ref.parentNode === list) ref.after(el); else list.append(el);
      if (focus) focusBlock(el, true);
      changed();
      return el;
    }
    function focusBlock(el, atStart) {
      const t = el.querySelector('[contenteditable=true], input, textarea');
      if (!t) return;
      t.focus();
      if (t.isContentEditable) {
        const r = document.createRange(); r.selectNodeContents(t); r.collapse(!!atStart);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }
    }

    // Enter splits the paragraph; Backspace at the start of an empty paragraph removes it.
    function onParaKey(e, el, body) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const sel = getSelection();
        if (!sel.rangeCount) return;
        const r = sel.getRangeAt(0);
        r.deleteContents();
        const tail = document.createRange();
        tail.setStart(r.endContainer, r.endOffset);
        tail.setEnd(body, body.childNodes.length);
        const frag = tail.extractContents();
        const div = document.createElement('div'); div.append(frag);
        const nb = newBlock('paragraph'); nb.html = div.innerHTML.replace(/^(<br>)+$/, '');
        insertAfter(el, nb, true);
        focusBlock(el.nextSibling, true);
      } else if (e.key === 'Backspace' && body.innerText.trim() === '' && list.children.length > 1) {
        e.preventDefault();
        const prev = el.previousSibling;
        el.remove(); changed();
        if (prev) focusBlock(prev, false);
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && caretAtEdge(body, e.key === 'ArrowUp')) {
        const sib = e.key === 'ArrowUp' ? el.previousSibling : el.nextSibling;
        if (sib) { e.preventDefault(); focusBlock(sib, e.key === 'ArrowDown'); }
      }
    }
    function caretAtEdge(body, top) {
      const s = getSelection(); if (!s.rangeCount) return false;
      const r = s.getRangeAt(0).cloneRange(); const full = document.createRange(); full.selectNodeContents(body);
      if (top) { full.setEnd(r.startContainer, r.startOffset); } else { full.setStart(r.endContainer, r.endOffset); }
      return full.toString().length === 0;
    }

    // Paste as plain text; blank lines (or line breaks from Google Docs) become separate paragraphs.
    function onPaste(e, el) {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text/plain');
      const parts = text.replace(/\r/g, '').split(/\n+/).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) return;
      document.execCommand('insertText', false, parts[0]);
      let ref = el;
      for (const p of parts.slice(1)) { const nb = newBlock('paragraph'); nb.html = p.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); ref = insertAfter(ref, nb); }
      if (ref !== el) focusBlock(ref, false);
      changed();
    }

    function serialize() {
      return [...list.children].map((el) => {
        const id = el.dataset.id, type = el.dataset.type;
        switch (type) {
          case 'paragraph': return { id, type, html: el.querySelector('.b-p').innerHTML };
          case 'heading': return { id, type, level: +el.querySelector('select').value, text: el.querySelector('.b-h').value };
          case 'image': return { id, type, media_id: +el.dataset.media || null, caption: el.querySelector('.b-cap').value };
          case 'quote': return { id, type, text: el.querySelector('.b-quote').value, cite: el.querySelector('.b-cite').value };
          case 'embed': return { id, type, url: el.querySelector('.b-url').value.trim() };
          case 'gallery': return { id, type, media_ids: el.dataset.media ? el.dataset.media.split(',').map(Number) : [] };
        }
      }).filter(Boolean);
    }

    function highlight(blockId) {
      const el = list.querySelector(`[data-id="${CSS.escape(blockId)}"]`);
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('flash-block'); setTimeout(() => el.classList.remove('flash-block'), 1500); }
    }

    (blocks.length ? blocks : [newBlock('paragraph')]).forEach((b) => list.append(render(b)));
    return { serialize, highlight, mediaIndex, markCommented(ids) { list.querySelectorAll('.block').forEach((el) => el.classList.toggle('has-comment', ids.includes(el.dataset.id))); } };
  };
})();
