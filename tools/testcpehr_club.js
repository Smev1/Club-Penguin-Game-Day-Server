// End-to-end test: cpehr-server picks the right SSL 3.0 leaf certificate from the
// last DNS lookup (nas.nintendowifi.net -> nas-leaf, console.clubpenguin.com ->
// club-leaf) and answers /submit.php VerifyPlayer + UploadCoin with Waddle
// Forever accounts (unknown usernames -> ID_ERROR).
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const path = require('path');
const dgram = require('dgram');
const { spawn } = require('child_process');
const S = require('../cpehr-server/ssl3.js');
const root = path.join(__dirname, '..');
const certBase = path.join(root, 'cpehr-server', 'certs');
const PORT = 18084, DNS_PORT = 15357, SSL_PORT = 18446;

const logPath = path.join(root, 'cpehr-server', 'logs', 'requests.jsonl');
const dnsLog = path.join(root, 'cpehr-server', 'logs', 'dns.log');
const rawLog = path.join(root, 'cpehr-server', 'logs', 'raw.log');
const backups = {};
for (const p of [logPath, dnsLog, rawLog]) backups[p] = fs.existsSync(p) ? fs.readFileSync(p) : null;

const penguinDir = process.env.WF_DATA_DIR || path.join(process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'), 'WaddleForever', 'data', 'penguins');
let targetFile = null, targetObj = null, targetBackup = null;
for (const f of fs.readdirSync(penguinDir)) {
  if (!/^\d+\.json$/.test(f)) continue;
  try {
    const o = JSON.parse(fs.readFileSync(path.join(penguinDir, f), 'utf8'));
    if (o && typeof o.name === 'string') { targetFile = path.join(penguinDir, f); targetObj = o; targetBackup = fs.readFileSync(targetFile); break; }
  } catch {}
}

function dnsQuery(name) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const h = Buffer.alloc(12); h.writeUInt16BE(0x3344, 0); h.writeUInt16BE(0x0100, 2); h.writeUInt16BE(1, 4);
    const q = Buffer.concat([h, Buffer.concat([...name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]), Buffer.from([0, 1, 0, 1])]);
    const t = setTimeout(() => { try { s.close(); } catch {} resolve('timeout'); }, 2000);
    s.on('message', (m) => {
      clearTimeout(t); s.close();
      const rcode = m.readUInt16BE(2) & 0xf; const an = m.readUInt16BE(6);
      let off = 12; while (m[off] !== 0) off += m[off] + 1; off += 5;
      if (an && rcode === 0) resolve([...m.subarray(off + 12, off + 16)].join('.')); else resolve('rcode=' + rcode);
    });
    s.send(q, DNS_PORT, '127.0.0.1');
  });
}

