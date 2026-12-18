/* Public site: copy-link button on articles. */
document.addEventListener('click', function (e) {
  const b = e.target.closest('[data-copy-link]');
  if (!b) return;
  navigator.clipboard.writeText(location.href).then(function () { b.textContent = 'Copied!'; });
});
