// Minimal SSL 3.0 server (RSA key exchange + RC4-MD5 / RC4-SHA) for the
// Nintendo DS DWC-Auth client, which only speaks SSLv3 with RC4 ciphers.
//
// Usage:
//   const { createSsl3Server } = require('./ssl3.js');
//   createSsl3Server({ key: pemString, cert: pemString, rewriteRequest(req) -> {req,res} });
//
// ssl3Hello / ssl3ClientTest are helpers used by tools/testssl3.js to verify
// the implementation with a matching SSLv3 client inside Node.
'use strict';
const crypto = require('crypto');
const net = require('net');

const SUITES = {
  0x0004: { name: 'RC4-MD5', mac: 'md5', macLen: 16 },
  0x0005: { name: 'RC4-SHA', mac: 'sha1', macLen: 20 },
};
const PAD = {
  md5: { p1: Buffer.alloc(48, 0x36), p2: Buffer.alloc(48, 0x5c) },
  sha1: { p1: Buffer.alloc(40, 0x36), p2: Buffer.alloc(40, 0x5c) },
};
const VERSION = 0x0300; // SSL 3.0

function rc4(key) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 255;
    const t = S[i]; S[i] = S[j]; S[j] = t;
  }
  let i = 0, jj = 0;
  return {
    update(buf) {
      const out = Buffer.alloc(buf.length);
      for (let k = 0; k < buf.length; k++) {
        i = (i + 1) & 255;
        jj = (jj + S[i]) & 255;
        const t = S[i]; S[i] = S[jj]; S[jj] = t;
        out[k] = buf[k] ^ S[(S[i] + S[jj]) & 255];
      }
      return out;
    },
  };
}
function hash(algo, ...parts) {
  const h = crypto.createHash(algo);
  for (const p of parts) h.update(p);
  return h.digest();
}
const md5 = (...p) => hash('md5', ...p);
const sha1 = (...p) => hash('sha1', ...p);

function masterSecret(premaster, clientRandom, serverRandom) {
  const out = [];
  for (const salt of ['A', 'BB', 'CCC']) {
    out.push(md5(premaster, sha1(Buffer.from(salt), premaster, clientRandom, serverRandom)));
  }
  return Buffer.concat(out); // 48 bytes
}
function keyBlock(master, serverRandom, clientRandom, num) {
  const out = [];
  let k = 1;
  for (let i = 0; i < num; i += 16) {
    const pad = Buffer.alloc(k, 0x40 + k); // 'A', 'BB', 'CCC', 'DDDD'...
    out.push(md5(master, sha1(pad, master, serverRandom, clientRandom)));
    k++;
  }
  return Buffer.concat(out).subarray(0, num);
}
function finishedDigest(handshakeMessages, sender, master) {
  const senderBuf = Buffer.from(sender, 'latin1');
  const md5Part = md5(master, PAD.md5.p2, md5(handshakeMessages, senderBuf, master, PAD.md5.p1));
  const sha1Part = sha1(master, PAD.sha1.p2, sha1(handshakeMessages, senderBuf, master, PAD.sha1.p1));
  return Buffer.concat([md5Part, sha1Part]); // 36 bytes, always MD5 + SHA1
}
function ssl3Mac(macSecret, seq, type, data, mac) {
  const p = PAD[mac], H = mac === 'md5' ? md5 : sha1;
  const seqBuf = Buffer.alloc(8);
  seqBuf.writeUInt32BE(Math.floor(seq / 0x100000000), 0);
  seqBuf.writeUInt32BE(seq >>> 0, 4);
  const hdr = Buffer.from([type, (data.length >> 8) & 255, data.length & 255]);
  const inner = H(macSecret, p.p1, seqBuf, hdr, data);
  return H(macSecret, p.p2, inner);
}
function handshakeMsg(type, body) {
  const h = Buffer.alloc(4);
  h[0] = type; h[1] = (body.length >> 16) & 255; h[2] = (body.length >> 8) & 255; h[3] = body.length & 255;
  return Buffer.concat([h, body]);
}
function rawRecord(type, payload) {
  const h = Buffer.alloc(5);
  h[0] = type; h.writeUInt16BE(VERSION, 1); h.writeUInt16BE(payload.length, 3);
  return Buffer.concat([h, payload]);
}

