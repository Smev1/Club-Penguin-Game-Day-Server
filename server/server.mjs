// Combined Club Penguin local server:
//   - Club Penguin Game Day (Wii, R59E4Q)          -> /submit.php
//   - Elite Penguin Force (DS, CLPE)               -> /submit_uk.php
//   - Elite Penguin Force: Herbert's Revenge (CY9E)-> /submit_uk.php
// Run: node server/server.mjs
//
// - DNS on UDP 53: sends the games' online hostnames to this PC and forwards
//   everything else to UPSTREAM_DNS.
// - HTTP on TCP 80 + SSL 3.0 on TCP 443: Nintendo WFC NAS (/ac), profanity
//   (/pr), Club Penguin console API (both games), and a logging catch-all for
//   the Disney DGamer endpoints (not implemented yet).
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { createSsl3Server } = require('./ssl3.js');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 80);
const HOST = process.env.HOST || '0.0.0.0';
const DNS_PORT = Number(process.env.DNS_PORT || 53);
const DNS_UPSTREAM = process.env.UPSTREAM_DNS || '8.8.8.8';
const SSL_PORT = Number(process.env.SSL_PORT || 443);
const LOG_DIR = path.join(ROOT, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG = path.join(LOG_DIR, 'requests.jsonl');
const DNS_LOG = path.join(LOG_DIR, 'dns.log');

// Console output on a worker thread so a stalled Windows console cannot freeze us.
let consoleWorker = null;
try {
  consoleWorker = new Worker(path.join(ROOT, 'console-sink.cjs'));
  consoleWorker.on('error', () => { consoleWorker = null; });
  consoleWorker.unref();
} catch (e) { consoleWorker = null; }
function clog(...parts) {
  const line = parts.map((p) => (typeof p === 'string' ? p : String(p))).join(' ');
  if (consoleWorker) consoleWorker.postMessage(line);
  else console.log(line);
}

// Hostnames served by this PC. Suffix entries match the domain and subdomains.
const REDIRECT_EXACT = new Set(['naswii.nintendowifi.net', 'nas.nintendowifi.net']);
const REDIRECT_SUFFIXES = ['nintendowifi.net', 'disney.go.com', 'go.com', 'disney.com', 'dgamer.com', 'clubpenguin.com'];

function isRedirectHost(name) {
  if (REDIRECT_EXACT.has(name)) return true;
  return REDIRECT_SUFFIXES.some((s) => name === s || name.endsWith('.' + s));
}

// ---------------------------------------------------------------------------
// DWC (Nintendo WFC) helpers
// ---------------------------------------------------------------------------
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
function writeDwcReply(res, reply) {
  const parts = Object.keys(reply).map((k) => `${k}=${b64dwcEncode(Buffer.from(String(reply[k]), 'latin1'))}`);
  const body = Buffer.concat([Buffer.from(parts.join('&'), 'latin1'), Buffer.from([0])]);
  res.writeHead(200, { 'content-type': 'text/plain', 'content-length': body.length });
  res.end(body);
}

function handleAc(req, res, body, log) {
  const f = parseDwcForm(body.toString('latin1'));
  const rawAction = f.action ? f.action.toString('latin1') : '';
  const action = rawAction.toLowerCase(); // DS DWC sends e.g. "SVCLOC" in upper case
  log.action = rawAction;
  log.fields = {};
  for (const [k, v] of Object.entries(f)) {
    log.fields[k] = k === 'ingamesn' || k === 'words' || k === 'devname' ? v.toString('utf16le') : v.toString('latin1');
  }
  const datetime = dwcDatetime();

  if (action === 'login') {
    const userid = f.userid ? f.userid.toString('latin1') : '0';
    const challenge = crypto.randomBytes(6).toString('hex').slice(0, 8);
    const token = f.token ? 'NDS' + b64dwcEncode(f.token) : 'NDS' + b64dwcEncode(crypto.randomBytes(64));
    const reply = { retry: '0', returncd: '001', datetime, locator: 'gamespy.com', challenge, userid, token };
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
    const reply = { retry: '0', datetime, returncd: '007', statusdata: 'Y', servicetoken: 'NDS/SVCLOC/TOKEN', svchost: 'n/a' };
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
  // Wii sends UTF-16BE tab-separated words; accept all words as clean.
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

// ---------------------------------------------------------------------------
// Club Penguin DS account API (console.clubpenguin.com/submit_uk.php)
// CPEF (CLPE) + Herbert's Revenge (CY9E): multipart/form-data or url-encoded
// POST with plain-text replies.
//   RequestID 8 = ACCOUNT_VALIDATION (UserName, Password) -> "001" on success,
//                 empty reply on failure (unknown username)
//   RequestID 2 = UPLOAD_COINS (UserName, Amount) -> str(amount)
//   RequestID 3 = ONLINE_POLL -> poll text
//   RequestID 4 = POLL_SELECT (PollSelection) -> "25%"
//   RequestID 5 = NEWSLETTER -> topStory_tips_joke_icon1_icon2_icon3
//   RequestID 9 = DOWNLOAD_NEWSLETTER -> 10592-byte 4bpp image:
//                 32-byte BGR555 palette (16 colours) + 10560-byte 220x96 bitmap
//   RequestID 7 = MISSION_DOWNLOAD -> downloadable mission archive (< 0xC860 bytes),
//                 written by the game to /download.arc and stored in the save at 0x100
// Accounts are the Waddle Forever penguins: any password is accepted for a
// Waddle Forever penguin name (same as all servers), unknown names fail.
// ---------------------------------------------------------------------------
const WF_DATA_DIR = process.env.WF_DATA_DIR || path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'WaddleForever', 'data', 'penguins');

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

function ints(text) {
  return String(text || '').split('_').map((p) => parseInt(p, 10) || 0);
}

function mergeMax(oldArr, newArr) {
  const n = Math.max(oldArr.length, newArr.length);
  const out = [];
  for (let i = 0; i < n; i++) out[i] = Math.max(oldArr[i] || 0, newArr[i] || 0);
  return out;
}

const ACCOUNTS = loadWaddleAccounts();

// The DS sends submit_uk.php as multipart/form-data (one part per field, each
// with Content-Type: application/octet-stream and raw bytes as the value).
function parseMultipartForm(body, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) return null;
  const boundary = Buffer.from('--' + (m[1] || m[2]).trim(), 'latin1');
  const fields = {};
  let pos = body.indexOf(boundary);
  while (pos >= 0) {
    let start = pos + boundary.length;
    if (body[start] === 0x2d && body[start + 1] === 0x2d) break; // closing "--"
    const next = body.indexOf(boundary, start);
    if (next < 0) break;
    let part = body.subarray(start, next);
    if (part[0] === 0x0d && part[1] === 0x0a) part = part.subarray(2);
    const hdrEnd = part.indexOf('\r\n\r\n');
    if (hdrEnd >= 0) {
      const headers = part.subarray(0, hdrEnd).toString('latin1');
      let content = part.subarray(hdrEnd + 4);
      if (content.length >= 2 && content[content.length - 2] === 0x0d && content[content.length - 1] === 0x0a) {
        content = content.subarray(0, content.length - 2);
      }
      const nm = /name="([^"]*)"/i.exec(headers);
      if (nm) fields[nm[1]] = content.toString('utf8');
    }
    pos = next;
  }
  return fields;
}

