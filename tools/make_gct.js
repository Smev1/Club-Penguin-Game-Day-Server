// Build a Gecko OS / Ocarina .gct file (and a txtcodes .txt) from the plain
// text Gecko code list in cpgd-server/gecko_capture.txt.
//
// GCT layout (big-endian 32-bit words):
//   00D0C0DE 00D0C0DE            header
//   <code words>                 from the text code list
//   F0000000 00000000            footer
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const srcPath = path.join(root, 'cpgd-server', 'gecko_capture.txt');
const outDir = path.join(root, 'cpgd-server', 'sdcard');
const GAME_ID = 'R59E4Q'; // Club Penguin Game Day, USA (R59E), maker 4Q
const GAME_NAME = 'Club Penguin Game Day';

const text = fs.readFileSync(srcPath, 'utf8');
const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
let name = '';
const words = [];
for (const line of lines) {
  if (line.startsWith('$')) {
    name = line.slice(1).trim();
    continue;
  }
  const m = line.match(/^([0-9A-Fa-f]{8})\s+([0-9A-Fa-f]{8})$/);
  if (!m) throw new Error('bad code line: ' + line);
  words.push(parseInt(m[1], 16) >>> 0, parseInt(m[2], 16) >>> 0);
}
if (!name) name = 'CPGD capture';
if (words.length === 0) throw new Error('no code lines found');

const header = [0x00d0c0de, 0x00d0c0de];
const footer = [0xf0000000, 0x00000000];
const all = [...header, ...words, ...footer];

const gct = Buffer.alloc(all.length * 4);
all.forEach((w, i) => gct.writeUInt32BE(w >>> 0, i * 4));

const codesDir = path.join(outDir, 'codes');
const txtDir = path.join(outDir, 'txtcodes');
fs.mkdirSync(codesDir, { recursive: true });
fs.mkdirSync(txtDir, { recursive: true });
const gctPath = path.join(codesDir, GAME_ID + '.gct');
fs.writeFileSync(gctPath, gct);

// WiiRD text format used by Gecko OS Cheat Manager / USB loaders (/txtcodes).
const txtLines = [
  GAME_ID,
  GAME_NAME,
  '',
  name,
  ...lines,
  '',
];
fs.writeFileSync(path.join(txtDir, GAME_ID + '.txt'), txtLines.join('\r\n') + '\r\n', 'latin1');

// Verify by parsing the GCT back.
const back = fs.readFileSync(gctPath);
const okHeader = back.readUInt32BE(0) === 0x00d0c0de && back.readUInt32BE(4) === 0x00d0c0de;
const okFooter = back.readUInt32BE(back.length - 8) === 0xf0000000 && back.readUInt32BE(back.length - 4) === 0;
let same = back.length === (words.length + 4) * 4;
for (let i = 0; i < words.length && same; i++) {
  if (back.readUInt32BE(8 + i * 4) !== words[i]) same = false;
}
console.log('name:', name);
console.log('code words:', words.length / 2, 'lines,', words.length, 'words');
console.log('gct:', gctPath, back.length, 'bytes');
console.log('first bytes:', back.subarray(0, 12).toString('hex'));
console.log('last bytes:', back.subarray(back.length - 12).toString('hex'));
console.log('txt:', path.join(txtDir, GAME_ID + '.txt'));
console.log('verify:', okHeader && okFooter && same ? 'PASS' : 'FAIL');
process.exit(okHeader && okFooter && same ? 0 : 1);
