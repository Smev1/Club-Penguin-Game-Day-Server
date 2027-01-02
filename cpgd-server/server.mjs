// Club Penguin Game Day server.
// Phase 1: capture every request from the game and log it.
// Phase 2: answer the Nintendo Wi-Fi Connection NAS login (/ac) and profanity (/pr)
// requests so the game can complete its online login.
// Run: node cpgd-server/server.mjs
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dgram from 'node:dgram';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Console output runs on a worker thread. Writing to a Windows console that is
// in QuickEdit/selection mode blocks the writing thread; keeping it off the
// main event loop means requests and DNS keep being served even then.
let consoleWorker = null;
try {
  consoleWorker = new Worker(path.join(ROOT, 'console-sink.cjs'));
  consoleWorker.on('error', () => { consoleWorker = null; });
  consoleWorker.unref();
} catch (e) {
  consoleWorker = null;
}
function clog(...parts) {
  const line = parts.map((p) => (typeof p === 'string' ? p : String(p))).join(' ');
  if (consoleWorker) consoleWorker.postMessage(line);
  else console.log(line);
}
const PORT = Number(process.env.PORT || 80);
// Listen on every interface so a real Wii on the LAN can reach the server.
const HOST = process.env.HOST || '0.0.0.0';
const DNS_PORT = Number(process.env.DNS_PORT || 53);
const DNS_UPSTREAM = process.env.UPSTREAM_DNS || '8.8.8.8';

// Hostnames the game connects to (NAS login/profanity + Club Penguin submit).
// For the Wii these are resolved to this PC by the built-in DNS server.
const REDIRECT_HOSTS = new Set([
  'naswii.nintendowifi.net',
  'naswii.test.nintendowifi.net',
  'naswii.dev.nintendowifi.net',
  'console.clubpenguin.com',
]);
const LOG_DIR = path.join(ROOT, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG = path.join(LOG_DIR, 'requests.jsonl');
const RAW_LOG = path.join(LOG_DIR, 'raw.log');

// DWC base64: same alphabet as standard base64, except '+' -> '.' and '/' -> '-',
// padding '=' -> '*'. The game uses it for every form value.
function b64dwcEncode(buf) {
  return buf.toString('base64').replace(/\+/g, '.').replace(/\//g, '-').replace(/=+$/, (m) => '*'.repeat(m.length));
}
function b64dwcDecode(s) {
  const std = s.replace(/\./g, '+').replace(/-/g, '/').replace(/\*/g, '=');
  return Buffer.from(std, 'base64');
}

function parseDwcForm(text) {
  const fields = {};
  for (const part of text.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const key = decodeURIComponent(i < 0 ? part : part.slice(0, i));
    const raw = i < 0 ? '' : decodeURIComponent(part.slice(i + 1));
    fields[key] = b64dwcDecode(raw);
  }
  return fields;
}

function dwcDatetime() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

// Reply format: url-encoded form of DWC base64 values, padded with '*', then a NUL byte.
function writeDwcReply(res, reply) {
  const parts = Object.keys(reply).map((k) => `${k}=${b64dwcEncode(Buffer.from(String(reply[k]), 'latin1'))}`);
  const body = Buffer.concat([Buffer.from(parts.join('&'), 'latin1'), Buffer.from([0])]);
  res.writeHead(200, { 'content-type': 'text/plain', 'content-length': body.length });
  res.end(body);
}

function handleAc(req, res, body, log) {
  const f = parseDwcForm(body.toString('latin1'));
  const action = f.action ? f.action.toString('latin1') : '';
  log.action = action;
  log.fields = {};
  for (const [k, v] of Object.entries(f)) {
    log.fields[k] = k === 'ingamesn' || k === 'words' || k === 'devname'
      ? v.toString('utf16le')
      : v.toString('latin1');
  }
  const datetime = dwcDatetime();

  if (action === 'login') {
    const userid = f.userid ? f.userid.toString('latin1') : '0';
    const challenge = crypto.randomBytes(6).toString('hex').slice(0, 8);
    const token = f.token ? 'NDS' + b64dwcEncode(f.token) : 'NDS' + b64dwcEncode(crypto.randomBytes(64));
    const reply = {
      retry: '0',
      returncd: '001',
      datetime,
      locator: 'gamespy.com',
      challenge,
      userid,
      token,
    };
    log.reply = reply;
    writeDwcReply(res, reply);
    return;
  }

  if (action === 'acctcreate') {
    const reply = { retry: '0', datetime, returncd: '002', userid: '7901656088135' };
    log.reply = reply;
    writeDwcReply(res, reply);
    return;
  }

  if (action === 'svcloc') {
    const reply = {
      retry: '0',
      datetime,
      returncd: '007',
      statusdata: 'Y',
      servicetoken: 'NDS/SVCLOC/TOKEN',
      svchost: 'n/a',
    };
    log.reply = reply;
    writeDwcReply(res, reply);
    return;
  }

  log.reply = { error: 'unknown action' };
  res.writeHead(400, { 'content-type': 'text/plain' });
  res.end('400 Bad Request');
}

function handlePr(req, res, body, log) {
  const f = parseDwcForm(body.toString('latin1'));
  log.fields = {};
  for (const [k, v] of Object.entries(f)) log.fields[k] = v.toString('latin1');
  // words are UTF-16BE tabs-separated on Wii; we accept all words as clean.
  const raw = f.words ? f.words.toString('latin1') : '';
  let words = '';
  if (raw) {
    const dec = Buffer.from(raw, 'latin1');
    for (let i = 0; i + 1 < dec.length; i += 2) {
      const c = dec.readUInt16BE(i);
      if (c === 0) break;
      words += String.fromCharCode(c);
    }
  }
  const list = words ? words.split('\t') : [];
  const prwords = list.map(() => '0').join('');
  const reply = { returncd: '000', prwords };
  log.reply = reply;
  writeDwcReply(res, reply);
}

function parseUrlEncodedForm(text) {
  const fields = {};
  for (const part of text.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = decodeURIComponent(part.slice(0, i)).replace(/\+/g, ' ');
    const v = decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' '));
    fields[k] = v;
  }
  return fields;
}

