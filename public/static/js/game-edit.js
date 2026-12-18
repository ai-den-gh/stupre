// Quiz editor: hide unused question boxes behind a "show more" button.
(function () {
  var extra = document.querySelectorAll('.quiz-extra');
  var btn = document.getElementById('more-questions');
  if (!extra.length || !btn) return;
  extra.forEach(function (f) { f.hidden = true; });
  btn.hidden = false;
  btn.addEventListener('click', function () {
    var next = document.querySelector('.quiz-extra[hidden]');
    if (next) { next.hidden = false; var i = next.querySelector('input'); if (i) i.focus(); }
    if (!document.querySelector('.quiz-extra[hidden]')) btn.hidden = true;
  });
})();
