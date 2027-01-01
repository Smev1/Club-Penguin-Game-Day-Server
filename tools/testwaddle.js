// Offline test: start cpgd-server on :8080, verify that the Waddle Forever
// Testuser account (101.json) is used, that a coin upload adds to its coins
// and persists them to the penguin file, that unknown usernames are rejected
// with ID_ERROR, then restore everything.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const logPath = path.join(root, 'cpgd-server', 'logs', 'requests.jsonl');
const penguinDir = process.env.WF_DATA_DIR || (process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'WaddleForever', 'data', 'penguins')
  : path.join(os.homedir(), '.config', 'WaddleForever', 'data', 'penguins'));
const penguinPath = path.join(penguinDir, '101.json');
const logBackup = fs.existsSync(logPath) ? fs.readFileSync(logPath) : null;
const penguinBackup = fs.readFileSync(penguinPath);
const dirBefore = fs.readdirSync(penguinDir).sort().join('|');

function post(body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: 8080, path: '/submit.php', method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) },
    }, (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const child = spawn(process.execPath, [path.join(root, 'tools', 'runtest.mjs')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (c) => out += c);
  child.stderr.on('data', (c) => out += c);
  let ok = false;
  try {
    await wait(1500);
    const before = JSON.parse(fs.readFileSync(penguinPath, 'utf8')).coins;
    // Any password should be accepted for a Waddle Forever penguin name.
    const verify = await post('ProductID=2&SessionID=0017ab08b287&SVLToken=NDS%2FSVCLOC%2FTOKEN&Mode=live&RequestID=10&Username=Testuser&Password=whatever&ItemData=0&HiScoreData=0&ProgressionData=0&AchievementData=0');
    console.log('verify:', verify.status, verify.body.slice(0, 70) + '...', 'ints=' + verify.body.split('_').length);
    const coin = await post('ProductID=2&SessionID=0017ab08b287&SVLToken=NDS%2FSVCLOC%2FTOKEN&Mode=live&RequestID=1&Username=testuser&Password=whatever&Amount=50');
    console.log('coin:', coin.status, JSON.stringify(coin.body));
    const after = JSON.parse(fs.readFileSync(penguinPath, 'utf8')).coins;
    console.log('coins before/after:', before, '->', after, '(expected ' + (before + 50) + ')');
    const obj = JSON.parse(fs.readFileSync(penguinPath, 'utf8'));
    console.log('name/color/inventory preserved:', obj.name, obj.color, JSON.stringify(obj.inventory));

    // Unknown username must be rejected for login and coin uploads.
    const badVerify = await post('ProductID=2&SessionID=0017ab08b287&SVLToken=NDS%2FSVCLOC%2FTOKEN&Mode=live&RequestID=10&Username=NoSuchPenguin&Password=whatever&ItemData=0&HiScoreData=0&ProgressionData=0&AchievementData=0');
    const badCoin = await post('ProductID=2&SessionID=0017ab08b287&SVLToken=NDS%2FSVCLOC%2FTOKEN&Mode=live&RequestID=1&Username=NoSuchPenguin&Password=whatever&Amount=50');
    const dirAfter = fs.readdirSync(penguinDir).sort().join('|');
    console.log('unknown verify:', JSON.stringify(badVerify.body), '| unknown coin:', JSON.stringify(badCoin.body), '| dir unchanged:', dirAfter === dirBefore);
    const unknownOk = badVerify.body === 'ID_ERROR' && badCoin.body === 'ID_ERROR' && dirAfter === dirBefore;

    ok = verify.status === 200 && verify.body.split('_').length === 59 && coin.body === '50' && after === before + 50 && obj.name === 'Testuser' && unknownOk;
    console.log('PASS:', ok);
  } catch (e) {
    console.error('TEST ERROR', e);
  } finally {
    child.kill();
    await wait(300);
    fs.writeFileSync(penguinPath, penguinBackup);
    if (logBackup !== null) fs.writeFileSync(logPath, logBackup);
    else try { fs.unlinkSync(logPath); } catch (e) {}
    console.log('restored backups');
    console.log('server output:', out.trim());
    process.exit(ok ? 0 : 1);
  }
})();
