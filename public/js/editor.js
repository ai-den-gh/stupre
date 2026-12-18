/* Story editor page: autosave every 10 seconds, preview, authors, featured image, comments. */
(function () {
  const E = window.EDITOR;
  const form = document.getElementById('story-form');
  const bodyInput = document.getElementById('body-input');
  const state = document.getElementById('save-state');
  const csrf = document.querySelector('meta[name=csrf]').content;
  let dirty = false, saving = false, submitting = false, conflicted = false;

  const editor = BlockEditor(document.getElementById('block-editor'), {
    blocks: E.blocks, media: E.media, readOnly: E.readOnly, people: E.people,
    onChange: () => markDirty(),
    onComment: (blockId, text) => setTarget(blockId, text),
  });
  const sync = () => { bodyInput.value = JSON.stringify(editor.serialize()); };
  sync();

  function markDirty() { if (E.readOnly) return; dirty = true; state.textContent = 'Unsaved changes'; }
  form.addEventListener('input', (e) => { if (e.target.closest('.editor-main, .editor-side') && !e.target.closest('#comment-text, [name=correction], [name=note]')) markDirty(); });
  form.addEventListener('change', (e) => { if (!e.target.closest('#author-add, [name=publish_at]')) markDirty(); });

  // Headline and dek grow with their text.
  for (const ta of form.querySelectorAll('.hed-input, .dek-input')) {
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.addEventListener('input', fit); fit();
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  }

  async function autosave() {
    if (!dirty || saving || E.readOnly || conflicted) return true;
    saving = true; sync();
    const fd = new FormData(form);
    fd.delete('action');
    state.textContent = 'Saving…';
    try {
      const r = await fetch(`/admin/stories/${E.storyId}/autosave`, { method: 'POST', body: new URLSearchParams(fd), headers: { 'x-csrf-token': csrf } });
      const j = await r.json();
      if (r.status === 409) { showConflict(j.conflict); return false; }
      if (!r.ok) throw new Error(j.error || 'Save failed');
      if (j.content_at) document.getElementById('base-content').value = j.content_at;
      dirty = false;
      const t = new Date(j.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      state.textContent = j.held ? `Edits kept as a draft at ${t}. Click “Update live story” to make them live.` : `Saved ${t}`;
      return true;
    } catch (e) {
      state.textContent = 'Couldn’t autosave. Check your connection.';
      return false;
    } finally { saving = false; }
  }
  setInterval(autosave, 10000);

  // Someone else saved this story while it was open here: stop autosaving and say what happened.
  function showConflict(who) {
    conflicted = true;
    state.textContent = 'Autosave stopped';
    if (document.getElementById('conflict-note')) return;
    const note = h('p', { class: 'flash error', id: 'conflict-note', role: 'alert' },
      `${who} saved changes to this story while you had it open, so autosave stopped to avoid overwriting them. Your latest version is kept in `,
      h('a', { href: `/admin/stories/${E.storyId}/revisions`, target: '_blank' }, 'Revision history'), '. ',
      h('a', { href: location.pathname }, 'Reload to see their version'), '.');
    document.querySelector('.editor-top').after(note);
  }

  document.getElementById('preview-btn').onclick = async () => {
    const w = window.open('about:blank', '_blank');
    if (!E.live) await autosave();
    else if (dirty) alert('This story is live. The preview shows the live version until you click “Update live story”.');
    w.location = `/admin/stories/${E.storyId}/preview`;
  };

  form.addEventListener('submit', (e) => {
    const btn = e.submitter;
    if (btn && btn.dataset.confirm && !confirm(btn.dataset.confirm)) { e.preventDefault(); return; }
    sync(); submitting = true;
  });
  window.addEventListener('beforeunload', (e) => { if (dirty && !submitting) { e.preventDefault(); e.returnValue = ''; } });

  // Opinion role field only matters for opinion pieces.
  const op = form.querySelector('[name=is_opinion]'), sectionSel = form.querySelector('[name=section_id]');
  const opToggle = () => {
    const isOpSection = sectionSel.selectedOptions[0] && /opinion/i.test(sectionSel.selectedOptions[0].textContent);
    if (isOpSection) op.checked = true;
    form.querySelector('.opinion-only').hidden = !op.checked;
  };
  op.addEventListener('change', opToggle); sectionSel.addEventListener('change', opToggle); opToggle();

  // Authors
  const authors = document.getElementById('authors');
  const addSel = document.getElementById('author-add');
  authors.addEventListener('click', (e) => { if (e.target.matches('button')) { e.target.closest('.chip').remove(); markDirty(); } });
  if (addSel) addSel.onchange = () => {
    const id = addSel.value; if (!id) return;
    if (!authors.querySelector(`[data-id="${id}"]`)) {
      const name = addSel.selectedOptions[0].textContent;
      authors.append(h('span', { class: 'chip', 'data-id': id }, name, h('input', { type: 'hidden', name: 'authors[]', value: id }), h('button', { type: 'button', 'aria-label': 'Remove ' + name }, '×')));
      markDirty();
    }
    addSel.value = '';
  };

  // Featured image
  const fInput = document.getElementById('featured-input'), fPrev = document.getElementById('featured-preview');
  const drawFeatured = () => {
    const m = editor.mediaIndex[fInput.value];
    fPrev.replaceChildren(m ? h('img', { src: m.thumb, alt: m.alt }) : h('div', { class: 'b-empty' }, 'None. Cards and the lead slot look best with a photo.'));
  };
  drawFeatured();
  const fPick = document.getElementById('featured-pick');
  if (fPick) {
    fPick.onclick = async () => { const m = await pickMedia({ type: 'image', people: E.people }); if (m) { editor.mediaIndex[m.id] = m; fInput.value = m.id; drawFeatured(); markDirty(); } };
    document.getElementById('featured-clear').onclick = () => { fInput.value = ''; drawFeatured(); markDirty(); };
  }

  // Editor comments
  let target = null;
  const box = document.getElementById('comments'), text = document.getElementById('comment-text'), tgt = document.getElementById('comment-target');
  function setTarget(blockId, quote) {
    target = { block_id: blockId, quote: (quote || '').slice(0, 120) };
    tgt.replaceChildren('On: “' + target.quote + (quote.length > 120 ? '…' : '') + '” ', h('button', { type: 'button', class: 'linklike', onclick: () => { target = null; tgt.textContent = ''; } }, '(clear)'));
    text.focus();
  }
  function drawComments(list) {
    editor.markCommented(list.filter((c) => !c.resolved && c.block_id).map((c) => c.block_id));
    box.replaceChildren(...list.map((c) => h('div', { class: 'comment' + (c.resolved ? ' resolved' : '') },
      h('div', { class: 'small' }, h('strong', {}, c.who || 'Someone'), ' ', h('span', { class: 'muted' }, new Date(c.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))),
      c.quote ? h('button', { type: 'button', class: 'comment-quote linklike', onclick: () => editor.highlight(c.block_id) }, '“' + c.quote + '”') : null,
      h('div', {}, c.text),
      h('button', { type: 'button', class: 'linklike small', onclick: () => post(`/admin/stories/${E.storyId}/comments/${c.id}/resolve`, {}) }, c.resolved ? 'Reopen' : 'Resolve'))));
    if (!list.length) box.append(h('p', { class: 'small muted' }, 'No comments.'));
  }
  async function post(url, data) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(data) });
    const j = await r.json();
    if (j.comments) drawComments(j.comments);
  }
  document.getElementById('comment-add').onclick = async () => {
    if (!text.value.trim()) return;
    await post(`/admin/stories/${E.storyId}/comments`, { text: text.value, ...(target || {}) });
    text.value = ''; target = null; tgt.textContent = '';
  };
  drawComments(E.comments);
})();
