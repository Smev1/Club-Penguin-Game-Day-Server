// Smoke test for cpef-server (alternate ports, restores logs).
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const http = require('http');
const { spawn } = require('child_process');
const root = path.join(__dirname, '..');
const logPath = path.join(root, 'cpef-server', 'logs', 'requests.jsonl');
const dnsLog = path.join(root, 'cpef-server', 'logs', 'dns.log');
const logBackup = fs.existsSync(logPath) ? fs.readFileSync(logPath) : null;
const dnsBackup = fs.existsSync(dnsLog) ? fs.readFileSync(dnsLog) : null;

function encDwc(s) {
  return Buffer.from(s, 'latin1').toString('base64').replace(/\+/g, '.').replace(/\//g, '-').replace(/=+$/, (m) => '*'.repeat(m.length));
}
function dnsQuery(name) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const h = Buffer.alloc(12); h.writeUInt16BE(0x2233, 0); h.writeUInt16BE(0x0100, 2); h.writeUInt16BE(1, 4);
    const q = Buffer.concat([h, Buffer.concat([...name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]), Buffer.from([0, 1, 0, 1])]);
    const t = setTimeout(() => { try { s.close(); } catch {} resolve('timeout'); }, 2000);
    s.on('message', (m) => {
      clearTimeout(t); s.close();
      const rcode = m.readUInt16BE(2) & 0xf; const an = m.readUInt16BE(6);
      let off = 12; while (m[off] !== 0) off += m[off] + 1; off += 5; // skip zero + qtype + qclass
      if (an && rcode === 0) resolve([...m.subarray(off + 12, off + 16)].join('.')); else resolve('rcode=' + rcode + ' an=' + an + ' raw=' + m.toString('hex'));
    });
    s.send(q, 15354, '127.0.0.1');
  });
}
function postAc(action) {
  return new Promise((resolve) => {
    const body = `action=${encDwc(action)}&userid=${encDwc('12345')}`;
    const req = http.request({ host: '127.0.0.1', port: 18081, path: '/ac', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve(Buffer.concat(c).toString('latin1')));
    });
    req.on('error', (e) => resolve('ERR ' + e.message));
    req.end(body);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const child = spawn(process.execPath, [path.join(root, 'cpef-server', 'server.mjs')], { cwd: root, env: { ...process.env, PORT: '18081', DNS_PORT: '15354' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (c) => out += c); child.stderr.on('data', (c) => out += c);
  try {
    await wait(1200);
    console.log('DNS nas.nintendowifi.net ->', await dnsQuery('nas.nintendowifi.net'));
    console.log('DNS home.disney.go.com ->', await dnsQuery('home.disney.go.com'));
    console.log('DNS example.com ->', await dnsQuery('example.com'));
    console.log('POST /ac login ->', JSON.stringify((await postAc('login')).slice(0, 120)));
    console.log('POST /ac svcloc ->', JSON.stringify((await postAc('svcloc')).slice(0, 120)));
  } catch (e) { console.error(e); }
  finally {
    child.kill(); await wait(300);
    if (logBackup !== null) fs.writeFileSync(logPath, logBackup); else try { fs.unlinkSync(logPath); } catch {}
    if (dnsBackup !== null) fs.writeFileSync(dnsLog, dnsBackup); else try { fs.unlinkSync(dnsLog); } catch {}
    console.log('--- server output ---\n' + out.trim());
    process.exit(0);
  }
})();
