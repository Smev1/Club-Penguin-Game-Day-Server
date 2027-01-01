// Self-test for cpef-server/ssl3.js: starts a tiny SSLv3 server and talks to it
// with a matching SSLv3 client (RC4-MD5 / RC4-SHA).
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const path = require('path');
const S = require('../cpef-server/ssl3.js');

const certBase = path.join(__dirname, '..', 'cpef-server', 'certs');
const useLeaf = fs.existsSync(path.join(certBase, 'nas-leaf.crt'));
const key = fs.readFileSync(path.join(certBase, useLeaf ? 'nas-leaf.key' : 'server.key'), 'utf8');
const cert = fs.readFileSync(path.join(certBase, useLeaf ? 'nas-leaf.crt' : 'server.crt'), 'utf8');
const chain = useLeaf ? [fs.readFileSync(path.join(certBase, 'clientca.pem'))] : [];
const pub = crypto.createPublicKey(cert);

const srv = S.createSsl3Server({
  key, cert, chain,
  route: (req, res) => {
    let body = '';
    req.on('data', (c) => body += c);
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('HTTP-OK ' + req.method + ' ' + req.url + ' body=' + body);
    });
  },
});
srv.listen(18443, '127.0.0.1', async () => {
  let ok = true;
  try {
    for (const suiteId of [0x0004, 0x0005]) {
      const result = await runClient(suiteId);
      console.log('suite 0x' + suiteId.toString(16), '->', result);
      if (!/HTTP-OK POST \/ac body=hello!!/.test(result)) ok = false;
    }
  } catch (e) {
    console.error('TEST ERROR', e);
    ok = false;
  } finally {
    srv.close();
    console.log('PASS:', ok);
    process.exit(ok ? 0 : 1);
  }
});

function runClient(suiteId) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(18443, '127.0.0.1');
    const clientRandom = crypto.randomBytes(32);
    let state = 'hello';
    let buf = Buffer.alloc(0), hsBuf = Buffer.alloc(0);
    let transcript = Buffer.alloc(0);
    let master, suite, clientMacSecret, serverMacSecret, clientRc4, serverRc4, clientSeq = 0;
    let serverRandom = null, chosen = null;
    const timer = setTimeout(() => reject(new Error('timeout state=' + state)), 3000);
    sock.on('error', reject);
    const sendRec = (t, p) => sock.write(S.rawRecord(t, p));

    function sendFinished() {
      suite = S.SUITES[chosen];
      const fin = S.handshakeMsg(20, S.finishedDigest(transcript, 'CLNT', master));
      transcript = Buffer.concat([transcript, fin]);
      sendRec(20, Buffer.from([1]));
      sendRec(22, clientRc4.update(Buffer.concat([fin, S.ssl3Mac(clientMacSecret, clientSeq++, 22, fin, suite.mac)])));
      const req = Buffer.from('POST /ac HTTP/1.1\r\nHost: nas.nintendowifi.net\r\nContent-Length: 7\r\n\r\nhello!!', 'latin1');
      const rm = S.ssl3Mac(clientMacSecret, clientSeq++, 23, req, suite.mac);
      sendRec(23, clientRc4.update(Buffer.concat([req, rm])));
      state = 'waitFinished';
    }

    sock.on('connect', () => {
      const hello = S.handshakeMsg(1, Buffer.concat([
        Buffer.from([0x03, 0x00]), clientRandom, Buffer.from([0x00]),
        Buffer.from([0x00, 0x02, (suiteId >> 8) & 255, suiteId & 255]),
        Buffer.from([0x01, 0x00]),
      ]));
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
            if (t === 2) {
              serverRandom = Buffer.from(body.subarray(2, 34));
              let q = 34; q += body[q] + 1; chosen = body.readUInt16BE(q);
            } else if (t === 14) sawDone = true; // ServerHelloDone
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
          sendFinished();
        } else if (state === 'waitFinished' && rec.type === 20) {
          state = 'waitServerFinished';
        } else if (state === 'waitServerFinished' && rec.type === 22) {
          const dec = serverRc4.update(rec.payload);
          const fin = dec.subarray(0, dec.length - suite.macLen);
          const expect = S.finishedDigest(transcript, 'SRVR', master);
          const got = fin.subarray(4);
          transcript = Buffer.concat([transcript, fin]);
          if (!expect.equals(got)) { reject(new Error('server Finished mismatch')); return; }
          state = 'waitHttp';
        } else if (state === 'waitHttp' && rec.type === 23) {
          const dec = serverRc4.update(rec.payload);
          const resp = dec.subarray(0, dec.length - suite.macLen).toString('latin1');
          clearTimeout(timer);
          resolve(resp.split('\r\n')[0] + ' | ' + resp.split('\r\n\r\n')[1]);
          sock.end();
        }
      }
    });
  });
}