function parseSubmitFields(req, body) {
  const ct = String(req.headers['content-type'] || '');
  if (/^multipart\/form-data/i.test(ct)) {
    const f = parseMultipartForm(body, ct);
    if (f) return f;
  }
  return parseUrlEncodedForm(body.toString('latin1'));
}

function sendText(res, text) {
  const body = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
  res.writeHead(200, { 'content-type': 'text/plain', 'content-length': body.length });
  res.end(body);
}

function sendBinary(res, body) {
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length });
  res.end(body);
}

// ---------------------------------------------------------------------------
// Custom online polls (RequestID 3 = get poll, RequestID 4 = vote + results)
//
// Polls live in server/polls.json and are re-read on every request, so
// editing the file takes effect without restarting the server:
//   {
//     "active": 0,
//     "polls": [
//       { "question": "...", "answers": ["...", "..."], "votes": [0, 0] }
//     ]
//   }
// A poll has a question and 1-4 answers (max 4 shown by the game UI). Use
// either "votes" (the server increments the chosen answer and computes the
// percentages) or "percentages" (fixed results, e.g. [50, 50]).
//
// Protocol (discovered from the game's response parser):
//   RequestID 3 reply: <question>_<answer1>_<answer2>...  ('_' separated;
//     first field = poll question, the rest = answer choices)
//   RequestID 4 sends PollSelection = 0-based answer index (0..3); reply:
//     <pct1>_<pct2>...  (one integer percentage per answer, displayed as n%)
// Underscores are not allowed inside poll text (they are the field delimiter);
// they are replaced with spaces.
// ---------------------------------------------------------------------------
const POLLS_PATH = path.join(ROOT, 'polls.json');
const DEFAULT_POLLS = {
  active: 0,
  polls: [
    {
      question: 'What is your favourite Elite Penguin Force minigame?',
      answers: ['Ice Fishing', 'Cart Surfer', 'Dance Challenge', 'Jet Pack'],
      votes: [0, 0, 0, 0],
    },
  ],
};

