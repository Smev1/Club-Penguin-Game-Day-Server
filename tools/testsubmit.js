const http = require('http');
const fs = require('fs');
const es = fs.readFileSync('cpgd-server/logs/requests.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
const e = es.find(x => x.url === '/submit.php');
if (!e) { console.log('no submit.php entry'); process.exit(1); }
const body = Buffer.from(e.bodyHex, 'hex');
const req = http.request({
  host: '127.0.0.1', port: 8080, path: '/submit.php', method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': body.length }
}, (res) => {
  let d = '';
  res.on('data', c => d += c);
  res.on('end', () => { console.log('STATUS', res.statusCode); console.log('REPLY', d); });
});
req.on('error', console.error);
req.end(body);
