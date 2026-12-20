// How much meter data gets lost? Target: under 2% over 30 minutes.
//
// A simulated meter calls device-sync every few seconds. At the end the stored readings are
// compared with what was sent.
//
// Local mode (default) runs the real device-sync function against an in-memory database,
// so it tests the app's own code and nothing about Supabase or the network:
//   npm run perf:meter
//
// Live mode measures a deployed project. It writes real rows to energy_readings, so point
// it at a test home:
//   SUPABASE_ANON_KEY=... SUPABASE_USER_TOKEN=... npm run perf:meter -- --url https://<ref>.supabase.co --home <home id>
//
// Options: --minutes 30  --interval 5  --break-every N (local only: lose every Nth save,
// to check that the script notices)
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { ensureWebPackages } from './ensure-web.mjs';

const LIMIT_PERCENT = 2;
const realFetch = globalThis.fetch;
const { values } = parseArgs({
  options: {
    minutes: { type: 'string', default: '30' },
    interval: { type: 'string', default: '5' },
    url: { type: 'string' },
    home: { type: 'string' },
    'break-every': { type: 'string', default: '0' },
  },
});
const minutes = Number(values.minutes);
const interval = Number(values.interval);
const total = Math.round((minutes * 60) / interval);
if (!(total >= 1)) {
  console.error('--minutes and --interval must give at least one sample.');
  process.exit(1);
}

let target;
if (values.url) {
  const { SUPABASE_ANON_KEY: apikey, SUPABASE_USER_TOKEN: token } = process.env;
  if (!apikey || !token || !values.home) {
    console.error('Live mode needs --home, SUPABASE_ANON_KEY and SUPABASE_USER_TOKEN.');
    process.exit(1);
  }
  const base = values.url.replace(/\/$/, '');
  const headers = { apikey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  target = {
    name: `live project ${new URL(base).host}`,
    home: values.home,
    send: () => realFetch(`${base}/functions/v1/device-sync`, { method: 'POST', headers, body: JSON.stringify({ home_id: values.home }), signal: AbortSignal.timeout(15_000) }),
    async stored(since) {
      const times = [];
      for (let offset = 0; ; offset += 1000) {
        const query = `select=recorded_at&home_id=eq.${values.home}&recorded_at=gte.${since}&order=recorded_at&limit=1000&offset=${offset}`;
        const response = await realFetch(`${base}/rest/v1/energy_readings?${query}`, { headers });
        if (!response.ok) throw new Error(`Could not read energy_readings: HTTP ${response.status}`);
        const page = await response.json();
        times.push(...page.map((row) => row.recorded_at));
        if (page.length < 1000) return times;
      }
    },
  };
} else {
  target = await localTarget(Number(values['break-every']));
}

// Runs the real edge function behind a real HTTP server on this computer.
async function localTarget(breakEvery) {
  ensureWebPackages();
  const edge = await import('../tests/helpers/edge.mjs');
  const db = await edge.setup({ appliances: [{ home_id: edge.HOME_ID, rated_kw: 3, power_on: true }] }, ['device-sync']);
  edge.mockInternet({ 'open-meteo.com': () => new Response(JSON.stringify({ current: { shortwave_radiation: 600 } })) });
  const handler = db.functions.get('device-sync');
  let received = 0;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (breakEvery && ++received % breakEvery === 0) db.fail('energy_readings.insert', 'simulated outage');
    const result = await handler(new Request(`http://localhost${request.url}`, { method: request.method, headers: request.headers, body: Buffer.concat(chunks) }));
    db.heal();
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(await result.text());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/functions/v1/device-sync`;
  return {
    name: 'local device-sync with an in-memory database',
    send: () => realFetch(url, { method: 'POST', headers: { Authorization: 'Bearer user-token' }, body: JSON.stringify({ home_id: edge.HOME_ID }) }),
    stored: async () => db.rows('energy_readings').map((row) => row.recorded_at),
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
console.log(`Meter test against ${target.name}: ${total} samples, one every ${interval} s (${minutes} min)`);

const started = Date.now();
const since = new Date(started - 60_000).toISOString();
const accepted = [];
const errors = new Map();
const pending = [];
let lastReport = started;

for (let sample = 0; sample < total; sample++) {
  await sleep(started + sample * interval * 1000 - Date.now());
  pending.push(
    target
      .send()
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        accepted.push(body.recorded_at);
      })
      .catch((error) => errors.set(error.message, (errors.get(error.message) ?? 0) + 1)),
  );
  if (Date.now() - lastReport >= 60_000) {
    lastReport = Date.now();
    console.log(`  ${Math.round((lastReport - started) / 60_000)} min: ${sample + 1} sent, ${accepted.length} accepted`);
  }
}
await sleep(started + total * interval * 1000 - Date.now());
await Promise.all(pending);

// A sample counts only if its reading can be read back.
const stored = new Set((await target.stored(since)).map((time) => Date.parse(time)));
const kept = accepted.filter((time) => stored.has(Date.parse(time))).length;
target.close?.();

const loss = (100 * (total - kept)) / total;
const elapsed = ((Date.now() - started) / 60_000).toFixed(1);
console.log(`Ran ${elapsed} min: ${total} sent, ${accepted.length} accepted, ${kept} stored`);
for (const [message, count] of errors) console.log(`  ${count} failed: ${message}`);
console.log(`${loss < LIMIT_PERCENT ? 'PASS' : 'FAIL'}: ${loss.toFixed(2)}% lost (limit ${LIMIT_PERCENT}%)`);
process.exit(loss < LIMIT_PERCENT ? 0 : 1);