function cleanPollText(v) {
  return String(v == null ? '' : v).replace(/_/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
}

function ensurePollsFile() {
  if (!fs.existsSync(POLLS_PATH)) {
    fs.writeFileSync(POLLS_PATH, JSON.stringify(DEFAULT_POLLS, null, 2) + '\n');
  }
}

function loadPollsConfig() {
  ensurePollsFile();
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(POLLS_PATH, 'utf8')); } catch (e) { cfg = null; }
  let list = [];
  let active = 0;
  if (Array.isArray(cfg)) list = cfg;
  else if (cfg && Array.isArray(cfg.polls)) { list = cfg.polls; active = Number(cfg.active) || 0; }
  else if (cfg && typeof cfg === 'object' && cfg.question) list = [cfg];
  if (!list.length) { list = DEFAULT_POLLS.polls; active = 0; }
  const idx = ((Math.trunc(active) % list.length) + list.length) % list.length;
  const raw = list[idx] || {};
  const answers = (Array.isArray(raw.answers) ? raw.answers : []).slice(0, 4).map(cleanPollText).filter((s) => s.length);
  const question = cleanPollText(raw.question) || 'Poll';
  return { cfg, list, idx, active: raw, question, answers };
}

function pollPercentages(poll, answers) {
  const n = answers.length;
  let pct = new Array(n).fill(0);
  if (Array.isArray(poll.votes) && poll.votes.length) {
    const votes = poll.votes.map((v) => Math.max(0, Number(v) || 0));
    while (votes.length < n) votes.push(0);
    const total = votes.slice(0, n).reduce((a, b) => a + b, 0);
    if (total > 0) {
      for (let i = 0; i < n; i++) pct[i] = Math.floor((votes[i] / total) * 100 + 0.5);
      const diff = 100 - pct.reduce((a, b) => a + b, 0);
      if (diff !== 0) {
        let k = 0;
        for (let i = 1; i < n; i++) if (pct[i] > pct[k]) k = i;
        pct[k] = Math.max(0, Math.min(100, pct[k] + diff));
      }
    }
  } else if (Array.isArray(poll.percentages)) {
    pct = poll.percentages.slice(0, n).map((v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0))));
    while (pct.length < n) pct.push(0);
  }
  return pct;
}

function handlePollRequest(requestId, f, log) {
  const conf = loadPollsConfig();
  const { question, answers } = conf;
  if (requestId === '3') {
    const reply = [question, ...answers].join('_');
    log.reply = { ok: true, requestId, poll: question, answers, body: reply };
    return reply;
  }
  // RequestID 4: PollSelection is the 0-based answer index sent by the poll screen.
  const selection = parseInt(String(f.PollSelection != null ? f.PollSelection : '').trim(), 10);
  const poll = conf.active;
  if (Array.isArray(poll.votes)) {
    if (Number.isInteger(selection) && selection >= 0 && selection < answers.length) {
      while (poll.votes.length < answers.length) poll.votes.push(0);
      poll.votes[selection] = (Number(poll.votes[selection]) || 0) + 1;
      try {
        if (Array.isArray(conf.cfg)) conf.cfg[conf.idx] = poll;
        else if (conf.cfg && Array.isArray(conf.cfg.polls)) conf.cfg.polls[conf.idx] = poll;
        else conf.cfg = poll;
        fs.writeFileSync(POLLS_PATH, JSON.stringify(conf.cfg, null, 2) + '\n');
      } catch (e) { log.pollWriteError = String(e); }
    }
  }
  const pct = pollPercentages(poll, answers);
  const reply = pct.join('_');
  log.reply = { ok: true, requestId, poll: question, selection: Number.isInteger(selection) ? selection : null, percentages: pct, body: reply };
  return reply;
}

// ---------------------------------------------------------------------------
// Downloadable newsletter (RequestID 5 = text + icons, RequestID 9 = image)
//
// The DS stores the newsletter in the save file as a 0x2CF0-byte block:
//   0x000..0x12B  Top Story    (UTF-16LE, max 150 chars)
//   0x12C..0x257  Tips         (UTF-16LE, max 150 chars)
//   0x258..0x383  Joke         (UTF-16LE, max 150 chars)
//   0x384..0x38F  3 x u32 icon IDs  (NewsIcons/<id>)
//   0x390..0x52F  16 x u16 BGR555 palette
//   0x530..0x2CEF 220x96 4bpp bitmap (low nibble = left pixel, 10560 bytes)
// The server sends the text fields in RequestID 5 as:
//   <topStory>_<tips>_<joke>_<icon1>_<icon2>_<icon3>
// and the last 10592 bytes (palette + bitmap) as the raw RequestID 9 reply.
// Edit newsletter.json to change the text/icons; newsletter-image.bin holds the
// image (rebuild it with tools/build_newsletter.mjs, which uses Club Penguin
// Times issue #274 text/artwork from the Waddle Forever files).
// ---------------------------------------------------------------------------
const NEWSLETTER_PATH = path.join(ROOT, 'newsletter.json');
const NEWSLETTER_IMAGE_PATH = path.join(ROOT, 'newsletter-image.bin');
const NEWSLETTER_IMAGE_SIZE = 10592;
const DEFAULT_NEWSLETTER = {
  topStory: 'The Director needs YOU. Have you received an invitation to be part of the Elite Penguin Force? Accept the challenge and report for duty!',
  tips: "Red puffles love to get in on all the action of Catchin' Waves.",
  joke: "Q. What is a skunk's favorite sandwich? A. Peanut butter and smelly!",
  icons: [5, 11, 16],
};

