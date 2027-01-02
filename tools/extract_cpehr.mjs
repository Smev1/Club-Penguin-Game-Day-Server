// Extract and BLZ-decompress ARM9 overlays from Herbert's Revenge (CY9E).
// Overlay table entries point to FAT file IDs; actual files are BLZ compressed.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { blzDecode } = require('./blz.js');

const romPath = process.argv[2] || "C:/Users/evand/Downloads/Club Penguin- Elite Penguin Force - Herbert's Revenge (USA) (En,Fr,Es).nds";
const outDir = process.argv[3] || 'extract-cpehr';
const b = fs.readFileSync(romPath);
const outOverlays = path.join(outDir, 'decomp', 'overlays');
fs.mkdirSync(outOverlays, { recursive: true });

const u32 = (o) => b.readUInt32LE(o);
const ovOff = u32(0x50), ovSize = u32(0x54);
const fatOff = u32(0x48), fatSize = u32(0x4c);
const fat = [];
for (let i = 0; i < fatSize / 8; i++) fat.push({ start: u32(fatOff + i * 8), end: u32(fatOff + i * 8 + 4) });
const n = ovSize / 32;
const meta = [];
for (let i = 0; i < n; i++) {
  const o = ovOff + i * 32;
  const e = {
    id: u32(o), ramAddr: u32(o + 4), ramSize: u32(o + 8), bssSize: u32(o + 12),
    sinitStart: u32(o + 16), sinitEnd: u32(o + 20), fileId: u32(o + 24), field28: u32(o + 28),
  };
  const f = fat[e.fileId];
  if (!f || f.end < f.start || f.end > b.length) { console.log('bad fat for overlay', i, e); continue; }
  const raw = b.subarray(f.start, f.end);
  let dec;
  try { dec = blzDecode(raw); } catch (err) { console.log('BLZ error overlay', i, err.message); dec = raw; }
  const name = `overlay_${String(i).padStart(4, '0')}.bin`;
  fs.writeFileSync(path.join(outOverlays, name), dec);
  // Some overlays are stored uncompressed if decoded size doesn't match ramSize; keep note.
  meta.push({ ...e, index: i, fileOff: f.start, fileSize: f.end - f.start, rawSize: dec.length, name });
  if (i < 8 || dec.length !== e.ramSize) console.log(i, 'fileId', e.fileId, 'file', f.end - f.start, '->', dec.length, 'ramSize', e.ramSize);
}
fs.writeFileSync(path.join(outDir, 'decomp', 'overlays.json'), JSON.stringify(meta, null, 1));
console.log('overlays', n, 'written', meta.length);
