// Streams a folder as a .tar.gz (no extra packages). Used for "Download backup".
// tar format: for each file, a 512-byte header then the contents padded to 512 bytes; two empty blocks at the end.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function header(name, size, mtime) {
  const h = Buffer.alloc(512);
  let prefix = '';
  if (Buffer.byteLength(name) > 100) { // ustar: split long paths at a slash into prefix + name
    const cut = name.lastIndexOf('/');
    prefix = name.slice(0, cut); name = name.slice(cut + 1);
    if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error('path too long for tar: ' + prefix + '/' + name);
  }
  const put = (str, off, len) => h.write(str, off, len, 'utf8');
  const oct = (n, off, len) => put(n.toString(8).padStart(len - 1, '0') + '\0', off, len);
  put(name, 0, 100);
  oct(0o644, 100, 8); oct(0, 108, 8); oct(0, 116, 8);
  oct(size, 124, 12); oct(Math.floor(mtime / 1000), 136, 12);
  put('        ', 148, 8); // checksum is computed with this field as spaces
  put('0', 156, 1);       // regular file
  put('ustar\0', 257, 6); put('00', 263, 2);
  put(prefix, 345, 155);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

function files(dir, base = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = base ? base + '/' + ent.name : ent.name;
    if (ent.isDirectory()) out.push(...files(path.join(dir, ent.name), rel));
    else if (ent.isFile()) out.push(rel);
  }
  return out;
}

// Writes dir as "<root>/..." into the writable stream `out`, gzipped. Calls done(err) at the end.
function tarGz(dir, root, out, done) {
  const gz = zlib.createGzip();
  gz.pipe(out);
  gz.on('error', done);
  out.on('finish', () => done());
  const list = files(dir);
  let i = 0;
  const next = () => {
    if (i >= list.length) { gz.end(Buffer.alloc(1024)); return; }
    const rel = list[i++];
    const full = path.join(dir, rel);
    let st;
    try { st = fs.statSync(full); } catch (e) { gz.destroy(); return done(e); }
    gz.write(header(root + '/' + rel, st.size, st.mtimeMs));
    const rs = fs.createReadStream(full);
    rs.on('error', done);
    rs.pipe(gz, { end: false });
    rs.on('end', () => {
      const pad = (512 - (st.size % 512)) % 512;
      if (pad) gz.write(Buffer.alloc(pad));
      next();
    });
  };
  next();
}

module.exports = { tarGz };