// Accounts are loaded from the Waddle Forever penguin data folder
// (C:\Users\evand\AppData\Roaming\WaddleForever\data\penguins).
const WF_DATA_DIR = 'C:\\Users\\evand\\AppData\\Roaming\\WaddleForever\\data\\penguins';

function accountFromPenguin(obj, file) {
  return {
    ...obj,
    // Waddle Forever has no password: any password is accepted for its
    // penguin accounts, keyed by the penguin name from Waddle Forever.
    pw: null,
    coins: obj.coins || 0,
    items: new Array(38).fill(0),
    hiscores: new Array(69).fill(0),
    progression: new Array(4).fill(0),
    achievements: new Array(14).fill(0),
    grant_items: new Array(38).fill(0),
    colour: obj.color || 1,
    _file: file,
    _obj: obj,
  };
}

function loadWaddleAccounts() {
  const accounts = {};
  let files = [];
  try { files = fs.readdirSync(WF_DATA_DIR); } catch (e) { return accounts; }
  for (const f of files) {
    // Waddle Forever only recognises penguin files named "<id>.json".
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const file = path.join(WF_DATA_DIR, f);
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!obj || typeof obj.name !== 'string') continue;
      const key = obj.name.toLowerCase();
      if (!accounts[key]) accounts[key] = accountFromPenguin(obj, file);
    } catch (e) {}
  }
  return accounts;
}

// Pick up a Waddle Forever penguin created after the server started.
function findWaddleAccount(user) {
  if (!user) return null;
  let files = [];
  try { files = fs.readdirSync(WF_DATA_DIR); } catch (e) { return null; }
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const file = path.join(WF_DATA_DIR, f);
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!obj || typeof obj.name !== 'string') continue;
      if (obj.name.toLowerCase() === user) {
        const acc = accountFromPenguin(obj, file);
        ACCOUNTS[user] = acc;
        return acc;
      }
    } catch (e) {}
  }
  return null;
}

function saveAccount(acc) {
  if (!acc || !acc._file || !acc._obj) return;
  acc._obj.coins = acc.coins || 0;
  fs.writeFileSync(acc._file, JSON.stringify(acc._obj));
}

// Re-read the penguin from Waddle Forever's folder so coins earned in Waddle
// Forever since the server started are not overwritten by a stale copy.
function refreshAccount(acc) {
  if (!acc || !acc._file) return;
  try {
    const obj = JSON.parse(fs.readFileSync(acc._file, 'utf8'));
    acc._obj = obj;
    acc.coins = obj.coins || 0;
  } catch (e) {}
}

const ACCOUNTS = loadWaddleAccounts();

function ints(text) {
  const out = [];
  for (const p of String(text || '').split('_')) {
    const n = parseInt(p, 10);
    out.push(isNaN(n) ? 0 : n);
  }
  return out;
}

function mergeMax(old, neu) {
  const n = Math.max(old.length, neu.length);
  const o = old.slice();
  while (o.length < n) o.push(0);
  const w = neu.slice();
  while (w.length < n) w.push(0);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(o[i], w[i]);
  return out;
}

