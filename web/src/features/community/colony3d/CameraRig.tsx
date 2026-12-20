import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  CAMERA_LIMITS,
  clampPanTarget,
  evaluateQualityStep,
  type CameraGoal,
} from './cameraUtils';
import {
  resolveCameraBuildingCollision,
  sampleArcCameraPose,
  type BuildingBox,
} from './colonyLogic';
import type { ColonyLayout } from './layout';
import type { ColonyQuality, ResolvedQuality } from './types';

export interface CameraNudgeCommand {
  nonce: number;
  dx?: number;
  dz?: number;
  zoomDelta?: number;
}

interface CameraRigProps {
  layout: ColonyLayout;
  goal: CameraGoal;
  goalNonce: number;
  nudge?: CameraNudgeCommand | null;
  reducedMotion: boolean;
  quality: ColonyQuality | 'auto';
  resolvedQuality: ResolvedQuality;
  onStepQuality: (q: ResolvedQuality) => void;
  onCameraDistanceChange?: (dist: number) => void;
}

const DEG2RAD = Math.PI / 180;

export const CameraRig: React.FC<CameraRigProps> = ({
  layout,
  goal,
  goalNonce,
  nudge,
  reducedMotion,
  quality,
  resolvedQuality,
  onStepQuality,
  onCameraDistanceChange,
}) => {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const { camera, invalidate } = useThree();

  // Precompute all building AABBs once for zero-allocation collision guard
  const buildingBoxes = useMemo<BuildingBox[]>(() => {
    const boxes: BuildingBox[] = layout.houses.map((h) => ({
      id: h.id,
      minX: h.plotCenter.x - h.footprint.w / 2,
      maxX: h.plotCenter.x + h.footprint.w / 2,
      minY: 0,
      maxY: h.footprint.h + 2.4,
      minZ: h.plotCenter.z - h.footprint.d / 2,
      maxZ: h.plotCenter.z + h.footprint.d / 2,
    }));
    for (const ev of layout.evStations) {
      boxes.push({
        id: ev.id,
        minX: ev.plotCenter.x - 6,
        maxX: ev.plotCenter.x + 6,
        minY: 0,
        maxY: 5.5,
        minZ: ev.plotCenter.z - 5,
        maxZ: ev.plotCenter.z + 5,
      });
    }
    boxes.push({
      id: 'grid',
      minX: layout.substation.plotCenter.x - 7,
      maxX: layout.substation.plotCenter.x + 7,
      minY: 0,
      maxY: 6.5,
      minZ: layout.substation.plotCenter.z - 6,
      maxZ: layout.substation.plotCenter.z + 6,
    });
    return boxes;
  }, [layout]);

  const animRef = useRef<{
    active: boolean;
    startTime: number;
    durationMs: number;
    from: CameraGoal;
    to: CameraGoal;
  }>({
    active: false,
    startTime: 0,
    durationMs: CAMERA_LIMITS.glideDurationMs,
    from: goal,
    to: goal,
  });

  // Start curved shallow-arc fly-to on preset / selection / reset change
  useEffect(() => {
    const ctrl = controlsRef.current;
    if (!ctrl) return;
    animRef.current = {
      active: true,
      startTime: performance.now(),
      durationMs: reducedMotion ? 220 : CAMERA_LIMITS.glideDurationMs,
      from: {
        position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
        target: { x: ctrl.target.x, y: ctrl.target.y, z: ctrl.target.z },
      },
      to: goal,
    };
    invalidate();
  }, [goal, goalNonce, camera, reducedMotion, invalidate]);

  // Apply keyboard pan / zoom nudges cleanly
  useEffect(() => {
    if (!nudge || !controlsRef.current) return;
    const ctrl = controlsRef.current;
    animRef.current.active = false;

    if (nudge.dx || nudge.dz) {
      const nextTarget = clampPanTarget({
        x: ctrl.target.x + (nudge.dx ?? 0),
        y: ctrl.target.y,
        z: ctrl.target.z + (nudge.dz ?? 0),
      });
      const shiftX = nextTarget.x - ctrl.target.x;
      const shiftZ = nextTarget.z - ctrl.target.z;
      ctrl.target.set(nextTarget.x, nextTarget.y, nextTarget.z);
      camera.position.x += shiftX;
      camera.position.z += shiftZ;
    }

    if (nudge.zoomDelta) {
      const dx = camera.position.x - ctrl.target.x;
      const dy = camera.position.y - ctrl.target.y;
      const dz = camera.position.z - ctrl.target.z;
      const dist = Math.max(1e-4, Math.hypot(dx, dy, dz));
      const nextDist = Math.max(
        CAMERA_LIMITS.minDistance,
        Math.min(CAMERA_LIMITS.maxDistance, dist + nudge.zoomDelta)
      );
      const scale = nextDist / dist;
      camera.position.set(
        ctrl.target.x + dx * scale,
        ctrl.target.y + dy * scale,
        ctrl.target.z + dz * scale
      );
    }

    ctrl.update();
    invalidate();
  }, [nudge, camera, invalidate]);

  const frameTimesRef = useRef<number[]>([]);
  const lastReportRef = useRef<number>(performance.now());
  const lastDistRef = useRef<number>(125);

  useFrame((_, delta) => {
    const ctrl = controlsRef.current;
    if (!ctrl) return;

    // 1. Curved shallow-arc fly-to animation
    if (animRef.current.active) {
      const elapsed = performance.now() - animRef.current.startTime;
      const t = Math.min(1, elapsed / animRef.current.durationMs);
      const pose = sampleArcCameraPose(
        animRef.current.from,
        animRef.current.to,
        t,
        reducedMotion
      );
      camera.position.set(pose.position.x, pose.position.y, pose.position.z);
      ctrl.target.set(pose.target.x, pose.target.y, pose.target.z);
      if (t >= 1) {
        animRef.current.active = false;
      } else {
        invalidate();
      }
    }

    // 2. Clamp pan target inside colony bounds
    const clampedTarget = clampPanTarget({
      x: ctrl.target.x,
      y: ctrl.target.y,
      z: ctrl.target.z,
    });
    ctrl.target.set(clampedTarget.x, clampedTarget.y, clampedTarget.z);

    // 3. Camera-vs-building collision guard (never clip into any house)
    const safePos = resolveCameraBuildingCollision(
      { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      buildingBoxes,
      2.2,
      3.2
    );
    camera.position.set(safePos.x, safePos.y, safePos.z);

    ctrl.update();

    // Report coarse distance changes for zoom-out label collapse
    const dist = camera.position.distanceTo(ctrl.target);
    if (onCameraDistanceChange && Math.abs(dist - lastDistRef.current) > 4) {
      lastDistRef.current = dist;
      onCameraDistanceChange(dist);
    }

    // 4. Auto quality step-down monitor (24 ms threshold over 2 s)
    if (quality === 'auto' && resolvedQuality === 'high') {
      const ms = delta * 1000;
      if (ms > 0 && ms < 250) {
        frameTimesRef.current.push(ms);
        if (frameTimesRef.current.length > 120) frameTimesRef.current.shift();
      }
      const now = performance.now();
      if (now - lastReportRef.current >= 2000 && frameTimesRef.current.length >= 30) {
        const avg =
          frameTimesRef.current.reduce((a, b) => a + b, 0) / frameTimesRef.current.length;
        const nextQ = evaluateQualityStep('auto', avg, resolvedQuality);
        if (nextQ !== resolvedQuality) {
          onStepQuality(nextQ);
        }
        frameTimesRef.current = [];
        lastReportRef.current = now;
      }
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={CAMERA_LIMITS.dampingFactor}
      enablePan
      screenSpacePanning={false}
      minDistance={CAMERA_LIMITS.minDistance}
      maxDistance={CAMERA_LIMITS.maxDistance}
      minPolarAngle={CAMERA_LIMITS.minPolarDeg * DEG2RAD}
      maxPolarAngle={CAMERA_LIMITS.maxPolarDeg * DEG2RAD}
      mouseButtons={{
        LEFT: THREE.MOUSE.PAN,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
      }}
      touches={{
        ONE: THREE.TOUCH.PAN,
        TWO: THREE.TOUCH.DOLLY_ROTATE,
      }}
      onStart={() => {
        animRef.current.active = false;
      }}
      onChange={() => {
        invalidate();
      }}
    />
  );
};
