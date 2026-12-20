// How long does the dashboard take to load? Target: under 3 seconds.
//
// Builds the production app, serves it over a deliberately slowed connection, opens it in
// your normal web browser, and lets the page report when the appliance cards are on screen.
// The app is built without a Supabase project so it shows its sample data: the result
// covers download and rendering, not your database or Electricity Maps.
//
//   npm run perf:load -- [--runs 3] [--mbps 10] [--latency 40] [--no-open]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { ensureWebPackages } from './ensure-web.mjs';

const LIMIT_MS = 3000;
const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '3' },
    mbps: { type: 'string', default: '10' },
    latency: { type: 'string', default: '40' },
    'no-open': { type: 'boolean', default: false },
  },
});
const runs = Number(values.runs);
const mbps = Number(values.mbps);
const latency = Number(values.latency);
const web = fileURLToPath(new URL('../web/', import.meta.url));
const vite = join(web, 'node_modules', 'vite', 'bin', 'vite.js');

ensureWebPackages();

const dist = mkdtempSync(join(tmpdir(), 'homeview-perf-'));
console.log('Building the production app...');
const build = spawnSync(process.execPath, [vite, 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], {
  cwd: web,
  stdio: 'inherit',
  env: { ...process.env, VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' },
});
if (build.status !== 0) process.exit(1);

// Runs inside the page: wait for the eight appliance switches, then report the time.
const probe = `<script>(() => {
  let done = false;
  const observer = new MutationObserver(() => {
    if (done || document.querySelectorAll('[role="switch"][aria-label$=" power"]').length < 8) return;
    done = true;
    observer.disconnect();
    const ready = Math.round(performance.now());
    setTimeout(() => {
      const paint = performance.getEntriesByName('first-contentful-paint')[0];
      const result = { ready, paint: paint ? Math.round(paint.startTime) : null, agent: navigator.userAgent };
      fetch('/__perf', { method: 'POST', body: JSON.stringify(result) })
        .then((r) => r.json())
        .then((r) => (r.again ? location.reload() : (document.body.textContent = 'Speed test finished. You can close this tab.')));
    }, 200);
  });
  observer.observe(document, { childList: true, subtree: true });
})();</script>`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
let linkFreeAt = 0;

// All responses share one slow link, the way a real connection does.
async function sendSlowly(response, body) {
  await sleep(latency);
  for (let start = 0; start < body.length; start += 16_384) {
    const chunk = body.subarray(start, start + 16_384);
    linkFreeAt = Math.max(Date.now(), linkFreeAt) + (chunk.length * 8) / (mbps * 1000);
    await sleep(linkFreeAt - Date.now());
    response.write(chunk);
  }
  response.end();
}

const results = [];
let finish;
const finished = new Promise((resolve) => (finish = resolve));

const server = createServer((request, response) => {
  if (request.url === '/__perf') {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const result = JSON.parse(body);
      results.push(result);
      const paint = result.paint === null ? '' : ` (first paint ${result.paint} ms)`;
      console.log(`  run ${results.length}: dashboard ready in ${result.ready} ms${paint}`);
      response.end(JSON.stringify({ again: results.length < runs }));
      if (results.length >= runs) finish();
    });
    return;
  }
  let file = join(dist, normalize(new URL(request.url, 'http://x').pathname));
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  let body = readFileSync(file);
  if (file.endsWith('index.html')) body = Buffer.from(body.toString().replace('<head>', `<head>${probe}`));
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-store' };
  if (!type.startsWith('image/png')) {
    body = gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
  }
  response.writeHead(200, headers);
  sendSlowly(response, body);
});

server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/`;
  console.log(`Simulated connection: ${mbps} Mbit/s, ${latency} ms latency, ${runs} cold loads`);
  console.log(values['no-open'] ? `Open ${url} in a browser.` : `Opening ${url} in your browser...`);
  if (values['no-open']) return;
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true })
    .on('error', () => console.log(`Could not open a browser. Open ${url} yourself.`))
    .unref();
});

const timedOut = await Promise.race([finished.then(() => false), sleep(120_000).then(() => true)]);
await sleep(500);
server.close();
server.closeAllConnections();
rmSync(dist, { recursive: true, force: true });

if (timedOut) {
  console.error(`FAIL: only ${results.length} of ${runs} loads reported within 2 minutes.`);
  process.exit(1);
}
const slowest = Math.max(...results.map((r) => r.ready));
console.log(`Browser: ${results[0].agent}`);
console.log(`${slowest < LIMIT_MS ? 'PASS' : 'FAIL'}: slowest load ${slowest} ms (limit ${LIMIT_MS} ms)`);
process.exit(slowest < LIMIT_MS ? 0 : 1);
