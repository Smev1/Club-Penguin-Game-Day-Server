// Extract string constants from Lua 5.1 bytecode (little-endian, size_t=4).
function readStrings(buf) {
  const out = [];
  let p = 0;
  const numberSize = buf[10]; // lua_Number size from the header (4 or 8)

  function u8() { return buf[p++]; }
  function u32() { const v = buf.readUInt32LE(p); p += 4; return v; }
  function i32() { const v = buf.readInt32LE(p); p += 4; return v; }
  function str() { // size_t (4 bytes) length incl NUL; 0 = null
    const n = u32();
    if (n === 0) return null;
    const s = buf.toString('latin1', p, p + n - 1);
    p += n;
    return s;
  }
  function number() { p += numberSize; }
  function fn() {
    const source = str();
    const lineDefined = i32(), lastLine = i32();
    const nups = u8(), numparams = u8(), isVararg = u8(), maxstack = u8();
    // code
    const nCode = i32(); p += nCode * 4;
    // constants
    const nConst = i32();
    for (let i = 0; i < nConst; i++) {
      const t = u8();
      if (t === 0) continue; // nil
      if (t === 1) { p += 1; continue; } // boolean
      if (t === 3) { number(); continue; }
      if (t === 4) { const s = str(); if (s !== null) out.push(s); continue; }
      throw new Error('bad const type ' + t);
    }
    // nested protos
    const nProto = i32();
    for (let i = 0; i < nProto; i++) fn();
    // debug info
    const nLine = i32(); p += nLine * 4;
    const nLoc = i32();
    for (let i = 0; i < nLoc; i++) { str(); i32(); i32(); }
    const nUp = i32();
    for (let i = 0; i < nUp; i++) str();
  }
  // header: \x1bLua 0x51 0x00 (format) 0x01 (little endian) 4 4 4 8 0
  if (buf[0] !== 0x1b || buf.toString('latin1', 1, 4) !== 'Lua') throw new Error('not lua');
  p = 12;
  fn();
  return out;
}
module.exports = { readStrings };
if (require.main === module) {
  const fs = require('fs');
  const path = require('path');
  const dir = process.argv[2];
  const pat = process.argv[3] ? new RegExp(process.argv[3], 'i') : null;
  for (const f of fs.readdirSync(dir)) {
    let strs;
    try { strs = readStrings(fs.readFileSync(path.join(dir, f))); } catch (e) { console.log(f, 'ERR', e.message); continue; }
    if (pat) {
      const hits = strs.filter((s) => pat.test(s));
      if (hits.length) console.log('==', f, '\n  ' + hits.slice(0, 30).join('\n  '));
    } else {
      console.log('==', f, strs.length, strs.slice(0, 12).join(' | ').slice(0, 200));
    }
  }
}