function cleanNewsletterText(v) {
  return String(v == null ? '' : v)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/_/g, ' ')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
}

function cleanIconIndex(v, fallback) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(99, n));
}

function loadNewsletterConfig() {
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(NEWSLETTER_PATH, 'utf8')); } catch (e) { cfg = null; }
  if (!cfg || typeof cfg !== 'object') cfg = DEFAULT_NEWSLETTER;
  const topStory = cleanNewsletterText(cfg.topStory != null ? cfg.topStory : cfg.top_story) || DEFAULT_NEWSLETTER.topStory;
  const tips = cleanNewsletterText(cfg.tips != null ? cfg.tips : cfg.tipsAndSecrets) || DEFAULT_NEWSLETTER.tips;
  const joke = cleanNewsletterText(cfg.joke) || DEFAULT_NEWSLETTER.joke;
  const rawIcons = Array.isArray(cfg.icons) ? cfg.icons : DEFAULT_NEWSLETTER.icons;
  const icons = [0, 1, 2].map((i) => cleanIconIndex(rawIcons[i], DEFAULT_NEWSLETTER.icons[i]));
  return { topStory, tips, joke, icons };
}

let newsletterImageCache = { mtimeMs: -1, buf: null };
function fallbackNewsletterImage() {
  // Solid teal image with a valid 16-colour palette, used only if the .bin is missing.
  const buf = Buffer.alloc(NEWSLETTER_IMAGE_SIZE);
  for (let i = 0; i < 16; i++) buf.writeUInt16LE(i === 0 ? 0x7c1f : 0x7fff, i * 2);
  return buf;
}
function loadNewsletterImage() {
  try {
    const st = fs.statSync(NEWSLETTER_IMAGE_PATH);
    if (st.size === NEWSLETTER_IMAGE_SIZE) {
      if (!newsletterImageCache.buf || newsletterImageCache.mtimeMs !== st.mtimeMs) {
        newsletterImageCache = { mtimeMs: st.mtimeMs, buf: fs.readFileSync(NEWSLETTER_IMAGE_PATH) };
      }
      return newsletterImageCache.buf;
    }
  } catch (e) {}
  return fallbackNewsletterImage();
}

// ---------------------------------------------------------------------------
// Downloadable mission (RequestID 7)
//
// The reply is the raw mission archive (the same format as /download.arc,
// ending in a CRC32). The game writes it to /download.arc and copies it into
// the save at 0x100; the archive must be smaller than 0xC860 bytes. The default
// mission.arc is "The Puffle Pranksters" downloadable mission, extracted from
// the preserved DLC save released with TASVideos movie #8393.
// ---------------------------------------------------------------------------
const MISSION_ARC_PATH = path.join(ROOT, 'mission.arc');
const MISSION_ARC_MAX = 0xc860;

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (~c) >>> 0;
}

let missionArcCache = { mtimeMs: -1, buf: null };
function loadMissionArc() {
  try {
    const st = fs.statSync(MISSION_ARC_PATH);
    if (st.size > 8 && st.size < MISSION_ARC_MAX) {
      if (!missionArcCache.buf || missionArcCache.mtimeMs !== st.mtimeMs) {
        const buf = fs.readFileSync(MISSION_ARC_PATH);
        const stored = buf.readUInt32LE(buf.length - 4);
        if (crc32(buf.subarray(0, buf.length - 4)) !== stored) {
          console.log('mission.arc CRC mismatch, serving empty archive');
          return Buffer.alloc(0);
        }
        missionArcCache = { mtimeMs: st.mtimeMs, buf };
      }
      return missionArcCache.buf;
    }
  } catch (e) {}
  return Buffer.alloc(0);
}

