// Decompile all Lua chunks from extract-cpef/chunks_out with unluac.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
const srcDir = path.join(root, 'extract-cpef', 'chunks_out');
const outDir = path.join(root, 'extract-cpef', 'lua');
const cp = path.join(root, 'tools', 'unluac_build');
fs.mkdirSync(outDir, { recursive: true });
const files = fs.readdirSync(srcDir);
let ok = 0, fail = 0;
const errors = [];
for (const f of files) {
  const src = path.join(srcDir, f);
  const out = path.join(outDir, f.replace(/\.dec$/, '.lua'));
  if (fs.existsSync(out) && fs.statSync(out).size > 0) { ok++; continue; }
  const r = spawnSync('java', ['-Dfile.encoding=UTF-8', '-cp', cp, 'unluac.Main', src], { maxBuffer: 64 * 1024 * 1024 });
  const buf = r.stdout || Buffer.alloc(0);
  if (buf.length > 0) {
    fs.writeFileSync(out, buf);
    ok++;
  } else {
    fail++;
    errors.push(f + ': ' + String(r.stderr || '').slice(0, 200));
  }
}
console.log('decompiled', ok, 'failed', fail);
if (errors.length) console.log(errors.slice(0, 10).join('\n'));
