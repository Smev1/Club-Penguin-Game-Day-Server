// Query the locally running cpgd-server DNS and print the result.
const dgram = require('dgram');

function encodeName(name) {
  const parts = name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l, 'latin1')]));
  return Buffer.concat([...parts, Buffer.from([0])]);
}

function buildQuery(id, name, qtype) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0100, 2);
  header.writeUInt16BE(1, 4);
  const q = Buffer.alloc(4);
  q.writeUInt16BE(qtype, 0);
  q.writeUInt16BE(1, 2);
  return Buffer.concat([header, encodeName(name), q]);
}

function query(server, name, qtype = 1, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const id = Math.floor(Math.random() * 65535);
    const started = Date.now();
    const timer = setTimeout(() => {
      try { sock.close(); } catch {}
      resolve({ server, name, qtype, error: 'TIMEOUT' });
    }, timeoutMs);
    sock.on('error', (e) => {
      clearTimeout(timer);
      try { sock.close(); } catch {}
      resolve({ server, name, qtype, error: e.code || e.message });
    });
    sock.on('message', (msg, rinfo) => {
      clearTimeout(timer);
      try { sock.close(); } catch {}
      const flags = msg.readUInt16BE(2);
      const rcode = flags & 0x0f;
      const ancount = msg.readUInt16BE(6);
      let off = 12;
      while (off < msg.length && msg[off] !== 0) off += msg[off] + 1;
      off += 1 + 4;
      const answers = [];
      for (let i = 0; i < ancount && off + 12 <= msg.length; i++) {
        if ((msg[off] & 0xc0) === 0xc0) off += 2;
        else { while (off < msg.length && msg[off] !== 0) off += msg[off] + 1; off += 1; }
        if (off + 10 > msg.length) break;
        const type = msg.readUInt16BE(off);
        const ttl = msg.readUInt32BE(off + 4);
        const rdlen = msg.readUInt16BE(off + 8);
        const rdata = msg.subarray(off + 10, off + 10 + rdlen);
        off += 10 + rdlen;
        let val;
        if (type === 1 && rdlen === 4) val = [...rdata].join('.');
        else val = rdata.toString('hex');
        answers.push(`${type}:${val}(ttl=${ttl})`);
      }
      resolve({
        server, name, qtype, ms: Date.now() - started, from: rinfo.address,
        rcode, aa: !!(flags & 0x0400), ra: !!(flags & 0x0080),
        answers,
      });
    });
    sock.send(buildQuery(id, name, qtype), 53, server);
  });
}

function detectLanIp() {
  const os = require('os');
  const ifaces = os.networkInterfaces();
  let best = null;
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' || a.internal || /^169\.254\./.test(a.address)) continue;
      const score = /^192\.168\./.test(a.address) ? 3 : /^10\./.test(a.address) ? 2 : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address) ? 1 : 0;
      if (!best || score > best.score) best = { address: a.address, score };
    }
  }
  return best ? best.address : null;
}

(async () => {
  const results = [];
  const lanIp = process.argv[2] || detectLanIp();
  const servers = ['127.0.0.1', ...(lanIp && lanIp !== '127.0.0.1' ? [lanIp] : [])];
  for (const server of servers) {
    for (const [name, type] of [
      ['naswii.nintendowifi.net', 1],
      ['naswii.test.nintendowifi.net', 1],
      ['naswii.dev.nintendowifi.net', 1],
      ['console.clubpenguin.com', 1],
      ['naswii.nintendowifi.net', 28],
      ['example.com', 1],
    ]) {
      results.push(await query(server, name, type));
    }
  }
  for (const r of results) console.log(JSON.stringify(r));
})();