// The game POSTs to console.clubpenguin.com/submit.php (url-encoded).
// RequestID: 1 = UploadCoin (with Amount), 5 = VerifyPlayer (login),
// 10 = UploadPenguinData (sync with ItemData/ProgressionData/HiScoreData/AchievementData).
// The reply is plain text (not a url-encoded form).
function handleSubmit(req, res, body, log) {
  const f = parseUrlEncodedForm(body.toString('latin1'));
  log.fields = f;
  const requestId = f.RequestID || '';
  const user = String(f.Username || '').trim().toLowerCase();
  const password = f.Password || '';
  // Accounts must exist in Waddle Forever. Unknown usernames are rejected
  // with ID_ERROR (login, coin uploads and everything else).
  let acc = ACCOUNTS[user] || findWaddleAccount(user);
  if (!acc) {
    log.reply = { ok: false, requestId, error: 'unknown username', body: 'ID_ERROR' };
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ID_ERROR');
    return;
  }
  if (acc.pw != null && acc.pw !== password) {
    // Wrong password.
    log.reply = { ok: false, requestId, body: 'ID_ERROR' };
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ID_ERROR');
    return;
  }
  refreshAccount(acc);
  let bodyText;
  if (requestId === '5') {
    // VerifyPlayer: account/password were validated above (ID_ERROR otherwise).
    // The game expects an integer reply equal to 1 to accept the login.
    bodyText = '1';
    log.reply = { ok: true, requestId, user: acc.name, body: bodyText };
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(bodyText);
    return;
  } else if (requestId === '10') {
    // UploadPenguinData: merge the incoming data into the account.
    acc.items = mergeMax(acc.items, ints(f.ItemData));
    acc.hiscores = mergeMax(acc.hiscores, ints(f.HiScoreData));
    acc.progression = mergeMax(acc.progression, ints(f.ProgressionData));
    acc.achievements = mergeMax(acc.achievements, ints(f.AchievementData));
    // grant_items are the "auto-give" flags; owned = item or grant.
    const grant = (acc.grant_items || new Array(38).fill(0)).slice(0, 38).concat(new Array(Math.max(0, 38 - (acc.grant_items || []).length)).fill(0));
    const items = (acc.items || new Array(38).fill(0)).slice(0, 38).concat(new Array(Math.max(0, 38 - (acc.items || []).length)).fill(0));
    const owned = [];
    for (let i = 0; i < 38; i++) owned.push(items[i] || grant[i] ? 1 : 0);
    const colour = parseInt(acc.colour, 10) || 1;
    bodyText = [String(colour)].concat(owned.map(String)).concat(new Array(20).fill('1')).join('_');
  } else if (requestId === '1') {
    // UploadCoin: Amount is the coin count. Add it to the Waddle Forever
    // penguin and persist it back to the penguin's JSON file.
    const amount = parseInt(f.Amount || '0', 10) || 0;
    acc.coins += amount;
    saveAccount(acc);
    bodyText = String(amount);
  } else {
    // Unknown request ids: reply "1".
    bodyText = '1';
  }
  log.reply = { ok: true, requestId, body: bodyText };
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(bodyText);
}

function handle(req, res) {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const entry = {
      at: new Date().toISOString(),
      method: req.method,
      url: req.url,
      headers: req.headers,
      bodyHex: body.toString('hex'),
      bodyText: body.toString('latin1'),
    };
    try {
      if (req.url === '/ac') {
        handleAc(req, res, body, entry);
      } else if (req.url === '/pr') {
        handlePr(req, res, body, entry);
      } else if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
      } else if (req.url === '/submit.php') {
        handleSubmit(req, res, body, entry);
      } else {
        // Unknown path: log it and answer empty so we can add a handler later.
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('');
      }
    } catch (e) {
      console.error('handler error', e);
      entry.error = String(e);
      try {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('');
      } catch {}
    }
    fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
    clog(new Date().toISOString().slice(11, 19), req.method, req.url, body.length, 'bytes',
      entry.action ? `action=${entry.action}` : '', entry.reply ? `-> ${JSON.stringify(entry.reply)}` : '');
  });
}

function logRaw(line) {
  try { fs.appendFileSync(RAW_LOG, line + '\n'); } catch {}
  clog(line);
}

function traceConnection(port) {
  return (sock) => {
    const id = `${sock.remoteAddress}:${sock.remotePort}`;
    const started = Date.now();
    logRaw(`${new Date().toISOString()} TCP${port} OPEN ${id}`);
    sock.on('close', () => {
      sock._cpgdClosed = true;
      logRaw(`${new Date().toISOString()} TCP${port} CLOSE ${id} after ${Date.now() - started}ms`);
    });
    sock.on('error', (e) => {
      logRaw(`${new Date().toISOString()} TCP${port} ERROR ${id} ${e.code || e.message}`);
    });
  };
}