function handleSubmitUk(req, res, body, log) {
  // DS games: CPEF (CLPE) and Herbert's Revenge (CY9E) share submit_uk.php.
  log.game = 'cpef/cpehr';
  const f = parseSubmitFields(req, body);
  log.fields = f;
  const rawRequestId = f.RequestID != null ? f.RequestID : (f.requestId != null ? f.requestId : '');
  const requestId = String(parseInt(String(rawRequestId).trim(), 10) || 0);
  const user = String(f.UserName != null ? f.UserName : (f.Username != null ? f.Username : '')).trim().toLowerCase();
  const password = f.Password != null ? f.Password : '';
  const lookup = () => (user ? (ACCOUNTS[user] || findWaddleAccount(user)) : null);
  const permOk = (acc) => acc && (acc.pw == null || acc.pw === password);

  if (requestId === '8') {
    // ACCOUNT_VALIDATION (CPEF) / account validation (CY9E):
    // "001" on success (nonzero for CY9E's atoi check), empty on failure.
    const acc = lookup();
    if (!permOk(acc)) {
      log.reply = { ok: false, requestId, error: acc ? 'wrong password' : 'unknown username', body: '' };
      sendText(res, '');
      return;
    }
    log.reply = { ok: true, requestId, user: acc.name, body: '001' };
    sendText(res, '001');
    return;
  }
  if (requestId === '1') {
    // Progression upload (CPEF and CY9E). CPEF ignores the body; CY9E
    // requires atoi(reply) != 0, so reply "1" works for both.
    const acc = lookup();
    const valid = permOk(acc);
    const reply = valid ? '1' : '0';
    log.reply = { ok: valid, requestId, user: valid ? acc.name : null, progression: f.ProgressionData != null ? String(f.ProgressionData).slice(0, 160) : '', body: reply };
    sendText(res, reply);
    return;
  }
  if (requestId === '2') {
    // UPLOAD_COINS: add Amount to the Waddle Forever penguin and save it.
    const acc = lookup();
    if (!permOk(acc)) {
      log.reply = { ok: false, requestId, error: acc ? 'wrong password' : 'unknown username', body: '' };
      sendText(res, '');
      return;
    }
    refreshAccount(acc);
    const amount = parseInt(f.Amount || '0', 10) || 0;
    acc.coins += amount;
    saveAccount(acc);
    const reply = String(amount);
    log.reply = { ok: true, requestId, user: acc.name, coins: acc.coins, body: reply };
    sendText(res, reply);
    return;
  }
  if (requestId === '10') {
    // CY9E ITEM_SYNC: Length=12 and Items=<12 bits>; reply must be 12 chars.
    // Echo the client's item bits so nothing is added/removed.
    const acc = lookup();
    const valid = permOk(acc);
    const sent = String(f.Items != null ? f.Items : '');
    const reply = valid && /^[01]{12}$/.test(sent) ? sent : '000000000000';
    log.reply = { ok: valid, requestId, user: valid ? acc.name : null, length: f.Length != null ? String(f.Length) : '', items: sent, body: reply };
    sendText(res, reply);
    return;
  }
  if (requestId === '3' || requestId === '4') {
    const reply = handlePollRequest(requestId, f, log);
    sendText(res, reply);
    return;
  }
  if (requestId === '5') {
    // NEWSLETTER: metadata/text; the game parses 3 strings + 3 icon numbers.
    const conf = loadNewsletterConfig();
    const reply = [conf.topStory, conf.tips, conf.joke, ...conf.icons].join('_');
    log.reply = { ok: true, requestId, newsletter: conf, body: reply };
    sendText(res, reply);
    return;
  }
  if (requestId === '9') {
    // DOWNLOAD_NEWSLETTER: raw 10592-byte palette + 4bpp bitmap.
    const img = loadNewsletterImage();
    log.reply = { ok: true, requestId, bytes: img.length, sha256: crypto.createHash('sha256').update(img).digest('hex').slice(0, 16) };
    sendBinary(res, img);
    return;
  }
  if (requestId === '7') {
    // MISSION_DOWNLOAD: raw downloadable mission archive (< 0xC860 bytes).
    const arc = loadMissionArc();
    log.reply = { ok: arc.length > 0, requestId, bytes: arc.length, sha256: arc.length ? crypto.createHash('sha256').update(arc).digest('hex').slice(0, 16) : null };
    if (arc.length) sendBinary(res, arc);
    else sendText(res, '');
    return;
  }
  log.reply = { ok: false, requestId, error: 'unsupported RequestID', body: '' };
  sendText(res, '');
}