function splitRecords(buf) {
  const recs = [];
  let p = 0;
  while (p + 5 <= buf.length) {
    const len = buf.readUInt16BE(p + 3);
    if (p + 5 + len > buf.length) break;
    recs.push({ type: buf[p], version: buf.readUInt16BE(p + 1), payload: buf.subarray(p + 5, p + 5 + len) });
    p += 5 + len;
  }
  return { recs, rest: buf.subarray(p) };
}

// --- HTTP shims: feed a decrypted HTTP request through a normal (req, res) handler
function makeShims(httpText, send) {
  const { EventEmitter } = require('events');
  const idx = httpText.indexOf('\r\n\r\n');
  const head = httpText.subarray(0, idx).toString('latin1').split('\r\n');
  const [method, url] = head[0].split(' ');
  const headers = {};
  for (const line of head.slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  const contentLength = parseInt(headers['content-length'] || '0', 10) || 0;
  const body = httpText.subarray(idx + 4, idx + 4 + contentLength);
  const req = new EventEmitter();
  req.method = method; req.url = url; req.httpVersion = '1.1'; req.headers = headers;
  let status = 200, hdrs = {}, ended = false;
  const res = {
    writeHead(s, h) { status = s; if (h) hdrs = h; },
    setHeader(k, v) { hdrs[k.toLowerCase()] = v; },
    end(b) {
      if (ended) return;
      ended = true;
      send({ status, headers: hdrs, body: b ? Buffer.from(String(b), 'latin1') : Buffer.alloc(0) });
    },
  };
  return { req, res, body };
}

// --- state machine for one SSLv3 server connection
function handleConnection(sock, opts) {
  const identity = opts.identity; // { privateKey, certDers: [leaf, ...chain], label }
  const privateKey = identity.privateKey;
  const certDers = identity.certDers;
  const log = opts.onLog || (() => {});
  const peer = `${sock.remoteAddress}:${sock.remotePort}`;
  log(`SSL3 OPEN ${peer}`);
  sock.on('close', () => log(`SSL3 CLOSE ${peer} state=${state}`));
  let state = 'hello';
  let rawBuf = Buffer.alloc(0);
  let hsBuf = Buffer.alloc(0);
  let handshakeMessages = Buffer.alloc(0);
  let clientRandom = null, serverRandom = null, master = null, suite = null;
  let clientRc4 = null, serverRc4 = null, clientMacSecret = null, serverMacSecret = null;
  let readSeq = 0, writeSeq = 0;
  let httpBuf = Buffer.alloc(0);
  let decryptBuf = Buffer.alloc(0);
  let responded = false;

  const sendHandshakeRecord = (msgs) => {
    sock.write(rawRecord(22, msgs));
  };

  function deriveAndInit(enc) {
    const raw = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_NO_PADDING }, enc);
    if (raw.length < 11 || raw[0] !== 0 || raw[1] !== 2) throw new Error('bad RSA block');
    let i = 2;
    while (i < raw.length && raw[i] !== 0) i++;
    if (i >= raw.length) throw new Error('no RSA separator');
    const premaster = raw.subarray(i + 1);
    if (premaster.length !== 48) throw new Error('bad premaster length ' + premaster.length);
    master = masterSecret(premaster, clientRandom, serverRandom);
    const kb = keyBlock(master, serverRandom, clientRandom, suite.macLen * 2 + 32);
    let o = 0;
    clientMacSecret = kb.subarray(o, o + suite.macLen); o += suite.macLen;
    serverMacSecret = kb.subarray(o, o + suite.macLen); o += suite.macLen;
    clientRc4 = rc4(kb.subarray(o, o + 16)); o += 16;
    serverRc4 = rc4(kb.subarray(o, o + 16)); o += 16;
  }

  function decryptRecord(payload) {
    // RC4 is a stream cipher: decrypt whole payload, then strip MAC.
    const dec = clientRc4.update(payload);
    return dec.subarray(0, dec.length - suite.macLen);
  }
  function encryptRecord(type, data) {
    const mac = ssl3Mac(serverMacSecret, writeSeq++, type, data, suite.mac);
    return serverRc4.update(Buffer.concat([data, mac]));
  }

  function sendHttpResponse({ status, headers, body }) {
    if (responded) return;
    responded = true;
    const reason = status === 200 ? 'OK' : status === 400 ? 'Bad Request' : 'Error';
    const h = Object.assign({}, headers);
    if (!Object.keys(h).some((k) => k.toLowerCase() === 'content-length')) h['Content-Length'] = body.length;
    if (!Object.keys(h).some((k) => k.toLowerCase() === 'connection')) h['Connection'] = 'close';
    let text = `HTTP/1.1 ${status} ${reason}\r\n`;
    for (const [k, v] of Object.entries(h)) text += `${k}: ${v}\r\n`;
    text += '\r\n';
    const data = Buffer.concat([Buffer.from(text, 'latin1'), body]);
    const enc = encryptRecord(23, data);
    sock.write(rawRecord(23, enc));
    setTimeout(() => { try { sock.end(); } catch {} }, 50);
  }

  function processHttp() {
    const idx = httpBuf.indexOf('\r\n\r\n');
    if (idx < 0) return false;
    const head = httpBuf.subarray(0, idx).toString('latin1');
    const m = head.match(/content-length:\s*(\d+)/i);
    const cl = m ? parseInt(m[1], 10) : 0;
    if (httpBuf.length < idx + 4 + cl) return false;
    const reqBuf = httpBuf.subarray(0, idx + 4 + cl);
    httpBuf = httpBuf.subarray(idx + 4 + cl);
    const { req, res, body } = makeShims(reqBuf, sendHttpResponse);
    try {
      opts.route(req, res);
      req.emit('data', body);
      req.emit('end');
    } catch (e) {
      try { sendHttpResponse({ status: 500, headers: { 'Content-Type': 'text/plain' }, body: Buffer.from('error') }); } catch {}
    }
    return true;
  }

  function handleHandshakeMsg(msg) {
    // msg = raw handshake message (type + 3-byte len + body)
    const type = msg[0];
    const body = msg.subarray(4);
    if (state === 'hello') {
      if (type !== 1) throw new Error('expected ClientHello');
      const version = body.readUInt16BE(0);
      clientRandom = Buffer.from(body.subarray(2, 34));
      let p = 34;
      const sidLen = body[p++]; p += sidLen;
      const csLen = body.readUInt16BE(p); p += 2;
      const suites = [];
      for (let i = 0; i < csLen; i += 2) suites.push(body.readUInt16BE(p + i));
      p += csLen;
      // choose RC4-MD5 then RC4-SHA
      let chosen = null;
      for (const s of [0x0004, 0x0005]) if (suites.includes(s)) { chosen = s; break; }
      log(`SSL3 ClientHello ver=0x${version.toString(16)} suites=[${suites.map((x) => '0x' + x.toString(16)).join(',')}] random=${clientRandom.toString('hex').slice(0, 16)}...`);
      if (!chosen) throw new Error('no supported cipher suite in ' + suites.map((x) => x.toString(16)).join(','));
      suite = Object.assign({ id: chosen }, SUITES[chosen]);
      log(`SSL3 chosen suite 0x${chosen.toString(16)} ${suite.name}`);
      serverRandom = crypto.randomBytes(32);
      handshakeMessages = Buffer.concat([handshakeMessages, msg]);
      const sh = Buffer.concat([
        Buffer.from([0x03, 0x00]), serverRandom, Buffer.from([0]),
        Buffer.from([(chosen >> 8) & 255, chosen & 255, 0]),
      ]);
      let certListLen = 0;
      for (const c of certDers) certListLen += 3 + c.length;
      const certBody = Buffer.alloc(3 + certListLen);
      certBody.writeUIntBE(certListLen, 0, 3);
      let cp = 3;
      for (const c of certDers) {
        certBody.writeUIntBE(c.length, cp, 3);
        cp += 3;
        c.copy(certBody, cp);
        cp += c.length;
      }
      const m1 = handshakeMsg(2, sh);
      const m2 = handshakeMsg(11, certBody);
      const m3 = handshakeMsg(14, Buffer.alloc(0)); // ServerHelloDone
      handshakeMessages = Buffer.concat([handshakeMessages, m1, m2, m3]);
      // ServerHello, Certificate and ServerHelloDone each get their own record
      // (the DS DWC SSL client expects one handshake message per record), and
      // the whole flight goes out in a single write like the reference server.
      sock.write(Buffer.concat([rawRecord(22, m1), rawRecord(22, m2), rawRecord(22, m3)]));
      log(`SSL3 sent ServerHello + Certificate(${certDers.length} cert(s), ${certListLen} bytes${identity.label ? ' [' + identity.label + ']' : ''}) + ServerHelloDone`);
      state = 'cke';
      return;
    }
    if (state === 'cke') {
      if (type !== 16) throw new Error('expected ClientKeyExchange, got ' + type);
      // SSL 3.0 sends the RSA-encrypted premaster without a length prefix;
      // TLS 1.0+ prefixes it with a 2-byte length. Accept both.
      const modLen = privateKey.asymmetricKeyDetails && privateKey.asymmetricKeyDetails.modulusLength
        ? privateKey.asymmetricKeyDetails.modulusLength / 8 : 0;
      let enc;
      if (body.length === modLen) {
        enc = body;
      } else if (body.length === modLen + 2 && body.readUInt16BE(0) === modLen) {
        enc = body.subarray(2);
      } else {
        throw new Error(`unexpected ClientKeyExchange length ${body.length} (modulus ${modLen})`);
      }
      log(`SSL3 ClientKeyExchange encLen=${enc.length} (modulus ${modLen})`);
      deriveAndInit(enc);
      log(`SSL3 keys derived master=${master.toString('hex').slice(0, 16)}...`);
      handshakeMessages = Buffer.concat([handshakeMessages, msg]);
      return;
    }
    if (state === 'clientFinished') {
      if (type !== 20) throw new Error('expected Finished, got ' + type);
      log('SSL3 client Finished received');
      handshakeMessages = Buffer.concat([handshakeMessages, msg]);
      // send ChangeCipherSpec then our Finished
      sock.write(rawRecord(20, Buffer.from([1])));
      const fin = handshakeMsg(20, finishedDigest(handshakeMessages, 'SRVR', master));
      const enc = encryptRecord(22, fin);
      sock.write(rawRecord(22, enc));
      log('SSL3 sent CCS + Finished');
      state = 'app';
      return;
    }
  }

  function processRecords() {
    const { recs, rest } = splitRecords(rawBuf);
    rawBuf = rest;
    for (const rec of recs) {
      log(`SSL3 REC type=${rec.type} ver=0x${rec.version.toString(16)} len=${rec.payload.length} state=${state}`);
      if (rec.type === 21) {
        log(`SSL3 ALERT level=${rec.payload[0]} desc=${rec.payload[1]}`);
        try { sock.end(); } catch {}
        return;
      }
      if (state === 'hello' || state === 'cke' || state === 'clientFinished') {
        if (rec.type === 20) { // ChangeCipherSpec
          state = 'clientFinished';
          continue;
        }
        if (rec.type !== 22) continue;
        const plain = state === 'clientFinished' ? decryptRecord(rec.payload) : rec.payload;
        hsBuf = Buffer.concat([hsBuf, plain]);
        while (hsBuf.length >= 4) {
          const len = hsBuf.readUIntBE(1, 3);
          if (hsBuf.length < 4 + len) break;
          const msg = hsBuf.subarray(0, 4 + len);
          hsBuf = hsBuf.subarray(4 + len);
          handleHandshakeMsg(msg);
        }
      } else if (state === 'app') {
        if (rec.type === 23) {
          const plain = decryptRecord(rec.payload);
          httpBuf = Buffer.concat([httpBuf, plain]);
          while (processHttp()) { /* keep parsing */ }
        } else if (rec.type === 21) {
          // alert: close
          try { sock.end(); } catch {}
        }
      }
    }
  }

  sock.on('data', (chunk) => {
    rawBuf = Buffer.concat([rawBuf, chunk]);
    try {
      processRecords();
    } catch (e) {
      log(`SSL3-ERR ${e && e.message ? e.message : e}`);
      opts.onError && opts.onError(e);
      try { sock.destroy(); } catch {}
    }
  });
  sock.on('error', () => {});
}

