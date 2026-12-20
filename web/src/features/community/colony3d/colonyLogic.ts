/**
 * Pure TypeScript algorithms for Apple Maps-style 3D Colony:
 *  - Curved shallow-arc camera fly-to with shortest-angle heading interpolation
 *  - Camera-vs-building collision guard (prevents clipping into houses)
 *  - Compass north-up reset
 *  - Smooth 1.2s light-mode & sky palette interpolation
 *  - Screen-space label collision avoidance, occlusion hiding & zoom-out dot collapse
 *  - Deterministic ~25% randomized lit night windows
 */

import type { CameraGoal } from './cameraUtils';
import type { SkyPalette } from './sunAngles';
import type { LightMode, NodeId, Vec3Tuple } from './types';

export interface BuildingBox {
  id: NodeId;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface SphericalPose {
  target: Vec3Tuple;
  distance: number;
  azimuthRad: number;
  polarRad: number;
}

/** Smooth cubic ease-in-out */
export function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/**
 * Shortest angular delta from angle `a` to angle `b` in radians, in [-PI, PI].
 */
export function shortestAngleDelta(a: number, b: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/**
 * Converts a CameraGoal (position + target) to spherical coordinates around target.
 */
export function goalToSpherical(goal: CameraGoal): SphericalPose {
  const dx = goal.position.x - goal.target.x;
  const dy = goal.position.y - goal.target.y;
  const dz = goal.position.z - goal.target.z;
  const distance = Math.max(1e-4, Math.hypot(dx, dy, dz));
  const polarRad = Math.acos(Math.max(-1, Math.min(1, dy / distance)));
  const azimuthRad = Math.atan2(dx, dz);
  return {
    target: { ...goal.target },
    distance,
    azimuthRad,
    polarRad,
  };
}

/**
 * Samples a smooth curved shallow-arc fly-to pose between `from` and `to`.
 * - Heading (azimuth) interpolates the shortest way round.
 * - Mid-flight the camera rises smoothly along a shallow arc (sin(pi * e)) unless `reducedMotion` is true.
 */
export function sampleArcCameraPose(
  from: CameraGoal,
  to: CameraGoal,
  progress01: number,
  reducedMotion = false
): CameraGoal {
  const e = easeInOutCubic(progress01);
  const sFrom = goalToSpherical(from);
  const sTo = goalToSpherical(to);

  const tx = sFrom.target.x + (sTo.target.x - sFrom.target.x) * e;
  const ty = sFrom.target.y + (sTo.target.y - sFrom.target.y) * e;
  const tz = sFrom.target.z + (sTo.target.z - sFrom.target.z) * e;

  const az = sFrom.azimuthRad + shortestAngleDelta(sFrom.azimuthRad, sTo.azimuthRad) * e;
  const pol = sFrom.polarRad + (sTo.polarRad - sFrom.polarRad) * e;
  const baseDist = sFrom.distance + (sTo.distance - sFrom.distance) * e;

  // Shallow arc lift proportional to horizontal travel distance (disabled under reduced motion)
  const travelDist = Math.hypot(sTo.target.x - sFrom.target.x, sTo.target.z - sFrom.target.z);
  const arcLift = reducedMotion ? 0 : Math.min(22, travelDist * 0.16) * Math.sin(Math.PI * e);
  const distLift = reducedMotion ? 0 : Math.min(18, travelDist * 0.12) * Math.sin(Math.PI * e);
  const dist = baseDist + distLift;

  const sinP = Math.sin(pol);
  return {
    target: { x: tx, y: ty, z: tz },
    position: {
      x: tx + dist * sinP * Math.sin(az),
      y: ty + dist * Math.cos(pol) + arcLift,
      z: tz + dist * sinP * Math.cos(az),
    },
  };
}

/**
 * Compass-like north-up reset goal (azimuth = 0°, default overview pitch = 58°).
 */
export function getCompassResetGoal(): CameraGoal {
  const dist = 125;
  const polarRad = (58 * Math.PI) / 180;
  return {
    target: { x: 0, y: 0, z: 0 },
    position: {
      x: 0,
      y: dist * Math.cos(polarRad),
      z: dist * Math.sin(polarRad),
    },
  };
}

/**
 * Camera collision guard: ensures camera never enters any building bounding box
 * (with `padding` margin) and stays above minimum ground clearance.
 */
export function resolveCameraBuildingCollision(
  pos: Vec3Tuple,
  buildings: readonly BuildingBox[],
  padding = 2.2,
  minGroundY = 3.0
): Vec3Tuple {
  let x = pos.x;
  let y = Math.max(minGroundY, pos.y);
  let z = pos.z;

  for (const box of buildings) {
    const minX = box.minX - padding;
    const maxX = box.maxX + padding;
    const minY = box.minY;
    const maxY = box.maxY + padding;
    const minZ = box.minZ - padding;
    const maxZ = box.maxZ + padding;

    if (x > minX && x < maxX && y > minY && y < maxY && z > minZ && z < maxZ) {
      // Push out along the shallowest penetration axis (prefer lifting above roof if close)
      const penTop = maxY - y;
      const penLeft = x - minX;
      const penRight = maxX - x;
      const penFront = z - minZ;
      const penBack = maxZ - z;
      const minPen = Math.min(penTop, penLeft, penRight, penFront, penBack);

      if (minPen === penTop) {
        y = maxY;
      } else if (minPen === penLeft) {
        x = minX;
      } else if (minPen === penRight) {
        x = maxX;
      } else if (minPen === penFront) {
        z = minZ;
      } else {
        z = maxZ;
      }
    }
  }

  return { x, y: Math.max(minGroundY, y), z };
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

export function lerpHexColor(a: string, b: string, t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const [r1, g1, b1] = parseHex(a);
  const [r2, g2, b2] = parseHex(b);
  const r = Math.round(r1 + (r2 - r1) * c);
  const g = Math.round(g1 + (g2 - g1) * c);
  const bl = Math.round(b1 + (b2 - b1) * c);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bl.toString(16).padStart(2, '0')}`;
}

/**
 * Smoothly interpolates two SkyPalette snapshots for 1.2s animated light-mode transitions.
 */
export function lerpSkyPalette(from: SkyPalette, to: SkyPalette, t: number): SkyPalette {
  const c = Math.max(0, Math.min(1, t));
  return {
    skyHex: lerpHexColor(from.skyHex, to.skyHex, c),
    fogHex: lerpHexColor(from.fogHex, to.fogHex, c),
    sunColorHex: lerpHexColor(from.sunColorHex, to.sunColorHex, c),
    sunIntensity: from.sunIntensity + (to.sunIntensity - from.sunIntensity) * c,
    hemiSkyHex: lerpHexColor(from.hemiSkyHex, to.hemiSkyHex, c),
    hemiGroundHex: lerpHexColor(from.hemiGroundHex, to.hemiGroundHex, c),
    hemiIntensity: from.hemiIntensity + (to.hemiIntensity - from.hemiIntensity) * c,
    nightFactor: from.nightFactor + (to.nightFactor - from.nightFactor) * c,
  };
}

export const LIGHT_TRANSITION_MS = 1200;

export function getLightModeTargetElevation(mode: LightMode): number {
  if (mode === 'day') return 54;
  if (mode === 'midday') return 10;
  return -20;
}

export interface ScreenLabelCandidate {
  id: NodeId;
  screenX: number;
  screenY: number;
  width: number;
  height: number;
  priority: number; // higher = kept first (e.g. selected=100, activeFlow=60, myHouse=40, rest=10)
  occluded: boolean;
  cameraDistance: number;
}

export interface ResolvedLabel {
  id: NodeId;
  visible: boolean;
  collapsedToDot: boolean;
}

/**
 * Screen-space label collision avoidance & occlusion resolution:
 *  - Occluded labels are always hidden.
 *  - Sorted by descending priority (selected > active flows > rest).
 *  - When zoomed out (`cameraDistance > collapseDistance`), non-selected labels collapse to dots.
 *  - Overlapping boxes are hidden so pills never overlap.
 */
export function resolveVisibleLabels(
  candidates: readonly ScreenLabelCandidate[],
  collapseDistance = 138,
  padPx = 6
): ResolvedLabel[] {
  const sorted = [...candidates].sort((a, b) => b.priority - a.priority);
  const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  const results = new Map<NodeId, ResolvedLabel>();

  for (const item of sorted) {
    if (item.occluded) {
      results.set(item.id, { id: item.id, visible: false, collapsedToDot: false });
      continue;
    }

    const collapsed = item.cameraDistance > collapseDistance && item.priority < 90;
    const w = collapsed ? 16 : item.width;
    const h = collapsed ? 16 : item.height;
    const left = item.screenX - w / 2 - padPx;
    const right = item.screenX + w / 2 + padPx;
    const top = item.screenY - h / 2 - padPx;
    const bottom = item.screenY + h / 2 + padPx;

    const overlaps = placed.some(
      (b) => !(right < b.left || left > b.right || bottom < b.top || top > b.bottom)
    );

    if (overlaps) {
      results.set(item.id, { id: item.id, visible: false, collapsedToDot: collapsed });
    } else {
      placed.push({ left, right, top, bottom });
      results.set(item.id, { id: item.id, visible: true, collapsedToDot: collapsed });
    }
  }

  return candidates.map((c) => results.get(c.id)!);
}

/**
 * Deterministic hash returning true for ~25% of windows so night windows look lived-in
 * and stay stable across frames (no flickering).
 */
export function isNightWindowLit(houseNumber: number, windowIndex: number): boolean {
  const h = Math.imul(houseNumber * 374761393 + windowIndex * 668265263, 1274126177);
  const norm = ((h ^ (h >>> 16)) >>> 0) / 0xffffffff;
  return norm < 0.27; // ~27% lit (within 20–30% target)
}
