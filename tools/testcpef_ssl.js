// End-to-end test: cpef-server's SSLv3 listener answers a DWC /ac login POST.
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');
const S = require('../cpef-server/ssl3.js');
const root = path.join(__dirname, '..');
const certBase = path.join(root, 'cpef-server', 'certs');
const useLeaf = fs.existsSync(path.join(certBase, 'nas-leaf.crt'));
const cert = fs.readFileSync(path.join(certBase, useLeaf ? 'nas-leaf.crt' : 'server.crt'), 'utf8');
const pub = crypto.createPublicKey(cert);
const logPath = path.join(root, 'cpef-server', 'logs', 'requests.jsonl');
const logBackup = fs.existsSync(logPath) ? fs.readFileSync(logPath) : null;

function encDwc(s) { return Buffer.from(s, 'latin1').toString('base64').replace(/\+/g, '.').replace(/\//g, '-').replace(/=+$/, (m) => '*'.repeat(m.length)); }

function ssl3Post(port, httpReq) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    const clientRandom = crypto.randomBytes(32);
    let buf = Buffer.alloc(0), hsBuf = Buffer.alloc(0), transcript = Buffer.alloc(0), state = 'hello';
    let master, suite, clientMacSecret, serverMacSecret, clientRc4, serverRc4, clientSeq = 0;
    let serverRandom = null, chosen = null;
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
            else if (t === 14) sawDone = true; // ServerHelloDone
          }
          if (!sawDone) continue;
          suite = S.SUITES[chosen];
          const premaster = Buffer.concat([Buffer.from([0x03, 0x00]), crypto.randomBytes(46)]);
          const enc = crypto.publicEncrypt({ key: pub, padding: crypto.constants.RSA_PKCS1_PADDING }, premaster);
          const cke = S.handshakeMsg(16, enc); // SSL 3.0: no length prefix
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
          serverRc4.update(rec.payload); // server Finished (advance RC4 stream)
        } else if (state === 'app' && rec.type === 23) {
          const dec = serverRc4.update(rec.payload).subarray(0, -suite.macLen).toString('latin1');
          clearTimeout(timer); sock.end();
          resolve(dec);
        } else if (rec.type === 21) {
          clearTimeout(timer); reject(new Error('alert from server'));
        }
      }
    });
  });
}

(async () => {
  const child = spawn(process.execPath, [path.join(root, 'cpef-server', 'server.mjs')], { cwd: root, env: { ...process.env, PORT: '18082', DNS_PORT: '15355', SSL_PORT: '18444' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (c) => out += c); child.stderr.on('data', (c) => out += c);
  let ok = false;
  try {
    await new Promise((r) => setTimeout(r, 1200));
    const body = `action=${encDwc('login')}&userid=${encDwc('12345')}`;
    const req = Buffer.from(`POST /ac HTTP/1.1\r\nHost: nas.nintendowifi.net\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\n\r\n${body}`, 'latin1');
    const resp = await ssl3Post(18444, req);
    console.log('SSL3 /ac response:', resp.split('\r\n')[0], '|', (resp.split('\r\n\r\n')[1] || '').slice(0, 80));
    ok = resp.startsWith('HTTP/1.1 200') && resp.includes('returncd');
    console.log('PASS:', ok);
  } catch (e) { console.error('TEST ERROR', e.message); }
  finally {
    child.kill(); await new Promise((r) => setTimeout(r, 300));
    if (logBackup !== null) fs.writeFileSync(logPath, logBackup); else try { fs.unlinkSync(logPath); } catch {}
    console.log('--- server output ---\n' + out.trim());
    process.exit(ok ? 0 : 1);
  }
})();
