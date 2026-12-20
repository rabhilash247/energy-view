import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { call, env, HOME_ID, mockInternet, reply, setup } from './helpers/edge.mjs';

const connect = {
  home_id: HOME_ID,
  kind: 'meter',
  brand: 'Acme',
  device_identifier: 'M-1',
  access_key: 'secret-key',
  consent_granted: true,
};
const sunshine = (radiation) => ({ 'open-meteo.com': { current: { shortwave_radiation: radiation } } });

let db;
beforeEach(async () => {
  db = await setup({ appliances: [{ id: 'a1', home_id: HOME_ID, rated_kw: 4, power_on: true }] });
});

test('device-connect stores the key in the vault and never returns it', async () => {
  const { status, body, text } = await call('device-connect', connect);
  assert.equal(status, 200);
  assert.equal(body.status, 'connected');
  assert.equal(db.rows('vault')[0].secret, 'secret-key');
  assert.ok(!text.includes('secret-key'));
  assert.ok(!('access_key' in db.rows('device_connections')[0]));
});

test('device-connect rejects bad input, strangers and vault failures', async () => {
  assert.equal((await call('device-connect', { ...connect, consent_granted: false })).status, 400);
  assert.equal((await call('device-connect', connect, { token: 'wrong' })).status, 401);
  db.rows('homes')[0].owner_id = 'someone-else';
  assert.equal((await call('device-connect', connect)).status, 403);
  db.rows('homes')[0].owner_id = '00000000-0000-4000-8000-000000000001';
  db.fail('rpc.store_device_secret');
  assert.equal((await call('device-connect', connect)).status, 500);
  assert.equal((await call('device-connect', connect, { method: 'OPTIONS' })).text, 'ok');
});

test('device-sync estimates solar from sunlight and saves one reading', async () => {
  mockInternet(sunshine(800));
  const { status, body } = await call('device-sync', { home_id: HOME_ID });
  assert.equal(status, 200);
  assert.equal(body.source, 'estimated');
  assert.equal(body.expected_solar_kw, 3.4); // 0.8 x 5 kW x 0.85
  assert.equal(body.home_kw, 0.6); // 4 kW switched on x 0.15
  assert.equal(body.battery_kw, 2.8);
  assert.equal(body.export_kw, 0);
  assert.equal(db.rows('energy_readings').length, 1);
});

test('device-sync applies fault modes only to estimated readings', async () => {
  mockInternet(sunshine(1000));
  const expected = { cable_chewed: 0, string_wire_chewed: 2.13, partial_shading: 2.34, dirty_panels: 3.4 };
  for (const [fault_mode, solar] of Object.entries(expected)) {
    const { body } = await call('device-sync', { home_id: HOME_ID, fault_mode });
    assert.equal(body.solar_kw, solar, fault_mode);
  }
  await call('device-connect', connect);
  const { body } = await call('device-sync', { home_id: HOME_ID, fault_mode: 'cable_chewed' });
  assert.equal(body.source, 'device');
  assert.equal(body.solar_kw, 4.25);
});

test('device-sync survives a weather outage and reports a failed save', async () => {
  mockInternet({ 'open-meteo.com': () => reply(503) });
  assert.equal((await call('device-sync', { home_id: HOME_ID })).body.solar_kw, 0);
  db.fail('energy_readings.insert', 'disk full');
  const failed = await call('device-sync', { home_id: HOME_ID });
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error, 'disk full');
  assert.equal((await call('device-sync', { home_id: 'nope' })).status, 400);
  assert.equal((await call('device-sync', { home_id: HOME_ID }, { token: 'wrong' })).status, 401);
  db.rows('homes').length = 0;
  assert.equal((await call('device-sync', { home_id: HOME_ID })).status, 403);
});

test('a missing server secret is reported by name', async () => {
  delete env.SUPABASE_URL;
  const { body } = await call('device-sync', { home_id: HOME_ID });
  assert.match(body.error, /SUPABASE_URL/);
});

test('esp-device gives a known board its switch state and records its relay', async () => {
  const token = 'b'.repeat(40);
  db.rows('esp_devices').push({ id: 'd1', appliance_id: 'a1', token_hash: createHash('sha256').update(token).digest('hex') });
  db.rows('appliances')[0].name = 'Light';
  const headers = { 'x-device-token': token };

  const { status, body } = await call('esp-device', { relay_on: false }, { token: null, headers });
  assert.equal(status, 200);
  assert.deepEqual([body.appliance, body.power_on], ['Light', true]);
  assert.equal(db.rows('esp_devices')[0].relay_on, false);
  assert.ok(db.rows('esp_devices')[0].last_seen_at);
});

test('esp-device turns away unknown boards', async () => {
  assert.equal((await call('esp-device', {}, { token: null })).status, 401);
  const unknown = { token: null, headers: { 'x-device-token': 'c'.repeat(40) } };
  assert.equal((await call('esp-device', {}, unknown)).status, 401);
  assert.equal((await call('esp-device', {}, { method: 'GET' })).status, 405);
  db.fail('esp_devices.select', 'database down');
  assert.equal((await call('esp-device', {}, unknown)).status, 500);
});

test('esp-device keeps the light on while the home is sharing energy', async () => {
  const token = 'b'.repeat(40);
  db.rows('esp_devices').push({ id: 'd1', appliance_id: 'a1', token_hash: createHash('sha256').update(token).digest('hex') });
  db.rows('appliances')[0].power_on = false;
  const options = { token: null, headers: { 'x-device-token': token } };
  const lit = async () => (await call('esp-device', {}, options)).body.power_on;
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const offer = (over) => ({ home_id: HOME_ID, status: 'pending', duration_min: 60, created_at: ago(5), ...over });
  const request = (over) => ({
    target_home_id: HOME_ID, direction: 'incoming', status: 'accepted', duration_min: 60, start_at: ago(5), ...over,
  });

  // Nothing here is a share that is running now.
  db.rows('share_offers').push(
    offer({ status: 'cancelled' }), offer({ status: 'done' }), offer({ created_at: ago(90) }), offer({ home_id: 'other' }),
  );
  db.rows('share_requests').push(
    request({ status: 'pending' }), request({ direction: 'outgoing' }), request({ start_at: ago(-30) }),
    request({ start_at: ago(90) }), request({ target_home_id: 'other' }),
  );
  assert.equal(await lit(), false);

  db.rows('share_offers').push(offer({}));
  assert.equal(await lit(), true);
  db.rows('share_offers').at(-1).status = 'cancelled';
  assert.equal(await lit(), false);

  db.rows('share_requests').push(request({}));
  assert.equal(await lit(), true);

  db.fail('share_offers.select', 'database down');
  assert.equal((await call('esp-device', {}, options)).status, 500); // the board keeps its last state
});
