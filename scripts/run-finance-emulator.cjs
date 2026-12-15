// Start the pinned official emulator and run only fictional finance fixtures.
// Usage: node scripts/run-finance-emulator.cjs /path/to/firebase-database-emulator-v4.11.2.jar
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');
const jar = process.argv[2];
const expectedHash = 'b70d99344caf17c98b6f910fa8f6edf32a7c016cb1035e8915f70d38901eb97f';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function available() {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: '127.0.0.1', port: 9900 });
    socket.setTimeout(300);
    const finish = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => finish(true)); socket.once('error', () => finish(false)); socket.once('timeout', () => finish(false));
  });
}
async function main() {
  if (!jar) throw new Error('Supply the official firebase-database-emulator-v4.11.2.jar path.');
  if (crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex') !== expectedHash) throw new Error('Emulator checksum mismatch; nothing was started.');
  if (await available()) throw new Error('127.0.0.1:9900 is already in use; existing services will not be touched.');
  const emulator = spawn('java', ['-jar', path.resolve(jar), '--host', '127.0.0.1', '--port', '9900', '--single_project_mode', 'Error'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', launchError;
  const collect = chunk => { log = (log + chunk.toString()).slice(-6000); };
  emulator.stdout.on('data', collect); emulator.stderr.on('data', collect); emulator.on('error', error => { launchError = error; });
  const stop = () => emulator.kill('SIGTERM');
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    const deadline = Date.now() + 30000;
    while (!(await available())) {
      if (launchError) throw launchError;
      if (emulator.exitCode !== null || Date.now() >= deadline) throw new Error('Emulator did not become ready.\n' + log);
      await pause(150);
    }
    const code = await new Promise((resolve, reject) => {
      const suite = spawn(process.execPath, [path.join(__dirname, 'test-finance-emulator.cjs')], { stdio: 'inherit' });
      suite.once('error', reject); suite.once('exit', code => resolve(code));
    });
    if (code !== 0) throw new Error('Finance emulator scenarios failed (exit ' + code + ').');
  } finally {
    stop();
    for (let i = 0; i < 20 && emulator.exitCode === null && emulator.signalCode === null; i++) await pause(100);
    if (emulator.exitCode === null && emulator.signalCode === null) emulator.kill('SIGKILL');
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
