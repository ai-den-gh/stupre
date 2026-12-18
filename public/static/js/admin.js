/* Admin-wide behaviour. Buttons or forms with data-confirm ask before submitting. */
document.addEventListener('submit', function (e) {
  const btn = e.submitter;
  const msg = (btn && btn.dataset.confirm) || e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
}, true);
