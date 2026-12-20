import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { HOME, HOME_ID, mockInternet, setup, env, USER } from './helpers/edge.mjs';
import { connect } from './stubs/web-supabase.mjs';
import { signInAs } from './stubs/auth-provider.mjs';
import { renderHook } from './stubs/react.mjs';
import { queryClient } from './stubs/react-query.mjs';
import { useAppliances } from '../web/src/features/appliances/useAppliances.ts';
import { listApplianceSchedules, saveApplianceSchedule, useApplianceAutoScheduler } from '../web/src/features/appliances/applianceScheduler.ts';
import { useEnergyShare } from '../web/src/features/energy-share/useEnergyShare.ts';
import { useHomeFlow } from '../web/src/features/home-flow/useHomeFlow.ts';
import { useGridStatus } from '../web/src/features/grid-status/useGridStatus.ts';
import { useHomeQuery, useProfileQuery } from '../web/src/features/settings/useHomeQuery.ts';
import { useCommunityQuery } from '../web/src/features/community/useCommunityQuery.ts';
import { useSpeechToText } from '../web/src/features/assistant/useSpeechToText.ts';
import { useWallet } from '../web/src/features/wallet/useWallet.ts';

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(() => {
  connect(null);
  signInAs(null);
  queryClient.reset();
});

test('without a backend the app shows sample data and keeps changes locally', async () => {
  const appliances = renderHook(() => useAppliances('local-home', 300));
  const [first] = appliances.result.appliancesQuery.data;
  await appliances.result.toggleMutation.mutateAsync({ appliance: first, field: 'power_on', value: !first.power_on });
  appliances.rerender();
  assert.equal(appliances.result.appliancesQuery.data[0].power_on, !first.power_on);
  assert.match(appliances.result.activityQuery.data[0].action, /manually switched/);
  assert.equal(appliances.result.savingsQuery.data.home_id, 'local');

  assert.equal(renderHook(() => useHomeQuery()).result.data.city, 'Bengaluru');
  assert.ok(renderHook(() => useProfileQuery()).result.data.full_name);
  assert.equal(renderHook(() => useCommunityQuery('x')).result.nodesQuery.data.length, 12);
  assert.equal(renderHook(() => useGridStatus('IN-KA')).result.data.status, 'unavailable');
});

test('local energy sharing: offer, ask, accept, cancel, favourite', async () => {
  const favourite = mock.fn();
  const share = renderHook(() => useEnergyShare('local', favourite));
  const offers = share.result.offersQuery.data.length;
  await share.result.createOfferMutation.mutateAsync({ counterparty_label: 'Asha', kw: 2, duration_min: 30, price_per_kwh: 3 });
  await share.result.createRequestMutation.mutateAsync({ counterparty_label: 'Ravi', kw: 1, duration_min: 60, price_per_kwh: 3 });
  share.rerender();
  assert.equal(share.result.offersQuery.data.length, offers + 1);
  assert.equal(share.result.offersQuery.data[0].earned_rs, 3);
  const { id } = share.result.requestsQuery.data[0];
  await share.result.updateRequestStatusMutation.mutateAsync({ id, status: 'accepted' });
  await share.result.cancelOfferMutation.mutateAsync(share.result.offersQuery.data[0].id);
  await share.result.toggleFavouriteMutation.mutateAsync({ id: 'n', is_favourite: true });
  share.rerender();
  assert.equal(share.result.requestsQuery.data[0].status, 'accepted');
  assert.equal(share.result.offersQuery.data[0].status, 'cancelled');
  assert.equal(favourite.mock.callCount(), 1);
});

test('local home flow: sample readings, sharing settings and neighbour names', async () => {
  const flow = renderHook(() => useHomeFlow('local'));
  assert.equal(flow.result.readingsQuery.data.length, 25);
  await flow.result.updateSettingsMutation.mutateAsync({ send_to_grid: false });
  const [neighbour] = flow.result.neighboursQuery.data;
  await flow.result.renameNeighbourMutation.mutateAsync({ id: neighbour.id, display_name: '  Meera ' });
  await flow.result.renameNeighbourMutation.mutateAsync({ id: neighbour.id, display_name: ' ' });
  flow.result.toggleLocalFavourite(neighbour.id, true);
  flow.rerender();
  assert.equal(flow.result.settingsQuery.data.send_to_grid, false);
  assert.deepEqual(
    [flow.result.neighboursQuery.data[0].display_name, flow.result.neighboursQuery.data[0].is_favourite],
    ['Meera', true],
  );
});

