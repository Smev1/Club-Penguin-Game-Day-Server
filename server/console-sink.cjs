// Worker thread that prints log lines to stdout.
// Console output lives on its own thread so a Windows console stalled in
// QuickEdit/selection mode (which blocks writes) can never freeze the server.
const fs = require('node:fs');
const { parentPort } = require('node:worker_threads');

parentPort.on('message', (line) => {
  try {
    fs.writeSync(1, String(line) + '\n');
  } catch (e) {}
});
