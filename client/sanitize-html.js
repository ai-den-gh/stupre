// Source for vendor/sanitize-html.js (build with `npm run build:vendor`).
// sanitize-html loads htmlparser2, which now ships only as an ES module; Vercel's runtime can't
// require() those, so both are bundled into one CommonJS file.
module.exports = require('sanitize-html');
