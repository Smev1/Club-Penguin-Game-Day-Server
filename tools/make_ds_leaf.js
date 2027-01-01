// Build DS leaf certificates signed by Nintendo's "Wii NWC Prod 1" client CA
// (the key pair Dolphin's original Wii NAND ships with):
//   nas-leaf.crt/.key     - CN=nas.nintendowifi.net      (NAS: nas.nintendowifi.net)
//   club-leaf.crt/.key    - CN=console.clubpenguin.com   (Club Penguin account API)
// RSA-1024, SHA-1, serial 87/88, valid 2000-2049, issuer = clientca ("Wii NWC Prod 1").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const openssl = 'C:/Program Files/Git/usr/bin/openssl.exe';
const certDir = path.join(__dirname, '..', 'cpef-server', 'certs');
const tmp = path.join(__dirname, 'ds_leaf_tmp');
fs.mkdirSync(tmp, { recursive: true });

// clientcakey.pem from the Wii NAND is a DER PKCS#1 key; convert to PEM.
const der = fs.readFileSync(path.join(certDir, 'clientcakey.pem'));
const caKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs1' });
fs.writeFileSync(path.join(tmp, 'clientcakey_pkcs1.pem'), caKey.export({ type: 'pkcs1', format: 'pem' }));
console.log('clientcakey:', caKey.asymmetricKeyType, caKey.asymmetricKeyDetails.modulusLength);

function makeLeaf(name, cn, ou, serial) {
  const keyPath = path.join(tmp, name + '.key');
  const csrPath = path.join(tmp, name + '.csr');
  const crtPath = path.join(tmp, name + '.crt');
  execFileSync(openssl, ['genrsa', '-out', keyPath, '1024'], { stdio: 'pipe' });
  const cnf = path.join(tmp, name + '.cnf');
  const dn = [
    '[req]', 'distinguished_name = dn', 'prompt = no', 'string_mask = default', '[dn]',
    'C = US', 'ST = Washington', 'L = Redmond',
    'O = Nintendo of America Inc.', `OU = ${ou}`, `CN = ${cn}`,
  ].join('\n') + '\n';
  fs.writeFileSync(cnf, dn);
  execFileSync(openssl, ['req', '-new', '-key', keyPath, '-config', cnf, '-out', csrPath], { stdio: 'pipe' });
  const ext = path.join(tmp, name + '.ext');
  fs.writeFileSync(ext, [
    'basicConstraints = CA:FALSE',
    'keyUsage = critical, digitalSignature, keyEncipherment',
    'extendedKeyUsage = serverAuth',
    `subjectAltName = DNS:${cn}`,
  ].join('\n') + '\n');
  execFileSync(openssl, [
    'x509', '-req', '-in', csrPath,
    '-CA', path.join(certDir, 'clientca.pem'),
    '-CAkey', path.join(tmp, 'clientcakey_pkcs1.pem'),
    '-set_serial', String(serial),
    '-not_before', '20000101000000Z', '-not_after', '20491231235959Z',
    '-sha1', '-extfile', ext, '-out', crtPath,
  ], { stdio: 'pipe' });
  fs.copyFileSync(crtPath, path.join(certDir, name + '.crt'));
  fs.copyFileSync(keyPath, path.join(certDir, name + '.key'));
  const x = new crypto.X509Certificate(fs.readFileSync(crtPath));
  console.log(`== ${name}: subject=${x.subject.replace(/\n/g, ' | ')}`);
  console.log(`   issuer=${x.issuer.replace(/\n/g, ' | ')} sig=${x.signatureAlgorithm} bits=${x.publicKey.asymmetricKeyDetails.modulusLength} valid=${x.validFrom} -> ${x.validTo}`);
}

makeLeaf('nas-leaf', 'nas.nintendowifi.net', 'Nintendo Wifi Network', 87);
makeLeaf('club-leaf', 'console.clubpenguin.com', 'Club Penguin', 88);