test('with a backend each hook reads and writes this home only', async () => {
  const other = 'another-home';
  const rows = (extra) => [{ home_id: HOME_ID, ...extra }, { home_id: other, ...extra }];
  const db = await setup({
    profiles: [{ id: USER.id, full_name: 'Resident' }],
    appliances: rows({ name: 'Fan', power_on: false, auto_mode: false }).map((r, i) => ({ ...r, id: `a${i}` })),
    activity_log: rows({ action: 'x' }),
    home_weekly_savings: rows({ co2_avoided_kg: 1 }),
    energy_readings: rows({ solar_kw: 1 }),
    auto_sharing_settings: rows({ enabled: true }),
    neighbours: rows({ display_name: 'N', distance_m: 1 }).map((r, i) => ({ ...r, id: `n${i}` })),
    share_offers: rows({ status: 'pending' }).map((r, i) => ({ ...r, id: `o${i}` })),
    share_requests: [{ id: 'q1', target_home_id: HOME_ID, status: 'pending' }],
    community_layouts: rows({ name: 'L' }).map((r, i) => ({ ...r, id: `l${i}` })),
    community_nodes: [{ layout_id: 'l0', node_key: 'b' }, { layout_id: 'l0', node_key: 'a' }],
  });
  connect(db.client('Bearer user-token'));
  signInAs(USER);
  const run = (query) => query.options.queryFn();

  assert.equal((await run(renderHook(() => useHomeQuery()).result)).id, HOME.id);
  assert.equal((await run(renderHook(() => useProfileQuery()).result)).full_name, 'Resident');

  const appliances = renderHook(() => useAppliances(HOME_ID, 250));
  const { appliancesQuery, activityQuery, savingsQuery, toggleMutation } = appliances.result;
  const [fan] = await run(appliancesQuery);
  assert.equal((await run(appliancesQuery)).length, 1);
  assert.equal((await run(activityQuery)).length, 1);
  assert.equal((await run(savingsQuery)).home_id, HOME_ID);
  queryClient.setQueryData(['appliances', HOME_ID], [fan]);
  await toggleMutation.mutateAsync({ appliance: fan, field: 'power_on', value: true });
  assert.equal(db.rows('appliances')[0].power_on, true);
  assert.equal(db.rows('activity_log').at(-1).carbon_intensity, 250);
  assert.ok(queryClient.invalidated.includes('activity-log'));
  db.fail('appliances.update', 'denied');
  await assert.rejects(toggleMutation.mutateAsync({ appliance: fan, field: 'auto_mode', value: true }), /denied/);
  assert.equal(queryClient.getQueryData(['appliances', HOME_ID])[0].auto_mode, false, 'rolled back');
  db.heal();
  db.emit('appliances');
  db.emit('activity_log');
  appliances.unmount();
  assert.equal(db.channels.size, 0);

  const share = renderHook(() => useEnergyShare(HOME_ID)).result;
  assert.equal((await run(share.offersQuery)).length, 1);
  assert.equal((await run(share.requestsQuery)).length, 1);
  await share.createOfferMutation.mutateAsync({ home_id: HOME_ID, kw: 1 });
  await share.createRequestMutation.mutateAsync({ target_home_id: HOME_ID, kw: 1 });
  await share.cancelOfferMutation.mutateAsync('o0');
  await share.updateRequestStatusMutation.mutateAsync({ id: 'q1', status: 'done' });
  await share.toggleFavouriteMutation.mutateAsync({ id: 'n0', is_favourite: true });
  assert.equal(db.rows('share_offers')[0].status, 'cancelled');
  assert.equal(db.rows('share_requests')[0].status, 'done');
  assert.equal(db.rows('neighbours')[0].is_favourite, true);
  db.fail('share_offers.insert', 'no');
  await assert.rejects(share.createOfferMutation.mutateAsync({}), /no/);
  db.heal();

  const flow = renderHook(() => useHomeFlow(HOME_ID));
  assert.equal((await run(flow.result.readingsQuery)).length, 1);
  assert.equal((await run(flow.result.settingsQuery)).enabled, true);
  assert.equal((await run(flow.result.neighboursQuery)).length, 1);
  await flow.result.updateSettingsMutation.mutateAsync({ enabled: false });
  queryClient.setQueryData(['neighbours', HOME_ID], [db.rows('neighbours')[0]]);
  await flow.result.renameNeighbourMutation.mutateAsync({ id: 'n0', display_name: 'Meera' });
  assert.equal(db.rows('neighbours')[0].display_name, 'Meera');
  db.fail('rpc.rename_neighbour_atomic', 'missing');
  await flow.result.renameNeighbourMutation.mutateAsync({ id: 'n0', display_name: 'Devi' });
  assert.equal(db.rows('neighbours')[0].display_name, 'Devi', 'falls back to a plain update');
  db.fail('neighbours.update', 'denied');
  await assert.rejects(flow.result.renameNeighbourMutation.mutateAsync({ id: 'n0', display_name: 'X' }), /denied/);
  db.heal();
  db.emit('energy_readings');
  flow.unmount();

  const community = renderHook(() => useCommunityQuery(HOME_ID));
  const layout = await run(community.result.layoutQuery);
  queryClient.setQueryData(['community-layout', HOME_ID], layout);
  community.rerender();
  assert.deepEqual((await run(community.result.nodesQuery)).map((n) => n.node_key), ['a', 'b']);
});