// ---------------------------------------------------------------------------
// Club Penguin Game Day (Wii) account API (console.clubpenguin.com/submit.php)
// url-encoded POST, plain-text replies.
//   RequestID 5  = VerifyPlayer (Username, Password) -> "1" success, "ID_ERROR"
//   RequestID 10 = UploadPenguinData (ItemData/HiScoreData/ProgressionData/
//                  AchievementData) -> 59 underscore-joined ints
//   RequestID 1  = UploadCoin (Amount) -> amount text; added to Waddle Forever
// ---------------------------------------------------------------------------
function handleSubmit(req, res, body, log) {
  log.game = 'cpgd';
  const f = parseUrlEncodedForm(body.toString('latin1'));
  log.fields = f;
  const requestId = f.RequestID || '';
  const user = String(f.Username || '').trim().toLowerCase();
  const password = f.Password || '';
  const acc = user ? (ACCOUNTS[user] || findWaddleAccount(user)) : null;
  if (!acc || (acc.pw != null && acc.pw !== password)) {
    log.reply = { ok: false, requestId, error: acc ? 'wrong password' : 'unknown username', body: 'ID_ERROR' };
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ID_ERROR');
    return;
  }
  refreshAccount(acc);
  let bodyText;
  if (requestId === '5') {
    // VerifyPlayer: account/password validated above; reply must be integer 1.
    bodyText = '1';
  } else if (requestId === '10') {
    // UploadPenguinData: merge the incoming data into the account.
    acc.items = mergeMax(acc.items, ints(f.ItemData));
    acc.hiscores = mergeMax(acc.hiscores, ints(f.HiScoreData));
    acc.progression = mergeMax(acc.progression, ints(f.ProgressionData));
    acc.achievements = mergeMax(acc.achievements, ints(f.AchievementData));
    const grant = (acc.grant_items || new Array(38).fill(0)).slice(0, 38).concat(new Array(Math.max(0, 38 - (acc.grant_items || []).length)).fill(0));
    const items = (acc.items || new Array(38).fill(0)).slice(0, 38).concat(new Array(Math.max(0, 38 - (acc.items || []).length)).fill(0));
    const owned = [];
    for (let i = 0; i < 38; i++) owned.push(items[i] || grant[i] ? 1 : 0);
    const colour = parseInt(acc.colour, 10) || 1;
    bodyText = [String(colour)].concat(owned.map(String)).concat(new Array(20).fill('1')).join('_');
  } else if (requestId === '1') {
    // UploadCoin.
    const amount = parseInt(f.Amount || '0', 10) || 0;
    acc.coins += amount;
    saveAccount(acc);
    bodyText = String(amount);
  } else {
    bodyText = '1';
  }
  log.reply = { ok: true, requestId, user: acc.name, body: bodyText };
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(bodyText);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
function handle(req, res) {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    const entry = {
      at: new Date().toISOString(),
      method: req.method,
      url: req.url,
      host,
      headers: req.headers,
      bodyText: body.toString('latin1'),
    };
    try {
      if (req.url === '/ac') {
        handleAc(req, res, body, entry);
      } else if (req.url === '/pr') {
        handlePr(req, res, body, entry);
      } else if (req.url.split('?')[0] === '/submit_uk.php') {
        handleSubmitUk(req, res, body, entry);
      } else if (req.url.split('?')[0] === '/submit.php') {
        handleSubmit(req, res, body, entry);
      } else if (/conntest/i.test(host || '') || /conntest/.test(req.url)) {
        // WFC connection test
        entry.reply = { ok: true, conntest: true };
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
      } else {
        // Unknown endpoint (e.g. DGamer / Disney APIs not implemented yet).
        entry.reply = { ok: false, note: 'unhandled' };
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('');
      }
    } catch (e) {
      console.error('handler error', e);
      entry.error = String(e);
      try { res.writeHead(500, { 'content-type': 'text/plain' }); res.end(''); } catch {}
    }
    fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
    clog(new Date().toISOString().slice(11, 19), req.method, host + req.url, body.length, 'bytes',
      entry.action ? `action=${entry.action}` : '', entry.reply ? `-> ${JSON.stringify(entry.reply).slice(0, 120)}` : '');
  });
}

const RAW_LOG = path.join(LOG_DIR, 'raw.log');
function logRaw(line) {
  try { fs.appendFileSync(RAW_LOG, line + '\n'); } catch {}
  clog(line);
}
function traceConnection(port) {
  return (sock) => {
    const id = `${sock.remoteAddress}:${sock.remotePort}`;
    const started = Date.now();
    logRaw(`${new Date().toISOString()} TCP${port} OPEN ${id}`);
    sock.on('close', () => logRaw(`${new Date().toISOString()} TCP${port} CLOSE ${id} after ${Date.now() - started}ms`));
    sock.on('error', (e) => logRaw(`${new Date().toISOString()} TCP${port} ERROR ${id} ${e.code || e.message}`));
  };
}

const httpServer = http.createServer(handle);
httpServer.on('connection', traceConnection(PORT));
httpServer.listen(PORT, HOST, () => {
  console.log(`club-penguin-server listening on http://${HOST}:${PORT}`);
});

// The DS DWC library talks to nas.nintendowifi.net over SSL 3.0 with RC4
// ciphers (see ssl3.js). Serve the same HTTP handler over that handshake.
// Later the Club Penguin login screen connects to console.clubpenguin.com with
// the same SSL 3.0 stack. The DS client sends no SNI, so the server picks the
// leaf certificate from the hostname the console last resolved via our DNS.
const lastHostByIp = new Map();
const SSL_KEY_PATH = path.join(ROOT, 'certs', 'server.key');
const SSL_CERT_PATH = path.join(ROOT, 'certs', 'server.crt');
const CERTS_DIR = path.join(ROOT, 'certs');
const CA_CHAIN_PATH = path.join(CERTS_DIR, 'clientca.pem');
const caChain = fs.existsSync(CA_CHAIN_PATH) ? [fs.readFileSync(CA_CHAIN_PATH)] : [];

