// Vercel entry point: every request that isn't a static file is handled by the Express app.
// (Locally, Docker and Render run src/server.js directly.)
// Always production here, so the sign-in page never lists accounts and no demo admin is created.
process.env.NODE_ENV = 'production';
// A stray async error shouldn't take the whole function down for every visitor; log it instead.
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));

let app;
try {
  app = require('../src/server');
} catch (e) {
  // If the app can't even load, say why in the browser instead of Vercel's bare
  // FUNCTION_INVOCATION_FAILED page. Addresses and tokens are hidden.
  console.error('[startup] The app failed to load:', e);
  const msg = String((e && (e.code ? e.code + ': ' : '') + (e.message || '')) || e)
    .replace(/[a-z][\w+.-]*:\/\/\S+/gi, '[address]').replace(/eyJ[\w.-]+/g, '[token]').replace(/[&<>"]/g, '').slice(0, 400);
  app = (req, res) => {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(`<!DOCTYPE html><meta charset="utf-8"><title>Site failed to start</title><body style="font:16px/1.5 system-ui;max-width:640px;margin:60px auto;padding:0 20px">
<h1 style="font-size:24px">The site failed to start</h1><p>The error was:</p><pre style="white-space:pre-wrap;background:#f4f4f4;padding:12px">${msg}</pre>
<p>Check the project's settings under Storage and Settings → Environment Variables, then redeploy. DEPLOY.md, “Option C: Vercel”, lists what's needed.</p></body>`);
  };
}
module.exports = app;