const httpServer = http.createServer(handle);
httpServer.on('connection', traceConnection(PORT));
httpServer.listen(PORT, HOST, () => {
  console.log(`cpgd-server capture listening on http://${HOST}:${PORT}`);
});

// HTTPS on port 443. The Club Penguin account check (penguin_maker.rso) talks
// TLS to console.clubpenguin.com even though its URL string starts with http.
// The Wii's SSL stack sends an SSLv2-format ClientHello offering TLS 1.0 with
// RSA key-exchange ciphers, which Node/OpenSSL still accepts with the options
// below. The certificate in cpgd-server/certs is self-signed for all game hosts.
const TLS_KEY_PATH = path.join(ROOT, 'certs', 'server.key');
const TLS_CERT_PATH = path.join(ROOT, 'certs', 'server.crt');
if (fs.existsSync(TLS_KEY_PATH) && fs.existsSync(TLS_CERT_PATH)) {
  const httpsServer = https.createServer({
    key: fs.readFileSync(TLS_KEY_PATH),
    cert: fs.readFileSync(TLS_CERT_PATH),
    minVersion: 'TLSv1',
    maxVersion: 'TLSv1.2',
    ciphers: 'AES256-SHA:AES128-SHA:DES-CBC3-SHA:DES-CBC-SHA:RC4-SHA:RC4-MD5:ALL:@SECLEVEL=0',
    honorCipherOrder: true,
    requestCert: false,
  }, handle);
  httpsServer.on('connection', traceConnection(443));
  httpsServer.on('secureConnection', (tlsSock) => {
    const line = `${new Date().toISOString()} TLS-OK ${tlsSock.remoteAddress} ${tlsSock.getProtocol()} ${tlsSock.getCipher() ? tlsSock.getCipher().name : '?'}`;
    try { fs.appendFileSync(RAW_LOG, line + '\n'); } catch {}
    clog(line);
  });
  httpsServer.on('tlsClientError', (err, tlsSock) => {
    const line = `${new Date().toISOString()} TLS-ERR ${tlsSock && tlsSock.remoteAddress} ${err.code || ''} ${err.message || err}`;
    try { fs.appendFileSync(RAW_LOG, line + '\n'); } catch {}
    clog(line);
  });
  httpsServer.on('clientError', (err, socket) => {
    const line = `${new Date().toISOString()} HTTPS-PARSE-ERROR ${socket.remoteAddress} ${err.code || err.message}`;
    try { fs.appendFileSync(RAW_LOG, line + '\n'); } catch {}
    clog(line);
    try { socket.destroy(); } catch {}
  });
  httpsServer.on('error', (e) => {
    console.log('HTTPS port 443 not opened:', e.code || e.message);
  }).listen(443, HOST, () => {
    console.log(`cpgd-server HTTPS listening on tcp ${HOST}:443`);
  });
} else {
  console.log('no certificate in cpgd-server/certs, HTTPS on 443 disabled');
}

// Log non-HTTP bytes that arrive on the HTTP port (e.g. a client that tried
// to speak TLS to port 80) so they are not silently swallowed by Node's parser.
httpServer.on('clientError', (err, socket) => {
  try {
    const rawHex = err.rawPacket ? err.rawPacket.subarray(0, 160).toString('hex') : '';
    const line = `${new Date().toISOString()} HTTP-PARSE-ERROR ${socket.remoteAddress} ${err.code || err.message} hex=${rawHex}`;
    fs.appendFileSync(RAW_LOG, line + '\n');
    clog(line);
  } catch {}
  socket.destroy();
});

// ---------------------------------------------------------------------------
// DNS server for a real Wii: answers the game's hostnames with this PC's LAN
// IP and forwards every other lookup to UPSTREAM_DNS.
// ---------------------------------------------------------------------------
function ipv4ToBuf(ip) {
  return Buffer.from(ip.split('.').map((n) => Number(n) & 255));
}

function detectLanIp() {
  if (process.env.CPGD_IP) return process.env.CPGD_IP;
  const ifaces = os.networkInterfaces();
  let best = null;
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue;
      const score = /^192\.168\./.test(a.address) ? 3
        : /^10\./.test(a.address) ? 2
        : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address) ? 1 : 0;
      if (!best || score > best.score) best = { address: a.address, score, name };
    }
  }
  return best ? best.address : '127.0.0.1';
}

const LAN_IP = detectLanIp();

