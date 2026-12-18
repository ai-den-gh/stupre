/* Homepage editor: drag stories into slots, reorder section rows, set the banner. */
(function () {
  const { layout, stories, sections } = JSON.parse(document.getElementById('hp-data').textContent);
  const csrf = document.querySelector('meta[name=csrf]').content;
  const state = document.getElementById('hp-state');
  let picked = null; // story chosen by click (keyboard/mouse alternative to dragging)
  const top = [0, 1, 2, 3].map((i) => layout.top[i] || null);
  let lead = layout.lead || null;

  const card = (id, removable) => {
    const s = stories[id];
    if (!s) return h('div', { class: 'slot-empty' }, 'Story no longer published');
    return h('div', { class: 'slot-card', draggable: 'true', ondragstart: (e) => e.dataTransfer.setData('text/plain', String(s.id)) },
      s.thumb ? h('img', { src: s.thumb, alt: '' }) : null,
      h('div', {}, h('div', { class: 'small muted' }, s.section || ''), h('strong', {}, s.title)),
      removable ? h('button', { type: 'button', class: 'slot-x', title: 'Clear slot', onclick: removable }, '×') : null);
  };

  function drawSlots() {
    document.querySelectorAll('.slot').forEach((slot) => {
      const isLead = slot.dataset.slot === 'lead';
      const i = +slot.dataset.i;
      const id = isLead ? lead : top[i];
      const label = isLead ? 'Lead story' : `Top story ${i + 2}`;
      slot.replaceChildren(h('div', { class: 'slot-label' }, label),
        id ? card(id, () => { if (isLead) lead = null; else top[i] = null; changed(); }) : h('div', { class: 'slot-empty' }, picked ? 'Click to place the selected story' : 'Drop a story here'));
      slot.classList.toggle('pickable', !!picked);
      slot.setAttribute('aria-label', `${label}: ${id && stories[id] ? stories[id].title : 'empty'}${picked ? '. Press Enter to place the selected story here' : ''}`);
    });
  }
  function place(slot, id) {
    id = +id;
    if (!stories[id]) return;
    // A story can only be in one slot.
    if (lead === id) lead = null;
    top.forEach((t, j) => { if (t === id) top[j] = null; });
    if (slot.dataset.slot === 'lead') lead = id; else top[+slot.dataset.i] = id;
    picked = null;
    document.querySelectorAll('.hp-results li').forEach((li) => li.classList.remove('on'));
    changed();
  }
  document.querySelectorAll('.slot').forEach((slot) => {
    slot.addEventListener('dragover', (e) => { e.preventDefault(); slot.classList.add('over'); });
    slot.addEventListener('dragleave', () => slot.classList.remove('over'));
    slot.addEventListener('drop', (e) => { e.preventDefault(); slot.classList.remove('over'); place(slot, e.dataTransfer.getData('text/plain')); });
    slot.addEventListener('click', (e) => { if (picked && !e.target.closest('.slot-x')) place(slot, picked); });
    // Keyboard: Tab to a slot, Enter or Space places the story chosen on the right.
    slot.tabIndex = 0;
    slot.setAttribute('role', 'group');
    slot.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === slot && picked) { e.preventDefault(); place(slot, picked); }
    });
  });

  // Search published stories
  const q = document.getElementById('hp-q'), results = document.getElementById('hp-results');
  async function search() {
    const r = await fetch('/admin/api/stories?q=' + encodeURIComponent(q.value));
    const list = await r.json();
    results.replaceChildren(...list.map((s) => {
      stories[s.id] = s;
      const li = h('li', { draggable: 'true', tabindex: '0', ondragstart: (e) => e.dataTransfer.setData('text/plain', String(s.id)) },
        s.thumb ? h('img', { src: s.thumb, alt: '' }) : h('span', { class: 'no-thumb' }),
        h('div', {}, h('strong', {}, s.title), h('div', { class: 'small muted' }, `${s.section || ''} · ${s.date}`)));
      const pick = () => { picked = picked === s.id ? null : s.id; results.querySelectorAll('li').forEach((x) => x.classList.toggle('on', x === li && !!picked)); drawSlots(); };
      li.addEventListener('click', pick);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      return li;
    }));
    if (!list.length) results.append(h('li', { class: 'muted' }, 'No published stories match.'));
  }
  q.addEventListener('input', () => { clearTimeout(q._t); q._t = setTimeout(search, 250); });
  search();

  // Section rows: drag to reorder, tick to hide.
  const rowsEl = document.getElementById('hp-rows');
  const nameOf = (id) => (sections.find((s) => s.id === id) || {}).name || 'Section';
  let dragRow = null;
  function drawRows() {
    rowsEl.replaceChildren(...layout.rows.map((r, i) => {
      const li = h('li', { class: 'hp-row' + (r.hidden ? ' hidden-row' : ''), draggable: 'true' },
        h('span', { class: 'grip', 'aria-hidden': 'true' }, '⋮⋮'), h('strong', {}, nameOf(r.section_id)),
        h('span', { class: 'row-ph' }, '[card] [card] [card]'),
        h('button', { type: 'button', class: 'linklike small', title: 'Move up', onclick: () => move(i, -1) }, '↑'),
        h('button', { type: 'button', class: 'linklike small', title: 'Move down', onclick: () => move(i, 1) }, '↓'),
        h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: r.hidden, onchange: (e) => { r.hidden = e.target.checked; changed(); drawRows(); } }), ' Hide'));
      li.addEventListener('dragstart', () => { dragRow = i; li.classList.add('dragging'); });
      li.addEventListener('dragend', () => li.classList.remove('dragging'));
      li.addEventListener('dragover', (e) => e.preventDefault());
      li.addEventListener('drop', (e) => { e.preventDefault(); if (dragRow === null || dragRow === i) return; const [m] = layout.rows.splice(dragRow, 1); layout.rows.splice(i, 0, m); dragRow = null; changed(); drawRows(); });
      return li;
    }));
  }
  function move(i, d) { const j = i + d; if (j < 0 || j >= layout.rows.length) return; [layout.rows[i], layout.rows[j]] = [layout.rows[j], layout.rows[i]]; changed(); drawRows(); }

  function changed() { state.textContent = 'Unsaved layout changes'; drawSlots(); }
  document.querySelectorAll('.hp-banner input').forEach((i) => i.addEventListener('input', () => { state.textContent = 'Unsaved layout changes'; }));

  async function send(action) {
    if (action === 'publish' && !confirm('Publish this layout to the live homepage?')) return;
    if (action === 'discard' && !confirm('Throw away your draft and go back to the live layout?')) return;
    const body = {
      action,
      layout: {
        lead, top: top.filter(Boolean), rows: layout.rows,
        banner: { text: v('b-text'), link: v('b-link'), color: v('b-color'), expires_local: v('b-exp') },
      },
    };
    const r = await fetch('/admin/homepage', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(body) });
    if (!r.ok) return (state.textContent = 'Couldn’t save. Try again.');
    if (action === 'discard') return location.reload();
    state.textContent = action === 'publish' ? 'Published to the live homepage.' : 'Draft saved. Not live yet.';
  }
  const v = (id) => document.getElementById(id).value;
  document.getElementById('hp-save').onclick = () => send('save');
  document.getElementById('hp-publish').onclick = () => send('publish');
  document.getElementById('hp-discard').onclick = () => send('discard');

  drawSlots(); drawRows();
})();
