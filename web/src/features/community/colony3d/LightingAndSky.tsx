import React, { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { useFrame, useThree } from '@react-three/fiber';
import { ContactShadows } from '@react-three/drei';
import {
  computeSkyPalette,
  sunAzimuthElevation,
  sunDirectionVector,
  type SkyPalette,
} from './sunAngles';
import {
  LIGHT_TRANSITION_MS,
  getLightModeTargetElevation,
  lerpSkyPalette,
} from './colonyLogic';
import type { LightMode, ResolvedQuality } from './types';

interface LightingAndSkyProps {
  lightMode: LightMode;
  date: Date;
  latDeg: number;
  lonDeg: number;
  resolvedQuality: ResolvedQuality;
  reducedMotion: boolean;
  onNightFactorChange: (nf: number) => void;
}

const SKY_VERTEX_SHADER = `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAGMENT_SHADER = `
  uniform vec3 uTopColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  varying vec3 vWorldPos;
  void main() {
    vec3 dir = normalize(vWorldPos);
    float h = dir.y;
    vec3 col = h >= 0.0
      ? mix(uHorizonColor, uTopColor, pow(clamp(h, 0.0, 1.0), 0.55))
      : mix(uHorizonColor, uGroundColor, clamp(-h * 4.0, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Reusable scratch objects (zero per-frame allocations)
const _scratchColor = new THREE.Color();
const _targetFocus = new THREE.Vector3();

/**
 * Procedural PBR environment reflections (pure code via RoomEnvironment, disposed on unmount).
 */
const ProceduralPbrEnvironment: React.FC<{ nightFactorRef: React.MutableRefObject<number> }> = ({
  nightFactorRef,
}) => {
  const { gl, scene, invalidate } = useThree();

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const rt = pmrem.fromScene(room, 0.04);
    scene.environment = rt.texture;
    scene.environmentIntensity = Math.max(0.08, 0.72 - nightFactorRef.current * 0.64);
    room.dispose();
    pmrem.dispose();
    invalidate();
    return () => {
      if (scene.environment === rt.texture) {
        scene.environment = null;
      }
      rt.dispose();
    };
  }, [gl, scene, invalidate, nightFactorRef]);

  useFrame(() => {
    const targetIntensity = Math.max(0.08, 0.72 - nightFactorRef.current * 0.64);
    if (Math.abs((scene.environmentIntensity ?? 0.72) - targetIntensity) > 0.005) {
      scene.environmentIntensity = targetIntensity;
    }
  });

  return null;
};

export const LightingAndSky: React.FC<LightingAndSkyProps> = ({
  lightMode,
  date,
  latDeg,
  lonDeg,
  resolvedQuality,
  reducedMotion,
  onNightFactorChange,
}) => {
  const { scene, camera, invalidate } = useThree();

  const targetSun = useMemo(() => {
    const computed = sunAzimuthElevation(date, latDeg, lonDeg);
    const elevation = getLightModeTargetElevation(lightMode);
    const azimuth =
      lightMode === 'day'
        ? 162
        : lightMode === 'midday'
          ? 258
          : computed.azimuthDeg;
    const dir = sunDirectionVector(azimuth, elevation);
    const palette = computeSkyPalette(elevation);
    return { dir, palette };
  }, [date, latDeg, lonDeg, lightMode]);

  const fromPaletteRef = useRef<SkyPalette>(targetSun.palette);
  const currentPaletteRef = useRef<SkyPalette>(targetSun.palette);
  const toPaletteRef = useRef<SkyPalette>(targetSun.palette);
  const transitionStartRef = useRef<number>(0);
  const transitioningRef = useRef<boolean>(false);
  const nightFactorRef = useRef<number>(targetSun.palette.nightFactor);
  const lastReportedNfRef = useRef<number>(targetSun.palette.nightFactor);

  const hemiRef = useRef<THREE.HemisphereLight | null>(null);
  const sunLightRef = useRef<THREE.DirectionalLight | null>(null);
  const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
  const sunTargetRef = useRef<THREE.Object3D | null>(null);
  const fogRef = useRef<THREE.Fog | null>(null);
  const bgRef = useRef<THREE.Color | null>(null);

  const skyMaterial = useMemo(() => {
    return new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color('#6ca8e6') },
        uHorizonColor: { value: new THREE.Color(targetSun.palette.fogHex) },
        uGroundColor: { value: new THREE.Color('#1a2028') },
      },
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => skyMaterial.dispose(), [skyMaterial]);

  // Trigger smooth 1.2s transition whenever target palette changes
  useEffect(() => {
    fromPaletteRef.current = { ...currentPaletteRef.current };
    toPaletteRef.current = targetSun.palette;
    transitionStartRef.current = performance.now();
    transitioningRef.current = !reducedMotion;
    if (reducedMotion) {
      currentPaletteRef.current = targetSun.palette;
      nightFactorRef.current = targetSun.palette.nightFactor;
      onNightFactorChange(targetSun.palette.nightFactor);
    }
    invalidate();
  }, [targetSun, reducedMotion, invalidate, onNightFactorChange]);

  // Bind shadow target to scene
  useEffect(() => {
    if (sunLightRef.current && sunTargetRef.current) {
      sunLightRef.current.target = sunTargetRef.current;
    }
  }, []);

  useFrame(() => {
    let p = currentPaletteRef.current;
    if (transitioningRef.current) {
      const elapsed = performance.now() - transitionStartRef.current;
      const rawT = Math.min(1, elapsed / LIGHT_TRANSITION_MS);
      const eased = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
      p = lerpSkyPalette(fromPaletteRef.current, toPaletteRef.current, eased);
      currentPaletteRef.current = p;
      nightFactorRef.current = p.nightFactor;

      if (Math.abs(p.nightFactor - lastReportedNfRef.current) > 0.03 || rawT >= 1) {
        lastReportedNfRef.current = p.nightFactor;
        onNightFactorChange(Number(p.nightFactor.toFixed(2)));
      }

      if (rawT >= 1) {
        transitioningRef.current = false;
      } else {
        invalidate();
      }
    }

    // Update sky dome gradient colors (deep indigo at night, luminous Apple Maps sunlit sky at day)
    const nf = p.nightFactor;
    const topHex = nf > 0.65 ? '#050a18' : nf > 0.2 ? '#456a9e' : '#589be2';
    const horizonHex = nf > 0.65 ? '#121d35' : nf > 0.2 ? '#e2a978' : '#d2e7f7';
    const groundHex = nf > 0.65 ? '#0b1220' : nf > 0.2 ? '#47544a' : '#657d60';

    skyMaterial.uniforms.uTopColor!.value.set(topHex);
    skyMaterial.uniforms.uHorizonColor!.value.set(horizonHex);
    skyMaterial.uniforms.uGroundColor!.value.set(groundHex);

    if (bgRef.current) bgRef.current.set(horizonHex);
    if (fogRef.current) {
      fogRef.current.color.set(horizonHex);
      fogRef.current.near = nf > 0.6 ? 115 : 135;
      fogRef.current.far = nf > 0.6 ? 290 : 340;
    }

    if (hemiRef.current) {
      hemiRef.current.color.set(p.hemiSkyHex);
      hemiRef.current.groundColor.set(p.hemiGroundHex);
      hemiRef.current.intensity = nf > 0.65 ? 0.24 : p.hemiIntensity;
    }

    if (fillLightRef.current) {
      fillLightRef.current.intensity = 0.38 * (1 - nf * 0.78);
    }

    // Camera-following shadow frustum snapped to 2m grid to prevent shadow shimmer
    if (sunLightRef.current && sunTargetRef.current) {
      camera.getWorldDirection(_targetFocus);
      const t = _targetFocus.y < -0.05 ? -camera.position.y / _targetFocus.y : 60;
      const clampedT = Math.max(15, Math.min(130, t));
      const fx = Math.round((camera.position.x + _targetFocus.x * clampedT) / 2) * 2;
      const fz = Math.round((camera.position.z + _targetFocus.z * clampedT) / 2) * 2;
      const clampedX = Math.max(-65, Math.min(65, fx));
      const clampedZ = Math.max(-35, Math.min(35, fz));

      sunTargetRef.current.position.set(clampedX, 0, clampedZ);
      sunTargetRef.current.updateMatrixWorld();

      sunLightRef.current.position.set(
        clampedX + targetSun.dir.x * 125,
        targetSun.dir.y * 125,
        clampedZ + targetSun.dir.z * 125
      );
      sunLightRef.current.intensity = p.sunIntensity;
      _scratchColor.set(p.sunColorHex);
      sunLightRef.current.color.copy(_scratchColor);
    }

    // Keep scene background synced
    if (scene.background instanceof THREE.Color) {
      scene.background.set(horizonHex);
    }
  });

  const shadowSize = resolvedQuality === 'low' ? 1024 : 2048;

  return (
    <>
      <color ref={bgRef} attach="background" args={[targetSun.palette.fogHex]} />
      <fog ref={fogRef} attach="fog" args={[targetSun.palette.fogHex, 160, 380]} />

      {/* Sky dome gradient melting smoothly into horizon fog */}
      <mesh material={skyMaterial} scale={[460, 460, 460]} renderOrder={-1}>
        <sphereGeometry args={[1, 24, 16]} />
      </mesh>

      <ProceduralPbrEnvironment nightFactorRef={nightFactorRef} />

      <hemisphereLight
        ref={hemiRef}
        args={[
          targetSun.palette.hemiSkyHex,
          targetSun.palette.hemiGroundHex,
          targetSun.palette.hemiIntensity,
        ]}
      />

      <directionalLight
        ref={fillLightRef}
        position={[-targetSun.dir.x * 80, 55, -targetSun.dir.z * 80]}
        intensity={0.44 * (1 - targetSun.palette.nightFactor * 0.62)}
        color="#c8dff5"
      />

      <object3D ref={sunTargetRef} position={[0, 0, 0]} />

      <directionalLight
        ref={sunLightRef}
        position={[targetSun.dir.x * 125, targetSun.dir.y * 125, targetSun.dir.z * 125]}
        intensity={targetSun.palette.sunIntensity}
        color={targetSun.palette.sunColorHex}
        castShadow={resolvedQuality !== 'low'}
        shadow-mapSize-width={shadowSize}
        shadow-mapSize-height={shadowSize}
        shadow-camera-left={-82}
        shadow-camera-right={82}
        shadow-camera-top={54}
        shadow-camera-bottom={-54}
        shadow-camera-near={12}
        shadow-camera-far={270}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
        shadow-radius={3}
      />

      {/* Baked ContactShadows under houses, trees, and cars on high tier */}
      {resolvedQuality !== 'low' && (
        <ContactShadows
          position={[0, 0.045, 0]}
          opacity={0.36}
          scale={184}
          blur={1.8}
          far={14}
          resolution={512}
          frames={1}
          color="#0a101a"
        />
      )}
    </>
  );
};
