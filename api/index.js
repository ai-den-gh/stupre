// Vercel entry point: every request that isn't a static file is handled by the Express app.
// (Locally, Docker and Render run src/server.js directly.)
// Always production here, so the sign-in page never lists accounts and no demo admin is created.
process.env.NODE_ENV = 'production';
module.exports = require('../src/server');
