// Vercel's Storage screen can add a prefix to the settings it creates for a database or Blob store
// (for example PRESS_TURSO_DATABASE_URL). Find them by what they hold and copy them to the names the
// rest of the app reads: DATABASE_URL, DATABASE_AUTH_TOKEN and BLOB_READ_WRITE_TOKEN.
const env = process.env;
const entries = () => Object.entries(env).filter(([, v]) => typeof v === 'string' && v);

const isLibsql = (u) => /^libsql:\/\//.test(u || '');
if (!isLibsql(env.DATABASE_URL) && !isLibsql(env.TURSO_DATABASE_URL)) {
  const hit = entries().find(([k, v]) => /^libsql:\/\//.test(v) && /URL$/.test(k));
  if (hit) {
    env.TURSO_DATABASE_URL = hit[1];
    if (!env.DATABASE_AUTH_TOKEN && !env.TURSO_AUTH_TOKEN) {
      const prefix = hit[0].replace(/(DATABASE_)?URL$/, '');
      const token = env[prefix + 'AUTH_TOKEN'] || env[prefix + 'DATABASE_AUTH_TOKEN']
        // Otherwise the one setting whose name ends in AUTH_TOKEN and holds a Turso token (they start eyJ).
        || (entries().filter(([k, v]) => /AUTH_TOKEN$/.test(k) && /^eyJ/.test(v)).map(([, v]) => v).filter((v, i, a) => a.length === 1)[0]);
      if (token) env.DATABASE_AUTH_TOKEN = token;
    }
  }
}

if (!env.BLOB_READ_WRITE_TOKEN) {
  const hit = entries().find(([, v]) => /^vercel_blob_rw_/.test(v));
  if (hit) env.BLOB_READ_WRITE_TOKEN = hit[1];
}

module.exports = { ON_VERCEL: !!env.VERCEL };
