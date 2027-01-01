// Nintendo DS BLZ ("backwards LZ") code compression decoder.
// Port of epflib.blz_decode (from CP-Chilled-DS-Patch): the file footprint
// (8 bytes at the end) describes the compressed tail; the decompressed data
// is raw prefix + reversed LZ stream.
const fs = require('fs');
const path = require('path');

function blzDecode(pak) {
  const pakLen = pak.length;
  const incLen = pak.readUInt32LE(pakLen - 4);
  if (incLen === 0) return Buffer.from(pak);
  const hdrLen = pak[pakLen - 5];
  const encLen = pak.readUInt32LE(pakLen - 8) & 0xFFFFFF;
  const decLen = pakLen - encLen;
  const plen = encLen - hdrLen;
  const rawLen = decLen + encLen + incLen;
  const raw = pak.subarray(0, decLen);
  const data = Buffer.alloc(plen);
  for (let k = 0; k < plen; k++) data[k] = pak[decLen + plen - 1 - k];
  const target = rawLen - decLen;
  const out = Buffer.alloc(target);
  let o = 0, i = 0, mask = 0, flags = 0;
  while (o < target) {
    mask >>= 1;
    if (mask === 0) {
      if (i >= plen) break;
      flags = data[i++];
      mask = 0x80;
    }
    if (!(flags & mask)) {
      if (i >= plen) break;
      out[o++] = data[i++];
    } else {
      if (i + 1 >= plen) break;
      const pos = (data[i] << 8) | data[i + 1];
      i += 2;
      let ln = (pos >> 12) + 3;
      if (o + ln > target) ln = target - o;
      const disp = (pos & 0xFFF) + 3;
      for (let k = 0; k < ln; k++) { out[o] = out[o - disp]; o++; }
    }
  }
  out[0] = out[0]; // no-op
  // decoded stream must be reversed
  const dec = Buffer.alloc(target);
  for (let k = 0; k < target; k++) dec[k] = out[target - 1 - k];
  return Buffer.concat([raw, dec]);
}

module.exports = { blzDecode };
if (require.main === module) {
  const srcDir = process.argv[2];
  const outDir = process.argv[3];
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(srcDir)) {
    if (!f.endsWith('.bin')) continue;
    const b = fs.readFileSync(path.join(srcDir, f));
    try {
      const d = blzDecode(b);
      fs.writeFileSync(path.join(outDir, f), d);
      console.log(f, b.length, '->', d.length);
    } catch (e) { console.log(f, 'ERR', e.message); }
  }
}
