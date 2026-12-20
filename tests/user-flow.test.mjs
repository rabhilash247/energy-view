// Integration test of the main flow: one resident, one home, from dashboard to payout.
// It runs the app's real data hooks and the real edge functions against the in-memory
// backend. It does not drive a browser or a real Supabase project.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { call, env, HOME_ID, mockInternet, setup, USER } from './helpers/edge.mjs';
import { connect } from './stubs/web-supabase.mjs';
import { signInAs } from './stubs/auth-provider.mjs';
import { renderHook } from './stubs/react.mjs';
import { useHomeQuery } from '../web/src/features/settings/useHomeQuery.ts';
import { useGridStatus } from '../web/src/features/grid-status/useGridStatus.ts';
import { useAppliances } from '../web/src/features/appliances/useAppliances.ts';
import { saveApplianceSchedule, useApplianceAutoScheduler } from '../web/src/features/appliances/applianceScheduler.ts';
import { useHomeFlow } from '../web/src/features/home-flow/useHomeFlow.ts';
import { useEnergyShare } from '../web/src/features/energy-share/useEnergyShare.ts';
import { LocalSandboxWalletService } from '../web/src/services/wallet/localSandboxWalletService.ts';

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
const BOARD_TOKEN = 'a'.repeat(40);

test('main user flow', async (t) => {
  const appliance = (id, type, name) => ({ id, home_id: HOME_ID, type, name, rated_kw: 1, power_on: false, auto_mode: false });
  const db = await setup(
    {
      appliances: [appliance('light', 'light', 'Light'), appliance('washer', 'washer', 'Washing Machine')],
      esp_devices: [{ id: 'board', appliance_id: 'light', token_hash: createHash('sha256').update(BOARD_TOKEN).digest('hex') }],
      alert_preferences: [{ home_id: HOME_ID, email: 'alerts@example.test', email_enabled: true }],
    },
    ['grid-status', 'device-connect', 'device-sync', 'assistant', 'send-alert', 'esp-device'],
  );
  env.ELECTRICITY_MAPS_API_KEY = 'key';
  const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
  mockInternet({
    'power-breakdown': { renewablePercentage: 30 },
    'v5/carbon-intensity': { forecast: [{ datetime: inAnHour, carbonIntensity: 480 }] },
    'open-meteo.com': { current: { shortwave_radiation: 700 } },
  });
  const supabase = db.client('Bearer user-token');
  connect(supabase);
  signInAs(USER);
  const store = new Map();
  globalThis.window = {};
  globalThis.window.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const run = (query) => query.options.queryFn();
  const power = (id) => db.rows('appliances').find((a) => a.id === id).power_on;
  let home;

  await t.test('1. the dashboard loads the home, grid status and appliances', async () => {
    home = await run(renderHook(() => useHomeQuery()).result);
    assert.equal(home.name, 'Blue House');
    const grid = await run(renderHook(() => useGridStatus(home.grid_zone)).result);
    assert.equal(grid.current.carbon_intensity, 480);
    const list = await run(renderHook(() => useAppliances(home.id, 480)).result.appliancesQuery);
    assert.deepEqual(list.map((a) => a.name), ['Light', 'Washing Machine']);
  });

  await t.test('2. switching the Light on in the app reaches the ESP8266 board', async () => {
    const hooks = renderHook(() => useAppliances(home.id, 480)).result;
    const [light] = await run(hooks.appliancesQuery);
    await hooks.toggleMutation.mutateAsync({ appliance: light, field: 'power_on', value: true });
    const poll = await call('esp-device', { relay_on: true }, { token: null, headers: { 'x-device-token': BOARD_TOKEN } });
    assert.equal(poll.body.power_on, true);
    assert.equal(db.rows('esp_devices')[0].relay_on, true);
    assert.equal(db.rows('activity_log').at(-1).action, 'Light manually switched On');
  });

  await t.test('3. a connected meter produces a reading the Home Flow screen shows', async () => {
    const linked = await supabase.functions.invoke('device-connect', {
      body: { home_id: home.id, kind: 'meter', brand: 'Acme', access_key: 'key-1234', consent_granted: true },
    });
    assert.equal(linked.data.status, 'connected');
    const synced = await supabase.functions.invoke('device-sync', { body: { home_id: home.id } });
    assert.equal(synced.data.source, 'device');
    const readings = await run(renderHook(() => useHomeFlow(home.id)).result.readingsQuery);
    assert.equal(readings.length, 1);
    assert.equal(readings[0].solar_kw, synced.data.solar_kw);
  });

  await t.test('4. asking the assistant schedules the washer, and the app switches it off', async () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
    const { data } = await supabase.functions.invoke('assistant', { body: { message: 'run the washing machine for 30 minutes' } });
    const action = data.scheduled_action;
    assert.equal(power('washer'), true);
    // The same hand-over ChatPanel makes with a scheduled action.
    saveApplianceSchedule({
      id: 's1',
      applianceId: action.appliance_id,
      applianceName: action.appliance_name,
      homeId: action.home_id,
      startAt: action.start_at,
      endAt: action.end_at,
      label: action.label,
      started: action.started,
    });
    const scheduler = renderHook(() => useApplianceAutoScheduler(home.id));
    await settle();
    assert.equal(power('washer'), true, 'still running');
    mock.timers.tick(31 * 60_000);
    await settle();
    assert.equal(power('washer'), false, 'switched off when the time is up');
    scheduler.unmount();
    mock.timers.reset();
  });

  await t.test('5. a finished energy share is paid into the wallet and withdrawn', async () => {
    const share = renderHook(() => useEnergyShare(home.id)).result;
    await share.createOfferMutation.mutateAsync({
      home_id: home.id,
      counterparty_label: 'Asha',
      price_per_kwh: 3,
      status: 'done',
      delivered_kwh: 100,
      earned_rs: 300,
    });
    const offers = await run(share.offersQuery);

    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const wallet = new LocalSandboxWalletService();
    await wallet.syncFromAppShares(offers, []);
    assert.equal((await wallet.getBalances()).pendingPaise, 30_000);
    await wallet.settleNow();
    const method = await wallet.addPayoutMethod({ type: 'upi', upiId: 'resident@bank', otpCode: '123456' });
    mock.timers.tick(2000);
    await settle();
    const withdrawal = await wallet.requestWithdrawal({ amountPaise: 20_000, payoutMethodId: method.id, otpCode: '123456', idempotencyKey: 'flow' });
    mock.timers.tick(2000);
    await settle();
    mock.timers.tick(4000);
    await settle();
    assert.equal((await wallet.getWithdrawal(withdrawal.id)).status, 'sent');
    assert.equal((await wallet.getBalances()).availablePaise, 10_000);
    mock.timers.reset();
  });

  await t.test('6. a solar fault sends an email alert', async () => {
    const { data } = await supabase.functions.invoke('send-alert', {
      body: { home_id: home.id, subject: 'Solar fault', message: 'Cable interruption detected' },
    });
    assert.equal(data.ok, true);
    assert.equal(db.rows('alert_delivery_log').length, 1);
  });

  connect(null);
  signInAs(null);
  delete globalThis.window;
});