function parseDnsQuestion(buf) {
  let off = 12;
  const labels = [];
  let safety = 64;
  while (off < buf.length && safety-- > 0) {
    const len = buf[off];
    if (len === 0) { off++; break; }
    if ((len & 0xc0) === 0xc0) { off += 2; break; }
    labels.push(buf.toString('latin1', off + 1, off + 1 + len));
    off += 1 + len;
  }
  if (off + 4 > buf.length) return null;
  return {
    name: labels.join('.').toLowerCase(),
    qtype: buf.readUInt16BE(off),
    qclass: buf.readUInt16BE(off + 2),
    end: off + 4,
  };
}

// Build a reply from the query header + question. answers: array of raw
// answer buffers (already including the name pointer).
function buildDnsReply(query, q, answers, rcode = 0, aa = false) {
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2); // ID
  let flags = 0x8000; // QR = response
  if (aa) flags |= 0x0400; // authoritative
  if (query.length >= 4 && query[2] & 0x01) flags |= 0x0100; // RD copied
  flags |= 0x0080; // RA
  flags |= rcode & 0x0f;
  header.writeUInt16BE(flags, 2);
  header.writeUInt16BE(1, 4); // QDCOUNT
  header.writeUInt16BE(answers.length, 6); // ANCOUNT
  const question = query.subarray(12, q.end);
  return Buffer.concat([header, question, ...answers]);
}

function makeARecord(namePtrBuf, ip, ttl = 60) {
  const rec = Buffer.alloc(12 + 4);
  namePtrBuf.copy(rec, 0, 0, 2);
  rec.writeUInt16BE(1, 2); // TYPE A
  rec.writeUInt16BE(1, 4); // CLASS IN
  rec.writeUInt32BE(ttl, 6);
  rec.writeUInt16BE(4, 10); // RDLENGTH
  ipv4ToBuf(ip).copy(rec, 12);
  return rec;
}

function dnsLog(line) {
  clog(line);
  try { fs.appendFileSync(path.join(LOG_DIR, 'dns.log'), `${new Date().toISOString()} ${line}\n`); } catch {}
}

const dnsSocket = dgram.createSocket('udp4');

dnsSocket.on('message', (msg, rinfo) => {
  if (msg.length < 12) return;
  const q = parseDnsQuestion(msg);
  if (!q) return;
  const isLocal = REDIRECT_HOSTS.has(q.name);
  if (isLocal) {
    // Name pointer to the question name at offset 12.
    const ptr = Buffer.from([0xc0, 0x0c]);
    let reply;
    if (q.qtype === 1) {
      reply = buildDnsReply(msg, q, [makeARecord(ptr, LAN_IP)], 0, true);
      dnsLog(`DNS ${rinfo.address} ${q.name} A -> ${LAN_IP}`);
    } else if (q.qtype === 28) {
      // AAAA: no IPv6 record, but NOERROR so the client does not retry.
      reply = buildDnsReply(msg, q, [], 0, true);
      dnsLog(`DNS ${rinfo.address} ${q.name} AAAA -> (none)`);
    } else {
      reply = buildDnsReply(msg, q, [], 0, true);
      dnsLog(`DNS ${rinfo.address} ${q.name} type=${q.qtype} -> (none)`);
    }
    dnsSocket.send(reply, rinfo.port, rinfo.address);
    return;
  }
  // Forward everything else to the upstream DNS server.
  const upstream = dgram.createSocket('udp4');
  const timer = setTimeout(() => {
    try { upstream.close(); } catch {}
    try {
      const fail = buildDnsReply(msg, q, [], 2); // SERVFAIL
      dnsSocket.send(fail, rinfo.port, rinfo.address);
    } catch {}
  }, 3000);
  upstream.on('message', (answer) => {
    clearTimeout(timer);
    try { upstream.close(); } catch {}
    dnsSocket.send(answer, rinfo.port, rinfo.address);
  });
  upstream.on('error', () => {
    clearTimeout(timer);
    try { upstream.close(); } catch {}
  });
  upstream.send(msg, 53, DNS_UPSTREAM);
});

dnsSocket.on('error', (e) => {
  console.log(`cpgd-server DNS not started: ${e.code || e.message} (UDP ${DNS_PORT})`);
});

dnsSocket.bind(DNS_PORT, HOST, () => {
  console.log(`cpgd-server DNS listening on udp ${HOST}:${DNS_PORT} (upstream ${DNS_UPSTREAM})`);
  console.log(`  redirecting ${[...REDIRECT_HOSTS].join(', ')} -> ${LAN_IP}`);
  console.log(`  set the Wii's primary DNS to ${LAN_IP}`);
});
