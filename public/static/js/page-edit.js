/* Fixed-page editor: same blocks as stories. */
(function () {
  const data = JSON.parse(document.getElementById('page-data').textContent);
  const ed = BlockEditor(document.getElementById('block-editor'), { blocks: data.blocks, media: data.media });
  document.getElementById('page-form').addEventListener('submit', function () { document.getElementById('body-input').value = JSON.stringify(ed.serialize()); });
})();
