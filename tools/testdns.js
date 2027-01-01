// Offline DNS test: start server on alternate ports, query the DNS listener,
// and check the answers. Restores the request log afterwards.
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const logPath = path.join(root, 'cpgd-server', 'logs', 'requests.jsonl');
const dnsLogPath = path.join(root, 'cpgd-server', 'logs', 'dns.log');
const logBackup = fs.existsSync(logPath) ? fs.readFileSync(logPath) : null;
const dnsLogBackup = fs.existsSync(dnsLogPath) ? fs.readFileSync(dnsLogPath) : null;

function encodeName(name) {
  const parts = name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l, 'latin1')]));
  return Buffer.concat([...parts, Buffer.from([0])]);
}

function buildQuery(id, name, qtype) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0100, 2); // RD
  header.writeUInt16BE(1, 4);
  const q = Buffer.alloc(4);
  q.writeUInt16BE(qtype, 0);
  q.writeUInt16BE(1, 2);
  return Buffer.concat([header, encodeName(name), q]);
}

function query(name, qtype = 1) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const id = Math.floor(Math.random() * 65535);
    const timer = setTimeout(() => { try { sock.close(); } catch {} reject(new Error('timeout ' + name)); }, 5000);
    sock.on('message', (msg) => {
      clearTimeout(timer);
      try { sock.close(); } catch {}
      const flags = msg.readUInt16BE(2);
      const rcode = flags & 0x0f;
      const ancount = msg.readUInt16BE(6);
      const answers = [];
      let off = 12;
      // skip question
      while (off < msg.length && msg[off] !== 0) off += msg[off] + 1;
      off += 1 + 4;
      for (let i = 0; i < ancount; i++) {
        if (msg[off] === 0xc0) off += 2; else { while (msg[off] !== 0) off += msg[off] + 1; off += 1; }
        const type = msg.readUInt16BE(off);
        const rdlen = msg.readUInt16BE(off + 8);
        const rdata = msg.subarray(off + 10, off + 10 + rdlen);
        off += 10 + rdlen;
        answers.push({ type, rdata: type === 1 ? [...rdata].join('.') : rdata.toString('hex') });
      }
      resolve({ id, flags, aa: !!(flags & 0x0400), ra: !!(flags & 0x0080), rcode, answers });
    });
    sock.send(buildQuery(id, name, qtype), 15353, '127.0.0.1');
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const child = spawn(process.execPath, [path.join(root, 'cpgd-server', 'server.mjs')], {
    cwd: root,
    env: { ...process.env, PORT: '18080', DNS_PORT: '15353' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => out += c);
  child.stderr.on('data', (c) => out += c);
  let ok = true;
  try {
    await wait(1500);
    const m = out.match(/redirecting .* -> ([0-9.]+)/);
    const expected = m ? m[1] : '?';
    console.log('expected LAN IP:', expected);
    for (const host of ['naswii.nintendowifi.net', 'naswii.test.nintendowifi.net', 'naswii.dev.nintendowifi.net', 'console.clubpenguin.com']) {
      const r = await query(host, 1);
      const good = r.rcode === 0 && r.answers.length === 1 && r.answers[0].type === 1 && r.answers[0].rdata === expected;
      console.log(host, 'A ->', JSON.stringify(r.answers), 'aa=' + r.aa, good ? 'OK' : 'FAIL');
      ok = ok && good;
    }
    const v6 = await query('naswii.nintendowifi.net', 28);
    const good6 = v6.rcode === 0 && v6.answers.length === 0;
    console.log('naswii.nintendowifi.net AAAA ->', JSON.stringify(v6.answers), 'rcode=' + v6.rcode, good6 ? 'OK' : 'FAIL');
    ok = ok && good6;
    const other = await query('example.com', 1);
    console.log('example.com A (forwarded) -> rcode=' + other.rcode, 'answers=' + other.answers.length);
    console.log('PASS:', ok);
  } catch (e) {
    console.error('TEST ERROR', e);
    ok = false;
  } finally {
    child.kill();
    await wait(300);
    if (logBackup !== null) fs.writeFileSync(logPath, logBackup);
    if (dnsLogBackup !== null) fs.writeFileSync(dnsLogPath, dnsLogBackup);
    else try { fs.unlinkSync(dnsLogPath); } catch {}
    console.log('--- server output ---');
    console.log(out.trim());
    process.exit(ok ? 0 : 1);
  }
})();
