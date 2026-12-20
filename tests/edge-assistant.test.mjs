import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, calls, env, HOME_ID, mockInternet, reply, setup } from './helpers/edge.mjs';

const appliance = (type, name, extra = {}) => ({
  id: type,
  home_id: HOME_ID,
  type,
  name,
  rated_kw: 2,
  power_on: false,
  auto_mode: false,
  grid_responsive: true,
  ...extra,
});

let db;
beforeEach(async () => {
  db = await setup({
    appliances: [
      appliance('washer', 'Washing Machine'),
      appliance('heater', 'Water Heater', { power_on: true }),
      appliance('ev', 'EV Charger'),
    ],
    neighbours: [{ home_id: HOME_ID, display_name: 'Asha', house_label: 'House 2', distance_m: 25, current_need_kw: 0.8, current_extra_kw: 0 }],
    energy_readings: [{ home_id: HOME_ID, recorded_at: '2026-01-01', solar_kw: 3.2, home_kw: 1, battery_percent: 66, battery_kw: 1, export_kw: 0 }],
    grid_forecast: [{ grid_zone: 'IN', hour: '2026-01-01T00:00:00Z', carbon_intensity: 512, renewable_percent: 30, carbon_free_percent: 35 }],
    community_layouts: [{ id: 'layout', home_id: HOME_ID }],
    community_nodes: [{ layout_id: 'layout', label: 'House 1', kind: 'house', live_kw: 1, battery_percent: 50 }],
  });
});

const ask = async (message, language) => (await call('assistant', { message, language })).body;
const row = (id) => db.rows('appliances').find((a) => a.id === id);

test('a time window schedules the appliance and logs it', async () => {
  const body = await ask('run the washing machine from 9:00pm to 9:45pm');
  const action = body.scheduled_action;
  assert.equal(action.appliance_id, 'washer');
  assert.equal(Date.parse(action.end_at) - Date.parse(action.start_at), 45 * 60_000);
  assert.equal(new Date(action.start_at).getUTCHours(), 15); // 9 pm in India
  assert.equal(row('washer').auto_mode, true);
  assert.equal(row('washer').power_on, action.power_on);
  assert.equal(db.rows('activity_log')[0].actor, 'auto');
  assert.match(body.reply, /Washing Machine Scheduled/);
});

test('a duration switches the appliance on now, in any of the four languages', async () => {
  for (const [language, message, minutes] of [
    ['en', 'turn on the ev charger for 2 hours', 120],
    ['hi', 'वॉशिंग मशीन 30 मिनट चलाओ', 30],
    ['te', 'వాషింగ్ మెషిన్ 1 గంట', 60],
    ['kn', 'ವಾಷಿಂಗ್ ಮೆಷಿನ್ 15 ನಿಮಿಷ', 15],
  ]) {
    const { scheduled_action: action } = await ask(message, language);
    assert.equal(action.power_on, true, language);
    assert.equal(Date.parse(action.end_at) - Date.parse(action.start_at), minutes * 60_000, language);
  }
});

test('plain on and off commands switch at once', async () => {
  assert.equal((await ask('switch off the water heater')).scheduled_action.power_on, false);
  assert.equal(row('heater').power_on, false);
  assert.equal((await ask('switch on the water heater', 'hi')).scheduled_action.power_on, true);
  assert.equal(row('heater').power_on, true);
});

test('asking whether an appliance is on does not switch it', { todo: 'bug: any message containing "on" switches the appliance on' }, async () => {
  await ask('is the washing machine on?');
  assert.equal(row('washer').power_on, false);
});

const TOPICS = {
  battery: 'battery status',
  clean: 'when is the cleanest time today',
  charging: 'how is my charging',
  neighbour: 'what does my neighbour need',
  grid: 'grid frequency',
  report: 'report a problem',
  summary: 'hello there',
};

test('without an AI key every topic is answered from live data, in four languages', async () => {
  for (const language of ['en', 'hi', 'te', 'kn']) {
    const replies = new Set();
    for (const message of Object.values(TOPICS)) {
      const body = await ask(message, language);
      assert.equal(body.status, 'ok');
      assert.ok(body.reply.startsWith('**'), `${language} ${message}`);
      assert.equal(body.suggested_chips.length, 2);
      replies.add(body.reply);
    }
    assert.ok(replies.size >= 6, `${language} topics should give different answers`);
  }
  assert.match((await ask(TOPICS.battery)).reply, /50% full/);
  assert.match((await ask(TOPICS.neighbour)).reply, /Needs \*\*0\.8 kW\*\*/);
  assert.match((await ask(TOPICS.grid)).reply, /512 gCO/);
});

test('it still answers for a home with no data yet', async () => {
  for (const name of ['homes', 'grid_forecast']) db.rows(name).length = 0;
  for (const language of ['en', 'hi', 'te', 'kn']) {
    for (const message of Object.values(TOPICS)) assert.equal((await ask(message, language)).status, 'ok');
  }
});

test('with a Claude key it sends the live snapshot, and falls back if the call fails', async () => {
  env.ANTHROPIC_API_KEY = 'sk-ant-test';
  mockInternet({ 'api.anthropic.com': { content: [{ type: 'text', text: 'From Claude' }] } });
  const answered = await call('assistant', {
    message: 'hello there',
    history: [{ role: 'assistant', content: 'Hi' }],
    context: { solar_kw: 3 },
  });
  assert.equal(answered.body.reply, 'From Claude');
  const sent = JSON.parse(calls[0].init.body);
  assert.match(sent.system, /Water Heater/);
  assert.equal(sent.messages.length, 2);

  mockInternet({ 'api.anthropic.com': () => reply(529) });
  assert.match((await ask('hello there')).reply, /Live Summary/);
});

test('empty, signed-out and preflight requests', async () => {
  assert.equal((await call('assistant', { message: '  ' })).status, 400);
  assert.equal((await call('assistant', { message: 'hi' }, { token: null })).status, 500);
  assert.equal((await call('assistant', {}, { method: 'OPTIONS' })).text, 'ok');
});
