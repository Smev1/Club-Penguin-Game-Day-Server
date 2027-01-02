// Build the CPEF DS newsletter payload (10592 bytes) and preview PNG.
// Uses text from the Club Penguin Times issue #274 (Waddle Forever archives) and
// artwork from Waddle Forever's website assets (Club Penguin logo + penguin).
//
// Usage: node tools/build_newsletter.mjs
// Outputs: cpef-server/newsletter.json, cpef-server/newsletter-image.bin,
//          cpef-server/newsletter.png (preview)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.join(import.meta.dirname, '..');
const outDir = path.join(root, 'cpef-server');

// ---------------------------------------------------------------------------
// Tiny PNG decoder (8-bit, non-interlaced, colour types 0/2/3/4/6)
// ---------------------------------------------------------------------------
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not PNG');
  let pos = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, plte = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === 'PLTE') plte = Buffer.from(data);
    else if (type === 'tRNS') trns = Buffer.from(data);
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (depth !== 8 || interlace !== 0) throw new Error('unsupported PNG');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels) throw new Error('unsupported PNG colour type ' + ctype);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const pixels = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  let rp = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[rp++];
    const row = Buffer.from(raw.subarray(rp, rp + stride)); rp += stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = row[x];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      row[x] = v;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const s = x * channels;
      let r, g, bl, al = 255;
      if (ctype === 6) { r = row[s]; g = row[s + 1]; bl = row[s + 2]; al = row[s + 3]; }
      else if (ctype === 2) { r = row[s]; g = row[s + 1]; bl = row[s + 2]; }
      else if (ctype === 0) { r = g = bl = row[s]; }
      else if (ctype === 4) { r = g = bl = row[s]; al = row[s + 1]; }
      else { const i = row[s]; r = plte[i * 3]; g = plte[i * 3 + 1]; bl = plte[i * 3 + 2]; if (trns && i < trns.length) al = trns[i]; }
      pixels[o] = r; pixels[o + 1] = g; pixels[o + 2] = bl; pixels[o + 3] = al;
    }
    prev = row;
  }
  return { width: w, height: h, pixels };
}

function samplePng(img, u, v) {
  const x = Math.max(0, Math.min(img.width - 1, Math.floor(u * img.width)));
  const y = Math.max(0, Math.min(img.height - 1, Math.floor(v * img.height)));
  const o = (y * img.width + x) * 4;
  return [img.pixels[o], img.pixels[o + 1], img.pixels[o + 2], img.pixels[o + 3]];
}

// ---------------------------------------------------------------------------
// Compose the 220x96 newsletter image from Waddle Forever artwork
// ---------------------------------------------------------------------------
const W = 220, H = 96;
const canvas = new Uint8Array(W * H * 4);
function setPx(x, y, r, g, b) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const o = (y * W + x) * 4;
  canvas[o] = r; canvas[o + 1] = g; canvas[o + 2] = b; canvas[o + 3] = 255;
}
function getPx(x, y) {
  const o = (y * W + x) * 4;
  return [canvas[o], canvas[o + 1], canvas[o + 2]];
}
// Teal grid background (similar to the original DS newsletter artwork).
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const grid = (x % 12 === 0) || (y % 12 === 0);
    const grid2 = (x % 12 === 1) || (y % 12 === 1);
    if (grid) setPx(x, y, 8, 103, 122);
    else if (grid2) setPx(x, y, 18, 126, 146);
    else setPx(x, y, 13, 112, 132);
  }
}
const assetsDir = path.join(root, 'Waddle Forever', 'websites', 'modern');
const logo = decodePng(fs.readFileSync(path.join(assetsDir, 'assets', 'sites', 'default', 'themes', 'snowball', 'img', 'club-penguin-logo.png')));
const penguin = decodePng(fs.readFileSync(path.join(assetsDir, 'sites', 'default', 'themes', 'snowball', 'img', 'penguin-stencil.png')));

function blit(img, dx, dy, dw, dh) {
  // nearest-neighbour scaled alpha-composite
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x + 0.5) * img.width / dw));
      const sy = Math.min(img.height - 1, Math.floor((y + 0.5) * img.height / dh));
      const o = (sy * img.width + sx) * 4;
      const a = img.pixels[o + 3] / 255;
      if (a <= 0) continue;
      const tx = dx + x, ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= W || ty >= H) continue;
      const bg = getPx(tx, ty);
      const r = Math.round(img.pixels[o] * a + bg[0] * (1 - a));
      const g = Math.round(img.pixels[o + 1] * a + bg[1] * (1 - a));
      const b = Math.round(img.pixels[o + 2] * a + bg[2] * (1 - a));
      setPx(tx, ty, r, g, b);
    }
  }
}
// Club Penguin logo (140x67) at left; penguin stencil (126x177) scaled to 56x79 at right.
blit(logo, 6, 14, 140, 67);
blit(penguin, 154, 5, 56, 79);

