import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getCompassResetGoal,
  isNightWindowLit,
  lerpSkyPalette,
  resolveCameraBuildingCollision,
  resolveVisibleLabels,
  sampleArcCameraPose,
  shortestAngleDelta,
  type BuildingBox,
} from './colonyLogic.ts';
import { computeSkyPalette } from './sunAngles.ts';

test('shortestAngleDelta always chooses the shortest wraparound path', () => {
  const delta = shortestAngleDelta(3.0, -3.0); // across +PI/-PI seam
  assert.ok(Math.abs(delta) < 0.35, `Expected small wraparound delta, got ${delta}`);
  assert.ok(delta > 0, 'Should rotate positively across PI seam');
});

test('sampleArcCameraPose lifts along a shallow arc mid-flight and respects reducedMotion', () => {
  const from = { target: { x: -60, y: 2, z: -20 }, position: { x: -40, y: 28, z: 20 } };
  const to = { target: { x: 60, y: 2, z: 20 }, position: { x: 80, y: 28, z: 60 } };

  const midNormal = sampleArcCameraPose(from, to, 0.5, false);
  const midReduced = sampleArcCameraPose(from, to, 0.5, true);

  assert.ok(
    midNormal.position.y > midReduced.position.y + 4,
    `Expected arc lift (${midNormal.position.y}) > reduced (${midReduced.position.y})`
  );

  const endPose = sampleArcCameraPose(from, to, 1, false);
  assert.ok(Math.abs(endPose.target.x - to.target.x) < 1e-4);
  assert.ok(Math.abs(endPose.target.z - to.target.z) < 1e-4);
});

test('getCompassResetGoal returns north-up azimuth (x = 0, z > 0)', () => {
  const goal = getCompassResetGoal();
  assert.equal(goal.target.x, 0);
  assert.equal(goal.target.z, 0);
  assert.equal(goal.position.x, 0);
  assert.ok(goal.position.z > 0);
});

test('resolveCameraBuildingCollision prevents camera from entering a house AABB', () => {
  const houseBox: BuildingBox = {
    id: 'house-3',
    minX: 5,
    maxX: 21,
    minY: 0,
    maxY: 8,
    minZ: -28,
    maxZ: -13,
  };

  // Camera right inside the house
  const inside = { x: 13, y: 5, z: -20 };
  const resolved = resolveCameraBuildingCollision(inside, [houseBox], 2.2, 3.0);

  const stillInside =
    resolved.x > houseBox.minX - 2.2 &&
    resolved.x < houseBox.maxX + 2.2 &&
    resolved.y < houseBox.maxY + 2.2 &&
    resolved.z > houseBox.minZ - 2.2 &&
    resolved.z < houseBox.maxZ + 2.2;

  assert.equal(stillInside, false, 'Camera should be pushed cleanly outside the house AABB');
  assert.ok(resolved.y >= 3.0, 'Camera should respect minimum ground clearance');
});

test('lerpSkyPalette smoothly interpolates day to night palettes', () => {
  const day = computeSkyPalette(54);
  const night = computeSkyPalette(-20);
  const mid = lerpSkyPalette(day, night, 0.5);

  assert.ok(mid.nightFactor > 0.45 && mid.nightFactor < 0.55);
  assert.ok(mid.sunIntensity < day.sunIntensity && mid.sunIntensity > night.sunIntensity);
  assert.match(mid.skyHex, /^#[0-9a-f]{6}$/);
  assert.match(mid.fogHex, /^#[0-9a-f]{6}$/);
});

test('resolveVisibleLabels hides occluded & overlapping labels by priority and collapses at far zoom', () => {
  const res = resolveVisibleLabels(
    [
      { id: 'house-3', screenX: 200, screenY: 200, width: 100, height: 28, priority: 100, occluded: false, cameraDistance: 80 },
      { id: 'house-2', screenX: 210, screenY: 205, width: 100, height: 28, priority: 10, occluded: false, cameraDistance: 80 },
      { id: 'house-4', screenX: 500, screenY: 200, width: 100, height: 28, priority: 60, occluded: true, cameraDistance: 80 },
      { id: 'house-5', screenX: 600, screenY: 300, width: 100, height: 28, priority: 10, occluded: false, cameraDistance: 155 },
    ],
    138
  );

  const byId = new Map(res.map((r) => [r.id, r]));
  assert.equal(byId.get('house-3')?.visible, true);
  assert.equal(byId.get('house-2')?.visible, false, 'Overlapping lower-priority label should hide');
  assert.equal(byId.get('house-4')?.visible, false, 'Occluded label should hide');
  assert.equal(byId.get('house-5')?.visible, true);
  assert.equal(byId.get('house-5')?.collapsedToDot, true, 'Far zoomed-out label should collapse to dot');
});

test('isNightWindowLit lights roughly 20–30% of windows deterministically', () => {
  let lit = 0;
  const total = 200;
  for (let h = 1; h <= 8; h++) {
    for (let w = 0; w < 25; w++) {
      if (isNightWindowLit(h, w)) lit++;
    }
  }
  const pct = (lit / total) * 100;
  assert.ok(pct >= 18 && pct <= 36, `Expected ~25% lit windows, got ${pct.toFixed(1)}%`);
});