test('grid status: live function first, cached rows second, message last', async () => {
  const db = await setup({}, ['grid-status']);
  connect(db.client('Bearer user-token'));
  const load = () => renderHook(() => useGridStatus('IN-KA')).result.options.queryFn();
  const next = (i) => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + i * 3_600_000).toISOString();

  assert.match((await load()).message, /ELECTRICITY_MAPS_API_KEY/);
  env.ELECTRICITY_MAPS_API_KEY = 'key';
  mockInternet({ 'power-breakdown': {}, 'v5/carbon-intensity': { forecast: [{ datetime: next(1), carbonIntensity: 420 }] } });
  assert.equal((await load()).current.carbon_intensity, 420);

  db.functions.delete('grid-status');
  assert.equal((await load()).forecast.length, 1, 'uses the cached row');
  db.rows('grid_forecast').length = 0;
  assert.equal((await load()).status, 'unavailable');
  db.fail('grid_forecast.select', 'offline');
  await assert.rejects(load(), /offline/);
  connect(null);
});

test('the scheduler switches an appliance on at the start and off at the end', async () => {
  const store = new Map();
  globalThis.window = {};
  globalThis.window.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const db = await setup({ appliances: [{ id: 'a1', home_id: HOME_ID, power_on: false }] });
  connect(db.client('Bearer user-token'));
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-06-15T10:00:00Z') });

  const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
  const schedule = { id: 's', applianceId: 'a1', applianceName: 'Heater', homeId: HOME_ID, label: '1 min', started: false };
  saveApplianceSchedule({ ...schedule, startAt: at(1), endAt: at(2) });
  saveApplianceSchedule({ ...schedule, startAt: at(1), endAt: at(2) });
  saveApplianceSchedule({ ...schedule, applianceId: 'elsewhere', homeId: 'other', startAt: at(0), endAt: at(9) });
  assert.equal(listApplianceSchedules().length, 2);

  const scheduler = renderHook(() => useApplianceAutoScheduler(HOME_ID));
  // One 10 second tick at a time, so each run finishes first, as it does in the app.
  const wait = async (ms) => {
    for (let passed = 0; passed < ms; passed += 10_000) {
      mock.timers.tick(10_000);
      await settle();
    }
  };
  await settle();
  assert.equal(db.rows('appliances')[0].power_on, false);
  await wait(60_000);
  assert.equal(db.rows('appliances')[0].power_on, true);
  await wait(60_000);
  assert.equal(db.rows('appliances')[0].power_on, false);
  assert.deepEqual(db.rows('activity_log').map((r) => r.actor), ['auto', 'auto']);
  assert.equal(listApplianceSchedules().length, 1, 'finished schedule is removed');

  scheduler.unmount();
  mock.timers.reset();
  store.set('homeview_appliance_schedules', 'not json');
  assert.deepEqual(listApplianceSchedules(), []);
  delete globalThis.window;
  assert.deepEqual(listApplianceSchedules(), []);
});

test('voice input passes on what was said and explains mic errors', () => {
  let recognition;
  globalThis.window = {
    SpeechRecognition: class {
      constructor() {
        recognition = this;
      }
      start() {}
      stop() {}
    },
  };
  const heard = [];
  const speech = renderHook(() => useSpeechToText({ onTranscript: (text) => heard.push(text) }));
  speech.result.toggle();
  assert.equal(speech.rerender().listening, true);
  recognition.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: ' switch on the fan ' } }] });
  assert.deepEqual(heard, ['switch on the fan']);
  recognition.onerror({ error: 'not-allowed' });
  assert.match(speech.rerender().error, /permission/);
  recognition.onerror({ error: 'network' });
  assert.match(speech.rerender().error, /network/);
  recognition.onend();
  speech.result.clearError();
  speech.rerender().toggle();
  speech.rerender().toggle();
  assert.equal(speech.rerender().listening, false);
  speech.unmount();

  globalThis.window = {};
  const unsupported = renderHook(() => useSpeechToText({ onTranscript: () => {} }));
  unsupported.result.toggle();
  assert.match(unsupported.rerender().error, /not supported/);
  delete globalThis.window;
});

test('the wallet hook loads balances and refreshes after a change', async () => {
  const listeners = {};
  globalThis.window = { addEventListener: (name, fn) => (listeners[name] = fn), removeEventListener: () => {} };
  mock.timers.enable({ apis: ['setInterval'] });
  const wallet = renderHook(() => useWallet());
  await settle();
  assert.equal(wallet.rerender().loading, false);
  assert.equal(wallet.result.balances.availablePaise, 0);
  await wallet.result.service.topUp(50_000);
  await settle();
  assert.equal(wallet.rerender().balances.availablePaise, 50_000);
  listeners.offline();
  assert.equal(wallet.rerender().isOffline, true);
  listeners.online();
  mock.timers.tick(15_000);
  await settle();
  assert.equal(wallet.rerender().error, null);
  wallet.unmount();
  mock.timers.reset();
  delete globalThis.window;
});