// ---------------------------------------------------------------------------
// Median-cut quantisation to 16 colours + BGR555 palette
// ---------------------------------------------------------------------------
const samples = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const p = getPx(x, y);
  samples.push([p[0], p[1], p[2]]);
}
let boxes = [samples];
function boxRange(box) {
  let mn = [255, 255, 255], mx = [0, 0, 0];
  for (const p of box) for (let c = 0; c < 3; c++) { if (p[c] < mn[c]) mn[c] = p[c]; if (p[c] > mx[c]) mx[c] = p[c]; }
  const r = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
  return { axis: r[0] >= r[1] && r[0] >= r[2] ? 0 : r[1] >= r[2] ? 1 : 2, range: Math.max(...r) };
}
while (boxes.length < 16) {
  let best = -1, bestScore = -1;
  for (let i = 0; i < boxes.length; i++) {
    if (boxes[i].length < 2) continue;
    const { axis, range } = boxRange(boxes[i]);
    const score = range * Math.log2(boxes[i].length + 1);
    if (score > bestScore) { bestScore = score; best = i; }
  }
  if (best < 0) break;
  const box = boxes[best];
  const { axis } = boxRange(box);
  box.sort((a, b) => a[axis] - b[axis]);
  const mid = Math.floor(box.length / 2);
  boxes.splice(best, 1, box.slice(0, mid), box.slice(mid));
}
while (boxes.length < 16) boxes.push([[0, 0, 0]]);
const palette = boxes.map((box) => {
  let r = 0, g = 0, b = 0;
  for (const p of box) { r += p[0]; g += p[1]; b += p[2]; }
  const n = box.length || 1;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
});
function to555(p) {
  return ((p[0] >> 3) & 31) | (((p[1] >> 3) & 31) << 5) | (((p[2] >> 3) & 31) << 10);
}
const pal555 = palette.map(to555);
function nearestIndex(r, g, b) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < 16; i++) {
    const c = pal555[i];
    const cr = (c & 31) << 3, cg = ((c >> 5) & 31) << 3, cb = ((c >> 10) & 31) << 3;
    const d = (r - cr) * (r - cr) * 0.3 + (g - cg) * (g - cg) * 0.59 + (b - cb) * (b - cb) * 0.11;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
const img4 = Buffer.alloc(10560);
let p = 0;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x += 2) {
    const a = nearestIndex(...getPx(x, y));
    const b = nearestIndex(...getPx(x + 1, y));
    img4[p++] = (a & 15) | ((b & 15) << 4);
  }
}
const bin = Buffer.alloc(10592);
for (let i = 0; i < 16; i++) bin.writeUInt16LE(pal555[i], i * 2);
img4.copy(bin, 32);
fs.writeFileSync(path.join(outDir, 'newsletter-image.bin'), bin);

// Preview PNG
function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return (~c) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const scale = 4;
const pw = W * scale, ph = H * scale;
const raw = Buffer.alloc((pw * 4 + 1) * ph);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const byte = img4[y * (W / 2) + (x >> 1)];
  const idx = (x & 1) ? (byte >> 4) & 15 : byte & 15;
  const c = pal555[idx];
  const r = ((c & 31) * 255 / 31) | 0, g = (((c >> 5) & 31) * 255 / 31) | 0, b = (((c >> 10) & 31) * 255 / 31) | 0;
  for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
    const o = ((y * scale + sy) * (pw * 4 + 1)) + 1 + ((x * scale + sx) * 4);
    raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = 255;
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(pw, 0); ihdr.writeUInt32BE(ph, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.writeFileSync(path.join(outDir, 'newsletter.png'), png);

// Newsletter text/config taken from Club Penguin Times issue #274 (Waddle Forever archives).
const newsletter = {
  topStory: 'The Director needs YOU. Have you received an invitation to be part of the Elite Penguin Force? Accept the challenge and report for duty!',
  tips: "Red puffles love to get in on all the action of Catchin' Waves.",
  joke: "Q. What is a skunk's favorite sandwich? A. Peanut butter and smelly!",
  icons: [5, 11, 16],
};
fs.writeFileSync(path.join(outDir, 'newsletter.json'), JSON.stringify(newsletter, null, 2) + '\n');
console.log('wrote newsletter-image.bin', bin.length, 'bytes, newsletter.png', png.length, 'bytes, newsletter.json');
console.log('palette:', palette.map((p) => p.join(',')).join(' | '));