function readLeafSpec(prefix) {
  const keyPath = path.join(CERTS_DIR, prefix + '.key');
  const certPath = path.join(CERTS_DIR, prefix + '.crt');
  if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) return null;
  return { key: fs.readFileSync(keyPath, 'utf8'), cert: fs.readFileSync(certPath, 'utf8'), chain: caChain, label: prefix };
}
const nasSpec = readLeafSpec('nas-leaf');
const clubSpec = readLeafSpec('club-leaf');
const fallbackSpec = (!nasSpec && !clubSpec && fs.existsSync(SSL_KEY_PATH) && fs.existsSync(SSL_CERT_PATH))
  ? { key: fs.readFileSync(SSL_KEY_PATH, 'utf8'), cert: fs.readFileSync(SSL_CERT_PATH, 'utf8'), chain: [], label: 'self-signed' }
  : null;
const defaultSpec = nasSpec || clubSpec || fallbackSpec;

// A leaf for any other hostname the game visits over SSL (e.g. Disney DGamer),
// generated on demand and signed by the same "Wii NWC Prod 1" CA.
const hostSpecs = new Map();
const opensslPath = [process.env.OPENSSL, 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe']
  .find((p) => p && (p === 'openssl' || fs.existsSync(p))) || 'openssl';
let caKeyPemPath = null;
function ensureHostSpec(host) {
  host = String(host || '').toLowerCase();
  if (!host || !/^[a-z0-9.-]+$/.test(host)) return null;
  if (hostSpecs.has(host)) return hostSpecs.get(host);
  if (!nasSpec || !fs.existsSync(path.join(CERTS_DIR, 'clientcakey.pem'))) return null;
  try {
    const dir = path.join(CERTS_DIR, 'hosts');
    fs.mkdirSync(dir, { recursive: true });
    const keyPath = path.join(dir, host + '.key');
    const crtPath = path.join(dir, host + '.crt');
    if (!fs.existsSync(caKeyPemPath || '')) {
      caKeyPemPath = path.join(dir, '_clientca.key');
      const der = fs.readFileSync(path.join(CERTS_DIR, 'clientcakey.pem'));
      let pem;
      try { pem = crypto.createPrivateKey(der).export({ type: 'pkcs1', format: 'pem' }); }
      catch (e) { pem = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs1' }).export({ type: 'pkcs1', format: 'pem' }); }
      fs.writeFileSync(caKeyPemPath, pem);
    }
    if (!fs.existsSync(keyPath) || !fs.existsSync(crtPath)) {
      const cnf = path.join(dir, host + '.cnf');
      const csr = path.join(dir, host + '.csr');
      const ext = path.join(dir, host + '.ext');
      fs.writeFileSync(cnf, ['[req]', 'distinguished_name = dn', 'prompt = no', '[dn]',
        'C = US', 'ST = Washington', 'L = Redmond', 'O = Nintendo of America Inc.',
        'OU = Nintendo Wifi Network', `CN = ${host}`, ''].join('\r\n'));
      fs.writeFileSync(ext, ['basicConstraints = CA:FALSE',
        'keyUsage = critical, digitalSignature, keyEncipherment',
        'extendedKeyUsage = serverAuth', `subjectAltName = DNS:${host}`, ''].join('\n'));
      let r = spawnSync(opensslPath, ['genrsa', '-out', keyPath, '1024'], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('genrsa: ' + (r.error ? r.error.message : r.stderr));
      r = spawnSync(opensslPath, ['req', '-new', '-key', keyPath, '-config', cnf, '-out', csr], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('req: ' + (r.error ? r.error.message : r.stderr));
      const serial = String(100 + Math.floor(Math.random() * 1000000));
      r = spawnSync(opensslPath, ['x509', '-req', '-in', csr,
        '-CA', path.join(CERTS_DIR, 'clientca.pem'), '-CAkey', caKeyPemPath,
        '-set_serial', serial, '-not_before', '20000101000000Z', '-not_after', '20491231235959Z',
        '-sha1', '-extfile', ext, '-out', crtPath], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('x509: ' + (r.error ? r.error.message : r.stderr));
    }
    const spec = { key: fs.readFileSync(keyPath, 'utf8'), cert: fs.readFileSync(crtPath, 'utf8'), chain: caChain, label: host };
    hostSpecs.set(host, spec);
    return spec;
  } catch (e) {
    console.log('cert gen failed for', host, e.message);
    return null;
  }
}

function resolveIdentity(remoteAddress) {
  const ip = String(remoteAddress || '').replace(/^::ffff:/, '');
  const last = lastHostByIp.get(ip);
  const host = last ? last.host : 'nas.nintendowifi.net';
  if (/(^|\.)nintendowifi\.net$/i.test(host) && nasSpec) return nasSpec;
  if (/(^|\.)clubpenguin\.com$/i.test(host) && clubSpec) return clubSpec;
  return ensureHostSpec(host) || defaultSpec;
}

if (defaultSpec) {
  try {
    const ssl3 = createSsl3Server({
      resolveIdentity,
      route: handle,
      onLog: (line) => logRaw(`${new Date().toISOString()} ${line}`),
      onError: (e) => logRaw(`${new Date().toISOString()} SSL3-ERR ${e && e.message ? e.message : e}`),
    });
    ssl3.on('error', (e) => console.log(`SSL3 port ${SSL_PORT} not opened:`, e.code || e.message));
    ssl3.listen(SSL_PORT, HOST, () => {
      console.log(`server SSL3 (RC4-MD5/RC4-SHA) listening on tcp ${HOST}:${SSL_PORT} (certs: ${[nasSpec, clubSpec, fallbackSpec].filter(Boolean).map((s) => s.label).join(', ') || 'on-demand'})`);
    });
  } catch (e) {
    console.log('SSL3 listener failed:', e.message);
  }
} else {
  console.log('no certificate in server/certs, SSL on 443 disabled');
}

// ---------------------------------------------------------------------------
// DNS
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
      const score = /^192\.168\./.test(a.address) ? 3 : /^10\./.test(a.address) ? 2 : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address) ? 1 : 0;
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
  return { name: labels.join('.').toLowerCase(), qtype: buf.readUInt16BE(off), qclass: buf.readUInt16BE(off + 2), end: off + 4 };
}
function buildDnsReply(query, q, answers, rcode = 0, aa = false) {
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  let flags = 0x8000;
  if (aa) flags |= 0x0400;
  if (query.length >= 4 && query[2] & 0x01) flags |= 0x0100;
  flags |= 0x0080 | (rcode & 0x0f);
  header.writeUInt16BE(flags, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(answers.length, 6);
  return Buffer.concat([header, query.subarray(12, q.end), ...answers]);
}
function makeARecord(namePtrBuf, ip, ttl = 60) {
  const rec = Buffer.alloc(16);
  namePtrBuf.copy(rec, 0, 0, 2);
  rec.writeUInt16BE(1, 2);
  rec.writeUInt16BE(1, 4);
  rec.writeUInt32BE(ttl, 6);
  rec.writeUInt16BE(4, 10);
  ipv4ToBuf(ip).copy(rec, 12);
  return rec;
}
function dnsLog(line) {
  clog(line);
  try { fs.appendFileSync(DNS_LOG, `${new Date().toISOString()} ${line}\n`); } catch {}
}

const dnsSocket = dgram.createSocket('udp4');
dnsSocket.on('message', (msg, rinfo) => {
  if (msg.length < 12) return;
  const q = parseDnsQuestion(msg);
  if (!q) return;
  if (isRedirectHost(q.name)) {
    lastHostByIp.set(String(rinfo.address || '').replace(/^::ffff:/, ''), { host: q.name, at: Date.now() });
    const ptr = Buffer.from([0xc0, 0x0c]);
    let reply;
    if (q.qtype === 1) {
      reply = buildDnsReply(msg, q, [makeARecord(ptr, LAN_IP)], 0, true);
      dnsLog(`DNS ${rinfo.address} ${q.name} A -> ${LAN_IP}`);
    } else {
      reply = buildDnsReply(msg, q, [], 0, true);
      dnsLog(`DNS ${rinfo.address} ${q.name} type=${q.qtype} -> (none)`);
    }
    dnsSocket.send(reply, rinfo.port, rinfo.address);
    return;
  }
  // Forward everything else to upstream.
  const upstream = dgram.createSocket('udp4');
  const timer = setTimeout(() => {
    try { upstream.close(); } catch {}
    try { dnsSocket.send(buildDnsReply(msg, q, [], 2), rinfo.port, rinfo.address); } catch {}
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
dnsSocket.on('error', (e) => console.log(`server DNS not started: ${e.code || e.message} (UDP ${DNS_PORT})`));
dnsSocket.bind(DNS_PORT, HOST, () => {
  console.log(`server DNS listening on udp ${HOST}:${DNS_PORT} (upstream ${DNS_UPSTREAM})`);
  console.log(`  redirecting *.nintendowifi.net / *.disney.go.com / *.go.com / *.disney.com / *.dgamer.com / *.clubpenguin.com -> ${LAN_IP}`);
  console.log(`  set the DS's primary DNS to ${LAN_IP}`);
});