function ssl3Post(httpReq) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(SSL_PORT, '127.0.0.1');
    const clientRandom = crypto.randomBytes(32);
    let buf = Buffer.alloc(0), hsBuf = Buffer.alloc(0), transcript = Buffer.alloc(0), state = 'hello';
    let master, suite, clientMacSecret, serverMacSecret, clientRc4, serverRc4, clientSeq = 0;
    let serverRandom = null, chosen = null, leafDer = null, chainDers = [];
    const timer = setTimeout(() => reject(new Error('timeout state=' + state)), 4000);
    sock.on('error', reject);
    const sendRec = (t, p) => sock.write(S.rawRecord(t, p));
    sock.on('connect', () => {
      const hello = S.handshakeMsg(1, Buffer.concat([Buffer.from([0x03, 0x00]), clientRandom, Buffer.from([0x00]), Buffer.from([0x00, 0x04, 0x00, 0x04, 0x00, 0x05]), Buffer.from([0x01, 0x00])]));
      transcript = Buffer.concat([transcript, hello]);
      sendRec(22, hello);
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const { recs, rest } = S.splitRecords(buf);
      buf = rest;
      for (const rec of recs) {
        if (state === 'hello' && rec.type === 22) {
          transcript = Buffer.concat([transcript, rec.payload]);
          hsBuf = Buffer.concat([hsBuf, rec.payload]);
          let sawDone = false;
          while (hsBuf.length >= 4) {
            const len = hsBuf.readUIntBE(1, 3);
            if (hsBuf.length < 4 + len) break;
            const t = hsBuf[0], body = hsBuf.subarray(4, 4 + len);
            hsBuf = hsBuf.subarray(4 + len);
            if (t === 2) { serverRandom = Buffer.from(body.subarray(2, 34)); let q = 34; q += body[q] + 1; chosen = body.readUInt16BE(q); }
            else if (t === 11) {
              let q = 3; const total = body.readUIntBE(0, 3);
              while (q < 3 + total) { const l = body.readUIntBE(q, 3); q += 3; chainDers.push(Buffer.from(body.subarray(q, q + l))); q += l; }
              leafDer = chainDers[0];
            }
            else if (t === 14) sawDone = true;
          }
          if (!sawDone) continue;
          suite = S.SUITES[chosen];
          const premaster = Buffer.concat([Buffer.from([0x03, 0x00]), crypto.randomBytes(46)]);
          const enc = crypto.publicEncrypt({ key: new crypto.X509Certificate(leafDer).publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, premaster);
          const cke = S.handshakeMsg(16, enc);
          transcript = Buffer.concat([transcript, cke]);
          sendRec(22, cke);
          master = S.masterSecret(premaster, clientRandom, serverRandom);
          const kb = S.keyBlock(master, serverRandom, clientRandom, suite.macLen * 2 + 32);
          let o = 0;
          clientMacSecret = kb.subarray(o, o + suite.macLen); o += suite.macLen;
          serverMacSecret = kb.subarray(o, o + suite.macLen); o += suite.macLen;
          clientRc4 = S.rc4(kb.subarray(o, o + 16)); o += 16;
          serverRc4 = S.rc4(kb.subarray(o, o + 16));
          const fin = S.handshakeMsg(20, S.finishedDigest(transcript, 'CLNT', master));
          transcript = Buffer.concat([transcript, fin]);
          sendRec(20, Buffer.from([1]));
          sendRec(22, clientRc4.update(Buffer.concat([fin, S.ssl3Mac(clientMacSecret, clientSeq++, 22, fin, suite.mac)])));
          const rm = S.ssl3Mac(clientMacSecret, clientSeq++, 23, httpReq, suite.mac);
          sendRec(23, clientRc4.update(Buffer.concat([httpReq, rm])));
          state = 'app';
        } else if (state === 'app' && rec.type === 22) {
          serverRc4.update(rec.payload);
        } else if (state === 'app' && rec.type === 23) {
          const dec = serverRc4.update(rec.payload).subarray(0, -suite.macLen).toString('latin1');
          clearTimeout(timer); sock.end();
          resolve({ resp: dec, leafDer, chainDers });
        } else if (rec.type === 21) {
          clearTimeout(timer); reject(new Error('alert from server'));
        }
      }
    });
  });
}

