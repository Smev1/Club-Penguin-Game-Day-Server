// Decode a CPEF save's newsletter image (palette 32 bytes + 4bpp 220x96) to PNG.
// Usage: node tools/decode_newsletter.mjs <save.bin> <out.png> [scale]
import fs from 'node:fs';
import zlib from 'node:zlib';
const save = fs.readFileSync(process.argv[2]);
const out = process.argv[3];
const scale = Number(process.argv[4] || 4);
const palette = [];
for (let i = 0; i < 16; i++) {
  const c = save.readUInt16LE(0xccf0 + i * 2);
  palette.push([
    Math.round(((c & 31) * 255) / 31),
    Math.round((((c >> 5) & 31) * 255) / 31),
    Math.round((((c >> 10) & 31) * 255) / 31),
    c === 0 ? 0 : 255,
  ]);
}
const data = save.subarray(0xcd10, 0xcd10 + 0x2940);
const w = 220 * scale, h = 96 * scale;
const raw = Buffer.alloc((w * 4 + 1) * h);
let p = 0;
for (let y = 0; y < 96; y++) {
  for (let x = 0; x < 220; x += 2) {
    const byte = data[p++];
    for (let k = 0; k < 2 && x + k < 220; k++) {
      const col = palette[(byte >> (4 * k)) & 15];
      for (let sy = 0; sy < scale; sy++) {
        const row = (y * scale + sy) * (w * 4 + 1) + 1;
        for (let sx = 0; sx < scale; sx++) {
          const o = row + ((x + k) * scale + sx) * 4;
          raw[o] = col[0]; raw[o + 1] = col[1]; raw[o + 2] = col[2]; raw[o + 3] = col[3];
        }
      }
    }
  }
}
function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (~c) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
ihdr[8] = 8; ihdr[9] = 6; // RGBA8
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.writeFileSync(out, png);
console.log('wrote', out, png.length, 'bytes');
