/* Dark mode. Runs before the page is drawn (no flash of the wrong theme). The reader's choice is
   remembered in this browser; until they choose, the device's light/dark setting is followed. */
(function () {
  var root = document.documentElement;
  var saved = null;
  try { saved = localStorage.getItem('theme'); } catch (e) { /* storage blocked: follow the device */ }
  var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  root.setAttribute('data-theme', saved || (prefersDark ? 'dark' : 'light'));

  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('theme-toggle');
    if (!btn) return;
    var sync = function () { btn.setAttribute('aria-pressed', String(root.getAttribute('data-theme') === 'dark')); };
    sync();
    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) { /* not remembered, still switched */ }
      sync();
    });
  });
})();
