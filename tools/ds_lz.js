// Nitro LZ77 decompressor. In this SDK both type bytes 0x10 and 0x11 use the
// same LZ77 body: u8 type, u24 uncompressed size, then flags/tokens.
function decompress(src, start = 0) {
  const type = src[start];
  if (type !== 0x10 && type !== 0x11) return null;
  const outSize = src[start + 1] | (src[start + 2] << 8) | (src[start + 3] << 16);
  if (outSize > 64 * 1024 * 1024) return null;
  const out = Buffer.alloc(outSize);
  let op = 0, sp = start + 4, flags = 0, fc = 0;
  while (op < outSize) {
    if (fc === 0) { if (sp >= src.length) return null; flags = src[sp++]; fc = 8; }
    if (flags & 0x80) {
      if (sp + 1 >= src.length) return null;
      const a = src[sp++], c = src[sp++];
      const len = ((a >> 4) & 0xf) + 3;
      const disp = (((a & 0xf) << 8) | c) + 1;
      if (disp > op) return null;
      for (let i = 0; i < len && op < outSize; i++) out[op] = out[op - disp], op++;
    } else {
      if (sp >= src.length) return null;
      out[op++] = src[sp++];
    }
    flags = (flags << 1) & 0xff;
    fc--;
  }
  return { out, end: sp };
}
module.exports = { decompress };
if (require.main === module) {
  const fs = require('fs');
  const path = require('path');
  const [srcDir, outDir] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  let ok = 0, fail = 0;
  for (const f of fs.readdirSync(srcDir)) {
    const b = fs.readFileSync(path.join(srcDir, f));
    const r = decompress(b);
    if (r) { fs.writeFileSync(path.join(outDir, f.replace(/\.bin$/, '.dec')), r.out); ok++; }
    else { fs.writeFileSync(path.join(outDir, f.replace(/\.bin$/, '.raw')), b); fail++; }
  }
  console.log('decompressed', ok, 'kept raw', fail, '->', outDir);
}
