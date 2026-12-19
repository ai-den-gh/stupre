/* Reactions and polls without a page reload. Without JavaScript, the forms still work (the page
   reloads and jumps back to the box). */
(function () {
  async function send(form, extra) {
    const body = new URLSearchParams(new FormData(form));
    if (extra) body.set(extra.name, extra.value);
    const r = await fetch(form.action, { method: 'POST', body, headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.html) throw new Error(data.error || 'Something went wrong. Try again.');
    return data.html;
  }
  function swap(oldEl, html) {
    const t = document.createElement('template'); t.innerHTML = html.trim();
    const el = t.content.firstElementChild; oldEl.replaceWith(el); return el;
  }
  document.addEventListener('submit', async function (e) {
    const form = e.target;
    const isReaction = form.classList.contains('reaction-form');
    if (!isReaction && !form.classList.contains('poll-form')) return;
    e.preventDefault();
    const box = form.closest(isReaction ? '.reactions' : '.poll');
    const btn = e.submitter;
    try {
      const html = await send(form, isReaction && btn ? { name: btn.name, value: btn.value } : null);
      const el = swap(box, html);
      if (isReaction && btn) {
        const again = el.querySelector('button[value="' + btn.value + '"]');
        if (again) { again.focus(); if (again.classList.contains('on')) again.classList.add('pop'); }
      } else {
        const results = el.querySelector('.poll-results');
        if (results) { results.setAttribute('tabindex', '-1'); results.focus(); }
      }
    } catch (err) {
      let note = box.querySelector('.engage-error');
      if (!note) { note = document.createElement('p'); note.className = 'engage-error error'; note.setAttribute('role', 'alert'); box.appendChild(note); }
      note.textContent = err.message;
    }
  });
})();