function loadIdentity(spec) {
  const privateKey = crypto.createPrivateKey(spec.key);
  const certDers = [];
  const leaf = new crypto.X509Certificate(spec.cert);
  certDers.push(Buffer.from(leaf.raw));
  for (const extra of spec.chain || []) {
    // extra can be a PEM string, a binary (DER) string, or a Buffer of DER/PEM.
    const raw = typeof extra === 'string' ? Buffer.from(extra, 'latin1') : Buffer.from(extra);
    try {
      certDers.push(Buffer.from(new crypto.X509Certificate(raw).raw));
    } catch (e) {
      certDers.push(raw); // already DER
    }
  }
  return { privateKey, certDers, label: spec.label || '' };
}

function createSsl3Server(opts) {
  // The DS SSL client does not send SNI, so identities are selected by the
  // pickIdentity(remoteAddress, clientHello) callback, which returns the name
  // of one of opts.identities. Without it the top-level key/cert/chain are used.
  const identities = {};
  for (const [name, spec] of Object.entries(opts.identities || {})) {
    identities[name] = loadIdentity(Object.assign({ label: name }, spec));
  }
  const defaultIdentity = opts.key ? loadIdentity(opts) : null;
  const loadedCache = new Map();
  const route = opts.route;
  const srv = net.createServer((sock) => {
    let identity = defaultIdentity;
    const ip = String(sock.remoteAddress || '').replace(/^::ffff:/, '');
    try {
      if (opts.resolveIdentity) {
        // Callback returns a full identity spec { key, cert, chain, label }
        // (or null to use the default). Loaded identities are cached by label.
        const spec = opts.resolveIdentity(ip);
        if (spec) {
          const cacheKey = spec.label || spec.cert;
          identity = loadedCache.get(cacheKey) || loadIdentity(spec);
          loadedCache.set(cacheKey, identity);
        }
      } else if (opts.pickIdentity) {
        const picked = opts.pickIdentity(ip);
        if (picked && identities[picked]) identity = identities[picked];
      }
    } catch (e) { /* fall through to default */ }
    if (!identity) {
      const names = Object.keys(identities);
      if (names.length) identity = identities[names[0]];
    }
    if (!identity) { try { sock.destroy(); } catch {} return; }
    handleConnection(sock, { identity, route, onError: opts.onError, onLog: opts.onLog });
  });
  return srv;
}

module.exports = { createSsl3Server, rc4, masterSecret, keyBlock, finishedDigest, ssl3Mac, handshakeMsg, rawRecord, splitRecords, SUITES, VERSION };