// The DS sends submit_uk.php as multipart/form-data (application/octet-stream parts).
function multipart(fields) {
  const boundary = 'testBoundary1234567890';
  let body = '';
  for (const [k, v] of Object.entries(fields)) {
    body += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: binary\r\n\r\n${v}\r\n`;
  }
  body += `--${boundary}--\r\n`;
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}
function postReq(urlPath, body, contentType) {
  return Buffer.from(`POST ${urlPath} HTTP/1.1\r\nHost: console.clubpenguin.com\r\nContent-Type: ${contentType || 'application/x-www-form-urlencoded'}\r\nContent-Length: ${body.length}\r\n\r\n${body}`, 'latin1');
}
function httpPost(urlPath, body, contentType) {
  return new Promise((resolve, reject) => {
    const req = require('http').request({ host: '127.0.0.1', port: PORT, path: urlPath, method: 'POST', headers: { Host: 'console.clubpenguin.com', 'Content-Type': contentType || 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let d = ''; res.on('data', (c) => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
function httpPostBuffer(urlPath, body, contentType) {
  return new Promise((resolve, reject) => {
    const req = require('http').request({ host: '127.0.0.1', port: PORT, path: urlPath, method: 'POST', headers: { Host: 'console.clubpenguin.com', 'Content-Type': contentType || 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const child = spawn(process.execPath, [path.join(root, 'cpehr-server', 'server.mjs')], { cwd: root, env: { ...process.env, PORT: String(PORT), DNS_PORT: String(DNS_PORT), SSL_PORT: String(SSL_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (c) => out += c); child.stderr.on('data', (c) => out += c);
  let ok = false;
  try {
    await wait(1200);
    const clubLeaf = new crypto.X509Certificate(fs.readFileSync(path.join(certBase, 'club-leaf.crt')));
    const nasLeaf = new crypto.X509Certificate(fs.readFileSync(path.join(certBase, 'nas-leaf.crt')));
    const ca = new crypto.X509Certificate(fs.readFileSync(path.join(certBase, 'clientca.pem')));
    const name = targetObj.name;

    // 1. console.clubpenguin.com -> club-leaf + ACCOUNT_VALIDATION (RequestID=8)
    //    for a known Waddle Forever penguin (any password).
    console.log('DNS console.clubpenguin.com ->', await dnsQuery('console.clubpenguin.com'));
    await wait(50);
    const v1 = multipart({ SessionID: '0016568331f9', SVLToken: 'NDS/SVCLOC/TOKEN', ProductID: '1', RequestID: '8', UserName: name, Password: 'whatever' });
    const r1 = await ssl3Post(postReq('/submit_uk.php', v1.body, v1.contentType));
    const first = r1.resp.split('\r\n')[0];
    const body1 = r1.resp.split('\r\n\r\n')[1] || '';
    const gotClub = r1.leafDer.equals(Buffer.from(clubLeaf.raw));
    const chainOk = r1.chainDers.length === 2 && r1.chainDers[1].equals(Buffer.from(ca.raw));
    console.log('club validate:', first, '| leaf=club-leaf:', gotClub, '| chain=', r1.chainDers.length, '| body=', JSON.stringify(body1));
    const verifyOk = r1.resp.startsWith('HTTP/1.1 200') && gotClub && chainOk && body1 === '001';

    // 2. Unknown username -> empty reply (game shows Login failed)
    const v2 = multipart({ SessionID: '0016568331f9', SVLToken: 'NDS/SVCLOC/TOKEN', ProductID: '1', RequestID: '8', UserName: 'NoSuchPenguin', Password: 'whatever' });
    const r2 = await ssl3Post(postReq('/submit_uk.php', v2.body, v2.contentType));
    const body2 = r2.resp.split('\r\n\r\n')[1] || '';
    console.log('unknown user ->', JSON.stringify(body2));
    const unknownOk = r2.resp.startsWith('HTTP/1.1 200') && body2 === '';

    // 3. UPLOAD_COINS (RequestID=2) over plain HTTP (the patched ROM URL is http://)
    //    adds Amount to the Waddle Forever penguin file.
    const coinsBefore = JSON.parse(fs.readFileSync(targetFile, 'utf8')).coins || 0;
    const v3 = multipart({ SessionID: '0016568331f9', SVLToken: 'NDS/SVCLOC/TOKEN', ProductID: '1', RequestID: '2', UserName: name.toLowerCase(), Password: 'whatever', Amount: '50' });
    const r3 = await httpPost('/submit_uk.php', v3.body, v3.contentType);
    const coinsAfter = JSON.parse(fs.readFileSync(targetFile, 'utf8')).coins || 0;
    console.log('coin upload (http) ->', r3.status, JSON.stringify(r3.body), '| coins', coinsBefore, '->', coinsAfter);
    const coinOk = r3.body === '50' && coinsAfter === coinsBefore + 50;

    // 4. nas.nintendowifi.net -> nas-leaf
    console.log('DNS nas.nintendowifi.net ->', await dnsQuery('nas.nintendowifi.net'));
    await wait(50);
    const encDwc = (s) => Buffer.from(s, 'latin1').toString('base64').replace(/\+/g, '.').replace(/\//g, '-').replace(/=+$/, (m) => '*'.repeat(m.length));
    const acBody = `action=${encDwc('login')}&userid=${encDwc('12345')}`;
    const r4 = await ssl3Post(Buffer.from(`POST /ac HTTP/1.1\r\nHost: nas.nintendowifi.net\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${acBody.length}\r\n\r\n${acBody}`, 'latin1'));
    const gotNas = r4.leafDer.equals(Buffer.from(nasLeaf.raw));
    console.log('nas /ac:', r4.resp.split('\r\n')[0], '| leaf=nas-leaf:', gotNas);
    const nasOk = r4.resp.startsWith('HTTP/1.1 200') && gotNas;

    // 5. Any other redirected host (e.g. DGamer's home.disney.go.com) gets a
    // leaf generated on demand for that exact hostname, signed by the CA.
    console.log('DNS home.disney.go.com ->', await dnsQuery('home.disney.go.com'));
    await wait(50);
    const r5 = await ssl3Post(Buffer.from('GET / HTTP/1.1\r\nHost: home.disney.go.com\r\n\r\n', 'latin1'));
    const hostLeaf = new crypto.X509Certificate(r5.leafDer);
    const hostCertOk = hostLeaf.subject.includes('CN=home.disney.go.com') && hostLeaf.verify(ca.publicKey);
    console.log('dynamic host cert:', hostLeaf.subject.replace(/\n/g, ' | '), '| verify:', hostCertOk);

    // 6. PROGRESSION_UPLOAD (RequestID=1): reply must be nonzero ("1").
    const progReq = multipart({ SessionID: '0016568331f9', SVLToken: 'NDS/SVCLOC/TOKEN', ProductID: '1', RequestID: '1', UserName: name.toLowerCase(), Password: 'whatever', ProgressionData: '00' });
    const rProg = await httpPost('/submit_uk.php', progReq.body, progReq.contentType);
    console.log('progression upload ->', rProg.status, JSON.stringify(rProg.body));
    const progOk = rProg.status === 200 && rProg.body === '1';

    // 7. ITEM_SYNC (RequestID=10): Length=12 + 12-bit Items string echoed back.
    const items = '101010101010';
    const itemsReq = multipart({ SessionID: '0016568331f9', SVLToken: 'NDS/SVCLOC/TOKEN', ProductID: '1', RequestID: '10', UserName: name.toLowerCase(), Password: 'whatever', Length: '12', Items: items });
    const rItems = await httpPost('/submit_uk.php', itemsReq.body, itemsReq.contentType);
    console.log('item sync ->', rItems.status, JSON.stringify(rItems.body));
    const itemsOk = rItems.status === 200 && rItems.body === items;

    ok = verifyOk && unknownOk && coinOk && nasOk && hostCertOk && progOk && itemsOk;
    console.log('PASS:', ok);
  } catch (e) { console.error('TEST ERROR', e); }
  finally {
    child.kill(); await wait(300);
    if (targetBackup) fs.writeFileSync(targetFile, targetBackup);
    for (const [p, b] of Object.entries(backups)) { if (b !== null) fs.writeFileSync(p, b); else try { fs.unlinkSync(p); } catch {} }
    console.log('--- server output ---\n' + out.trim());
    process.exit(ok ? 0 : 1);
  }
})();
