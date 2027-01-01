const http = require('http');
const body = 'ProductID=2&SessionID=0017ab08b287&SVLToken=NDS/SVCLOC/TOKEN&Mode=live&RequestID=1&Username=Testuser&Password=testpass&Amount=50';
const req = http.request({
  host: '127.0.0.1', port: 8080, path: '/submit.php', method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) }
}, (res) => {
  let d = '';
  res.on('data', c => d += c);
  res.on('end', () => { console.log('STATUS', res.statusCode); console.log('REPLY', d); });
});
req.on('error', console.error);
req.end(body);
