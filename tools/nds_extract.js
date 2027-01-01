// Extract the NitroFS filesystem (and ARM9/ARM7/overlays) from an NDS ROM.
// Usage: node tools/nds_extract.js <rom.nds> <outdir>
const fs = require('fs');
const path = require('path');

const romPath = process.argv[2];
const outDir = process.argv[3] || 'extract-nds';
const b = fs.readFileSync(romPath);

const u16 = (o) => b.readUInt16LE(o);
const u32 = (o) => b.readUInt32LE(o);

const hdr = {
  title: b.toString('latin1', 0, 12).replace(/\0.*$/, ''),
  gamecode: b.toString('latin1', 12, 16),
  makercode: b.toString('latin1', 16, 18),
  unitcode: b[0x14],
  arm9off: u32(0x20), arm9entry: u32(0x24), arm9ram: u32(0x28), arm9size: u32(0x2c),
  arm7off: u32(0x30), arm7entry: u32(0x34), arm7ram: u32(0x38), arm7size: u32(0x3c),
  fntoff: u32(0x40), fntsize: u32(0x44),
  fatoff: u32(0x48), fatsize: u32(0x4c),
  ov9off: u32(0x50), ov9size: u32(0x54),
  ov7off: u32(0x58), ov7size: u32(0x5c),
  bannerOff: u32(0x68),
};
console.log(JSON.stringify(hdr, null, 1));

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(path.join(outDir, 'arm'), { recursive: true });
fs.writeFileSync(path.join(outDir, 'arm', 'arm9.bin'), b.subarray(hdr.arm9off, hdr.arm9off + hdr.arm9size));
fs.writeFileSync(path.join(outDir, 'arm', 'arm7.bin'), b.subarray(hdr.arm7off, hdr.arm7off + hdr.arm7size));

// Overlays: ARM9 overlay table
function readOverlays(off, size, prefix) {
  const list = [];
  if (!off || !size) return list;
  const n = size / 32;
  for (let i = 0; i < n; i++) {
    const o = off + i * 32;
    const ov = {
      id: u32(o), ramAddr: u32(o + 4), ramSize: u32(o + 8),
      bssSize: u32(o + 12), staticInitStart: u32(o + 16), staticInitEnd: u32(o + 20),
      fileOff: u32(o + 24), fileSize: u32(o + 28),
    };
    list.push(ov);
    if (ov.fileSize) {
      fs.writeFileSync(path.join(outDir, 'arm', `${prefix}${String(ov.id).padStart(4, '0')}.bin`), b.subarray(ov.fileOff, ov.fileOff + ov.fileSize));
    }
  }
  return list;
}
const ov9 = readOverlays(hdr.ov9off, hdr.ov9size, 'ov9_');
const ov7 = readOverlays(hdr.ov7off, hdr.ov7size, 'ov7_');
console.log('overlays arm9:', ov9.length, 'arm7:', ov7.length);
fs.writeFileSync(path.join(outDir, 'arm', 'overlays.json'), JSON.stringify({ ov9, ov7 }, null, 1));

// Banner
if (hdr.bannerOff) fs.writeFileSync(path.join(outDir, 'banner.bin'), b.subarray(hdr.bannerOff, hdr.bannerOff + 0x840));

// FAT
const fatCount = hdr.fatsize / 8;
const fat = [];
for (let i = 0; i < fatCount; i++) {
  fat.push({ start: u32(hdr.fatoff + i * 8), end: u32(hdr.fatoff + i * 8 + 4) });
}

// FNT
const fntBase = hdr.fntoff;
let fileCount = 0;
function readDir(dirId, rel) {
  const t = fntBase + 8 * (dirId & 0xfff);
  const entryStart = u32(t);
  let fileId = u16(t + 4);
  const parent = u16(t + 6);
  let p = fntBase + entryStart;
  while (true) {
    const lenByte = b[p];
    const nameLen = lenByte & 0x7f;
    const isDir = (lenByte & 0x80) !== 0;
    const name = b.toString('latin1', p + 1, p + 1 + nameLen);
    if (nameLen === 0) break;
    // sanity: printable name
    if (!/^[\x20-\x7e]+$/.test(name)) { console.log('bad name at', p.toString(16), 'in', rel, 'lenbyte', lenByte.toString(16)); break; }
    p += 1 + nameLen;
    if (isDir) {
      const subId = u16(p); p += 2;
      readDir(subId, rel + name + '/');
    } else {
      const f = fat[fileId];
      const outPath = path.join(outDir, 'files', rel + name);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      if (fileId >= fat.length || !f || f.end < f.start || f.end > b.length) {
        console.log('BAD FAT', fileId, name, f);
      } else {
        fs.writeFileSync(outPath, b.subarray(f.start, f.end));
        fileCount++;
      }
    }
    fileId++;
  }
}
fs.rmSync(path.join(outDir, 'files'), { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'files'), { recursive: true });
readDir(0xf000, '');
console.log('extracted files:', fileCount, 'of FAT entries', fatCount);
