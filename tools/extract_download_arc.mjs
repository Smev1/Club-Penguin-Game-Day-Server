// Extract download.arc from a CPEF save (as stored at 0x100) into a standalone .arc
import fs from 'node:fs';
const save = fs.readFileSync(process.argv[2]);
const out = process.argv[3];
const base = 0x100;
const count = save.readUInt32LE(base);
const recs = [];
for (let i = 0; i < count; i++) {
  const o = base + 4 + i * 12;
  recs.push({ id: save.readUInt32LE(o), off: save.readUInt32LE(o + 4), size: save.readInt32LE(o + 8) });
}
console.log('count', count);
for (const r of recs.slice(0, 50)) {
  console.log(r.id.toString(16), r.off, r.size, r.size < 0 ? '(lz11? abs ' + (-r.size) + ')' : '');
}
const last = recs[recs.length - 1];
let lastSize = last.size < 0 ? -last.size : last.size; // EPFExplorer: size += -2*size -> -size? if size=-n: -n + 2n = n
let fileSize = last.off + lastSize;
while (fileSize % 4) fileSize++;
fileSize += 4; // checksum
console.log('computed arc size', fileSize, 'save end', base + fileSize);
const arc = save.subarray(base, base + fileSize);
fs.writeFileSync(out, arc);
console.log('wrote', out, arc.length, 'crc stored', arc.readUInt32LE(arc.length - 4).toString(16).padStart(8, '0'));
// crc32 of preceding bytes
let c = ~0;
for (let i = 0; i < arc.length - 4; i++) { c ^= arc[i]; for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
console.log('computed crc', ((~c) >>> 0).toString(16).padStart(8, '0'));
// list readable strings
const s = arc.toString('latin1');
const strs = [...s.matchAll(/[ -~]{5,}/g)].map((m) => m[0]).filter((x) => /mission|puffle|arc|script|lua|\.bin|[A-Za-z]{4}/i.test(x));
console.log('strings sample:', strs.slice(0, 30));
