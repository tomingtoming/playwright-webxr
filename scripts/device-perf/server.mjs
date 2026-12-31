// node scripts/device-perf/server.mjs <new-file.json>
// Loopback only. Use adb reverse to reach localhost in Quest Browser.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, constants, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { quest3sBudget } from '../../src/performance.mjs';

const [, , output, ...options] = process.argv;
const openOnQuest = options.includes('--adb');
const three = options.includes('--three');
if (!output || output.startsWith('--') || options.some(o => !['--adb', '--three'].includes(o))) {
  throw new Error('usage: node scripts/device-perf/server.mjs <new-file.json> [--adb] [--three]');
}
if (existsSync(output)) throw new Error(`Choose a new output file. ${output} already exists`);
await access(dirname(output), constants.W_OK);
const root = '/' + randomBytes(16).toString('hex') + '/';
const files = new Map();
for (const name of ['index.html', '../../src/performance.mjs', '../../src/three-profile.mjs', '../../src/remaining-budget.mjs',
  ...(three ? ['three-probe.mjs', 'gallery.mjs'] : ['probe.mjs'])]) {
  const path = name === 'index.html' ? '' : name === 'three-probe.mjs' ? 'probe.mjs' : name.split('/').at(-1);
  files.set(root + path, await readFile(new URL(name, import.meta.url)));
}
if (three) {
  // Serve the pinned local build only. Ordinary tests and the grid have no Three.js dependency.
  const require = createRequire(import.meta.url);
  const build = dirname(require.resolve('three'));
  if (require(join(build, '..', 'package.json')).version !== '0.183.2') {
    throw new Error('The gallery needs three@0.183.2');
  }
  for (const name of ['three.module.min.js', 'three.core.min.js']) {
    files.set(root + name, await readFile(join(build, name)));
  }
}
const server = createServer(async (request, response) => {
  function send(status, body, type = 'text/plain') {
    response.writeHead(status, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
    response.end(body);
  }
  const path = request.url;
  if (request.method === 'GET' && files.has(path)) {
    return send(200, files.get(path), path === root ? 'text/html' : 'text/javascript');
  }
  if (request.method !== 'POST' || path !== root + 'result') return send(404, 'Not found');
  if (request.headers['content-type'] !== 'application/json') return send(415, 'Expected application/json');
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      size += chunk.length;
      if (size > (three ? 4 * 1024 * 1024 : 128 * 1024)) return send(413, 'Report too large');
      chunks.push(chunk);
    }
    const report = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!report || typeof report !== 'object' || three !== (report.type === 'quest3s-three-gallery')) {
      throw new Error('Expected the selected calibration workload');
    }
    const budget = quest3sBudget(report);
    await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log('Saved Quest 3S calibration', output, budget);
    send(200, JSON.stringify(budget), 'application/json');
  } catch (error) {
    console.error('Calibration not saved', error.message);
    if (error.code === 'EEXIST') return send(409, 'File exists. Restart the server with a new output path.');
    if (error.code) return send(500, 'Could not save calibration. Check the local server.');
    send(400, error.message);
  }
});
server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => {
  const port = `tcp:${server.address().port}`;
  const url = `http://localhost:${server.address().port}${root}`;
  console.log(url);
  if (openOnQuest) {
    const adb = (...args) => execFileSync('adb', ['-d', ...args], { encoding: 'utf8', timeout: 10000 });
    const model = adb('shell', 'getprop', 'ro.product.model').trim();
    if (!/^Quest[ _]3S$/i.test(model)) throw new Error(`Expected Quest 3S on USB, got ${model}`);
    adb('reverse', '--no-rebind', port, port);
    process.once('exit', () => {
      try { adb('reverse', '--remove', port); }
      catch { console.error(`Could not remove USB mapping. Run adb -d reverse --remove ${port}`); }
    });
    process.once('SIGINT', () => process.exit(0));
    process.once('SIGTERM', () => process.exit(0));
    adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url, '-p', 'com.oculus.browser');
  }
});
