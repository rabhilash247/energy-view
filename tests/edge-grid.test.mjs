import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, env, mockInternet, reply, setup } from './helpers/edge.mjs';

const hour = (offset) => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + offset * 3_600_000).toISOString();
const points = (count, from = 0) =>
  Array.from({ length: count }, (_, i) => ({ datetime: hour(from + i), carbonIntensity: 500 + i }));
const breakdown = {
  renewablePercentage: 31.6,
  fossilFreePercentage: 40.2,
  powerProductionTotal: 180_000,
  powerProductionBreakdown: { coal: 120_000, solar: 40_000, unknown: null },
};

let db;
beforeEach(async () => {
  db = await setup();
});

test('grid-status answers from the cache when it has enough hours', async () => {
  db.rows('grid_forecast').push(
    ...Array.from({ length: 14 }, (_, i) => ({ grid_zone: 'IN', hour: hour(i), carbon_intensity: 400 })),
  );
  const { body } = await call('grid-status', { grid_zone: 'IN-KA' });
  assert.equal(body.status, 'ok');
  assert.equal(body.grid_zone, 'IN');
  assert.equal(body.forecast.length, 14);
});

test('grid-status explains a missing API key', async () => {
  const { status, body } = await call('grid-status', {});
  assert.equal(status, 200);
  assert.equal(body.status, 'unavailable');
  assert.match(body.message, /ELECTRICITY_MAPS_API_KEY/);
});

test('grid-status fetches the live forecast and caches it', async () => {
  env.ELECTRICITY_MAPS_API_KEY = 'key';
  mockInternet({ 'power-breakdown': breakdown, 'v5/carbon-intensity': { forecast: points(30) } });
  const { body } = await call('grid-status', {});
  assert.equal(body.source, 'electricitymaps_v5_forecast');
  assert.equal(body.forecast.length, 24);
  assert.deepEqual(
    [body.current.renewable_percent, body.current.dominant_source, body.current.total_generation_gw],
    [32, 'Coal', 180],
  );
  assert.equal(db.rows('grid_forecast').length, 24);
});

test('grid-status models a forecast from history when v5 is refused', async () => {
  env.ELECTRICITY_MAPS_API_KEY = 'key';
  mockInternet({
    'power-breakdown': () => reply(500),
    'v5/carbon-intensity': () => reply(402, { error: 'plan' }),
    'carbon-intensity/history': { history: points(24, -24) },
  });
  const { body } = await call('grid-status', {});
  assert.equal(body.source, 'electricitymaps_history_r2_model');
  assert.equal(body.forecast.length, 24);
  assert.ok(body.forecast.every((p) => p.carbon_intensity > 400 && p.carbon_intensity < 600));
});

test('grid-status reports both failures, and a signed-out caller', async () => {
  env.ELECTRICITY_MAPS_API_KEY = 'key';
  mockInternet({
    'power-breakdown': () => reply(500),
    'v5/carbon-intensity': () => reply(401),
    'carbon-intensity/history': () => reply(429),
  });
  assert.match((await call('grid-status', {})).body.message, /v5: HTTP 401, history: HTTP 429/);
  assert.equal((await call('grid-status', {}, { token: null })).body.status, 'unavailable');
  assert.equal((await call('grid-status', {}, { method: 'OPTIONS' })).text, 'ok');
});

test('grid-refresh stores upcoming hours only, then updates them in place', async () => {
  env.ELECTRICITY_MAPS_API_KEY = 'key';
  mockInternet({ 'power-breakdown': breakdown, forecasts: { data: [...points(2, -3), ...points(3)] } });
  assert.equal((await call('grid-refresh', {})).body.points, 3);
  assert.equal((await call('grid-refresh', {})).body.points, 3);
  assert.equal(db.rows('grid_forecast').length, 3);
});

test('grid-refresh reports upstream, empty and database failures', async () => {
  assert.equal((await call('grid-refresh', {})).status, 500); // no API key
  env.ELECTRICITY_MAPS_API_KEY = 'key';
  mockInternet({ 'power-breakdown': () => reply(500), forecasts: () => reply(503) });
  assert.equal((await call('grid-refresh', {})).status, 502);
  mockInternet({ 'power-breakdown': breakdown, forecasts: { forecast: [] } });
  assert.equal((await call('grid-refresh', {})).status, 502);
  mockInternet({ 'power-breakdown': breakdown, forecasts: { forecast: points(2) } });
  db.fail('grid_forecast.upsert', 'no table');
  assert.equal((await call('grid-refresh', {})).body.message, 'no table');
  assert.equal((await call('grid-refresh', {}, { method: 'OPTIONS' })).text, 'ok');
});
