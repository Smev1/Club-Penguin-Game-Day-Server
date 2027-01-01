// Split a CPEF .arc file into blobs.
// Layout: u32 count, then count records of 12 bytes: [u32 hash/id][u32 offset][u32 size]
// Usage: node tools/arc_split.js <arcfile> <outdir>
const fs = require('fs');
const path = require('path');
const file = process.argv[2];
const outDir = process.argv[3];
const b = fs.readFileSync(file);
const count = b.readUInt32LE(0);
fs.mkdirSync(outDir, { recursive: true });
let ok = 0, bad = 0, total = 0;
for (let i = 0; i < count; i++) {
  const o = 4 + i * 12;
  if (o + 12 > b.length) break;
  const hash = b.readUInt32LE(o), off = b.readUInt32LE(o + 4), size = b.readUInt32LE(o + 8);
  if (off + size > b.length) { bad++; continue; }
  fs.writeFileSync(path.join(outDir, String(i).padStart(4, '0') + '_' + hash.toString(16).padStart(8, '0') + '.bin'), b.subarray(off, off + size));
  ok++; total += size;
}
console.log(path.basename(file), 'count', count, 'extracted', ok, 'bad', bad, 'bytes', total, 'of', b.length);
