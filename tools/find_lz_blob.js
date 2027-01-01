// Scan an overlay for an embedded Nitro LZ11 (type 0x11) or LZ10 blob that
// decompresses to text containing a needle.
const fs = require('fs');
const file = process.argv[2];
const needle = process.argv[3] || 'SSL_CPS';
const b = fs.readFileSync(file);

function lz11(src, start) {
  if (src[start] !== 0x11) return null;
  const outSize = src[start + 1] | (src[start + 2] << 8) | (src[start + 3] << 16);
  if (outSize < 64 || outSize > 32 * 1024 * 1024) return null;
  const out = Buffer.alloc(outSize);
  let op = 0, sp = start + 4;
  let flags = 0, fc = 0;
  try {
    while (op < outSize) {
      if (fc === 0) { flags = src[sp++]; fc = 8; }
      if ((flags & 0x80) === 0) {
        out[op++] = src[sp++];
      } else {
        const a = src[sp++];
        const hi = a >> 4;
        let len, disp;
        if (hi === 0) {
          const b2 = src[sp++], b3 = src[sp++];
          len = ((((a & 0xf) << 8) | b2) >>> 0) + 0x11;
          disp = b3 + 1;
        } else if (hi === 1) {
          const b2 = src[sp++], b3 = src[sp++], b4 = src[sp++];
          len = ((((a & 0xf) << 16) | (b2 << 8) | b3) >>> 0) + 0x111;
          disp = b4 + 1;
        } else {
          const b2 = src[sp++];
          len = hi + 1;
          disp = (((a & 0xf) << 8) | b2) + 1;
        }
        if (disp > op) return null;
        for (let i = 0; i < len && op < outSize; i++) out[op] = out[op - disp], op++;
      }
      flags = (flags << 1) & 0xff;
      fc--;
    }
    return { out, end: sp };
  } catch (e) { return null; }
}

let found = 0;
for (let s = 0; s < b.length - 4; s++) {
  if (b[s] !== 0x11) continue;
  const r = lz11(b, s);
  if (!r) continue;
  if (r.out.includes(needle)) {
    console.log('LZ11 FOUND at', s.toString(16), 'outSize', r.out.length, 'end', r.end.toString(16));
    const i = r.out.indexOf(needle);
    console.log(JSON.stringify(r.out.subarray(Math.max(0, i - 100), i + 200).toString('latin1')));
    found++;
  }
}
console.log('done, found', found);
