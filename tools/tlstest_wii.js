// Test whether Node's TLS server answers the exact SSLv2-format ClientHello
// captured from the Wii (console.clubpenguin.com:443).
const fs = require('fs');
const net = require('net');
const https = require('https');
const path = require('path');

const root = path.join(__dirname, '..');
const key = fs.readFileSync(path.join(root, 'cpgd-server', 'certs', 'server.key'));
const cert = fs.readFileSync(path.join(root, 'cpgd-server', 'certs', 'server.crt'));

const wiiHello = Buffer.from('802b01030100120000001000003500002f00000a00000900000500000417b846a4055e9ffec011d57b63a7e13f', 'hex');

const server = https.createServer({
  key, cert,
  minVersion: 'TLSv1',
  maxVersion: 'TLSv1.2',
  ciphers: 'AES256-SHA:AES128-SHA:DES-CBC3-SHA:DES-CBC-SHA:RC4-SHA:RC4-MD5:ALL:@SECLEVEL=0',
  honorCipherOrder: true,
  requestCert: false,
}, (req, res) => {
  console.log('HTTP REQUEST', req.method, req.url, req.httpVersion);
  res.end('hello from node tls');
});
server.on('tlsClientError', (err, sock) => console.log('tlsClientError:', err.code, err.message));
server.on('secureConnection', (sock) => console.log('secureConnection:', sock.getProtocol(), sock.getCipher() && sock.getCipher().name));

server.listen(18443, '127.0.0.1', () => {
  const c = net.connect(18443, '127.0.0.1', () => {
    c.write(wiiHello);
  });
  let got = Buffer.alloc(0);
  c.on('data', (d) => {
    got = Buffer.concat([got, d]);
    console.log('got', d.length, 'bytes:', d.subarray(0, 64).toString('hex'));
  });
  c.on('error', (e) => console.log('client error', e.message));
  c.on('close', () => {
    console.log('total bytes from server:', got.length);
    const first = got[0];
    if (first === 0x16) console.log('RESULT: TLS ServerHello received (SSLv2-compatible ClientHello accepted)');
    else if (first === 0x15) console.log('RESULT: TLS alert:', got.toString('hex').slice(0, 20));
    else console.log('RESULT: unexpected first byte', first && first.toString(16));
    server.close();
    setTimeout(() => process.exit(0), 500);
  });
  setTimeout(() => { console.log('timeout, total', got.length); c.destroy(); }, 3000);
});
