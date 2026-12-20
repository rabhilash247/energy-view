import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as camera from '../web/src/features/community/colony3d/cameraUtils.ts';
import * as flows from '../web/src/features/community/colony3d/flows.ts';
import * as network from '../web/src/features/community/colony3d/network.ts';
import * as sun from '../web/src/features/community/colony3d/sunAngles.ts';
import { buildColonyLayout } from '../web/src/features/community/colony3d/layout.ts';
import { applyDomTranslation } from '../web/src/lib/i18n/domTranslator.ts';

test('the 3D camera stays inside its limits', () => {
  assert.equal(camera.clampCameraDistance(1e9), camera.CAMERA_LIMITS.maxDistance);
  assert.equal(camera.clampPolarDeg(-90), camera.CAMERA_LIMITS.minPolarDeg);
  assert.equal(camera.clampPanTarget({ x: 0, y: 99, z: 0 }).y, 12);
  for (const preset of ['overview', 'my-house', 'ev-stations', 'ev-maple', 'ev-palm', 'grid']) {
    const goal = camera.getPresetCameraGoal(preset);
    assert.ok(goal.position.y > goal.target.y, preset);
  }
  assert.equal(camera.getFocusNodeCameraGoal({ x: 5, z: 6 }).target.x, 5);
  assert.deepEqual(
    [['low', 10], ['high', 90], ['auto', 30], ['auto', 10]].map(([q, ms]) => camera.evaluateQualityStep(q, ms)),
    ['low', 'high', 'low', 'high'],
  );
});

test('energy packets speed up with power, and flows fade in and out', () => {
  assert.deepEqual([flows.computePacketSpeed(2, 'solar'), flows.computePacketSpeed(99, 'solar'), flows.computePacketSpeed(2, 'pending')], [10, 18, 4]);
  assert.deepEqual([flows.computePacketSpacing(2, 'solar'), flows.computePacketSpacing(99, 'solar'), flows.computePacketSpacing(2, 'pending')], [6, 3, 8]);
  assert.equal(flows.smoothKw(1, 5, 0), 1);
  const flow = { id: 'f', kw: 2, type: 'solar' };
  let state = flows.stepAnimatedFlows(new Map(), [flow], 200);
  assert.equal(state.get('f').phase, 'starting');
  state = flows.stepAnimatedFlows(state, [{ ...flow, kw: 4 }], 400);
  assert.equal(state.get('f').phase, 'active');
  assert.ok(state.get('f').displayKw > 2 && state.get('f').displayKw < 4);
  state = flows.stepAnimatedFlows(state, [], 300);
  assert.equal(state.get('f').phase, 'ending');
  assert.equal(flows.stepAnimatedFlows(state, [], 600).size, 0);
});

test('energy is routed along the wires between buildings', () => {
  const graph = network.buildColonyNetwork(buildColonyLayout(7));
  const houses = [...graph.nodes.values()].filter((n) => n.kind === 'house');
  assert.equal(houses.length, 8);
  const route = network.routeBetween(graph, houses[0].id, houses[7].id);
  assert.equal(route.nodeIds.at(0), houses[0].id);
  assert.equal(route.nodeIds.at(-1), houses[7].id);
  assert.ok(route.totalLength >= network.dist3(houses[0].pos, houses[7].pos));
  assert.equal(network.routeBetween(graph, houses[0].id, houses[0].id).totalLength, 0);
  assert.equal(network.routeBetween(graph, houses[0].id, 'nowhere'), null);

  const lengths = network.buildCumulativeLengths(route.points);
  assert.deepEqual(network.samplePolylineAtDistance(route.points, lengths, 0), route.points[0]);
  assert.deepEqual(network.samplePolylineAtDistance(route.points, lengths, 1e9), route.points.at(-1));
  const middle = network.samplePolylineAtDistance(route.points, lengths, lengths.at(-1) / 2);
  assert.ok(Number.isFinite(middle.x));
  assert.deepEqual(network.samplePolylineAtDistance([], [], 1), { x: 0, y: 0, z: 0 });
});

test('the sun is up at noon in Bengaluru and down at midnight', () => {
  const noon = sun.sunAzimuthElevation(new Date('2026-06-15T06:30:00Z'), 12.97, 77.59);
  const night = sun.sunAzimuthElevation(new Date('2026-06-15T18:30:00Z'), 12.97, 77.59);
  assert.ok(noon.elevationDeg > 60 && noon.isDay);
  assert.ok(night.elevationDeg < -30 && !night.isDay);
  const up = sun.sunDirectionVector(noon.azimuthDeg, noon.elevationDeg);
  assert.ok(Math.abs(Math.hypot(up.x, up.y, up.z) - 1) < 1e-9);
  assert.deepEqual([40, 10, 0, -30].map((e) => sun.computeSkyPalette(e).nightFactor > 0), [false, true, true, true]);
});

// A minimal page: text nodes with parents, and inputs with placeholders.
function fakePage(texts, placeholder) {
  const element = (tagName, attributes = {}) => ({ tagName, parentElement: null, getAttribute: (n) => attributes[n] ?? null });
  const nodes = texts.map(([value, tag = 'DIV', attributes]) => ({ nodeValue: value, parentElement: element(tag, attributes) }));
  const input = { placeholder };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.document = {
    createTreeWalker() {
      let index = 0;
      return { nextNode: () => nodes[index++] ?? null };
    },
  };
  return { nodes, input, root: { querySelectorAll: () => [input] } };
}

test('the page is translated and can be switched back to English', () => {
  const { nodes, input, root } = fakePage(
    [['Share with a neighbour'], ['needs 2 kW'], ['45m away'], ['Share with a neighbour', 'CODE'], ['Share with a neighbour', 'DIV', { 'data-no-translate': 'true' }]],
    'Anyone nearby',
  );
  const english = nodes.map((n) => n.nodeValue);
  for (const language of ['hi', 'te', 'kn']) {
    applyDomTranslation(root, language);
    applyDomTranslation(root, language);
    assert.notEqual(nodes[0].nodeValue, english[0], language);
    assert.notEqual(nodes[1].nodeValue, english[1], language);
    assert.notEqual(input.placeholder, 'Anyone nearby', language);
    assert.equal(nodes[3].nodeValue, english[3], 'code is left alone');
    assert.equal(nodes[4].nodeValue, english[4], 'opted out');
  }
  applyDomTranslation(root, 'en');
  assert.deepEqual(nodes.map((n) => n.nodeValue), english);
  assert.equal(input.placeholder, 'Anyone nearby');
  delete globalThis.document;
});

test('sentences with numbers and names are translated too', () => {
  const sentences = [
    'Your panels are generating 4.0 kW. Home use is 1.0 kW. Charging battery at 2.0 kW (50%). 1.0 kW is powering 2 neighbours.',
    'HomeView 24-hour solar generation & home dispatch · Peak 4.1 kW',
    'Sharing 1.5 kW with 2 nearby neighbours.',
    'Range: 0.5 kW to 3.0 kW',
    'You can give up to 2.5 kW right now (extra solar plus battery above your reserve).',
    'until about 5:30 PM',
    'Earned from Asha',
    'Paid Ravi for energy',
    '12 entries',
    'Equivalent to absorbing carbon equal to 2.1 mature tree-months.',
  ];
  for (const language of ['hi', 'te', 'kn']) {
    const { nodes, root } = fakePage(sentences.map((s) => [s]), '');
    applyDomTranslation(root, language);
    nodes.forEach((node, i) => assert.notEqual(node.nodeValue, sentences[i], `${language}: ${sentences[i]}`));
  }
  delete globalThis.document;
});
