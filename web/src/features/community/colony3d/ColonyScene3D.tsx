/**
 * Procedural 3D Colony Scene (React Three Fiber + Three.js).
 * Lazy-loaded only when the Colony 3D card is about to become visible.
 * Zero external assets, zero post-processing, strict disposal on unmount.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import {
  COLONY_BOUNDS,
  DEFAULT_COLONY_LAYOUT,
  type ColonyLayout,
} from './layout';
import {
  buildColonyNetwork,
  buildCumulativeLengths,
  routeBetween,
  sampleCatenary,
  samplePolylineAtDistance,
  type ColonyNetwork,
} from './network';
import {
  computePacketSpacing,
  computePacketSpeed,
  stepAnimatedFlows,
  type AnimatedFlowState,
} from './flows';
import {
  CAMERA_LIMITS,
  getFocusNodeCameraGoal,
  getPresetCameraGoal,
  type CameraGoal,
} from './cameraUtils';
import {
  createColonyTextures,
  disposeColonyTextures,
  type ColonyTextureSet,
} from './textures';
import { buildHouse, type BuiltHouseGeometry } from './houseBuilder';
import { LightingAndSky } from './LightingAndSky';
import { TerrainAndRoads } from './TerrainAndRoads';
import { VegetationLayer } from './VegetationLayer';
import { CameraRig, type CameraNudgeCommand } from './CameraRig';
import { getCompassResetGoal, isNightWindowLit } from './colonyLogic';
import {
  FLOW_COLORS,
  type CameraPreset,
  type ColonyFlow,
  type ColonyQuality,
  type EvStationSpec,
  type HouseSpec,
  type LightMode,
  type NodeId,
  type NodeTelemetry,
  type ResolvedQuality,
} from './types';

export interface ColonyScene3DProps {
  flows: ColonyFlow[];
  telemetryById: Record<NodeId, NodeTelemetry>;
  selectedNodeId: NodeId | null;
  focusedNeighbourNodeId?: NodeId | null;
  onSelectNode: (id: NodeId | null) => void;
  onHoverNode?: (id: NodeId | null) => void;
  showFlows: boolean;
  showLabels: boolean;
  showAmbientFlows: boolean;
  lightMode: LightMode;
  quality: ColonyQuality | 'auto';
  onResolvedQualityChange?: (q: ResolvedQuality) => void;
  cameraPreset: CameraPreset;
  cameraRequestNonce: number;
  compassResetNonce?: number;
  cameraNudge?: CameraNudgeCommand | null;
  paused: boolean;
  reducedMotion: boolean;
  date: Date;
  latDeg: number;
  lonDeg: number;
  onWebGLContextLost?: () => void;
}

const MAX_PACKETS_HIGH = 600;
const MAX_PACKETS_LOW = 300;

/** Liquid glass pill style matching HomeView's translucent glass surface */
const LIQUID_GLASS_PILL_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(150deg, rgba(255,255,255,0.16), rgba(255,255,255,0.06) 55%, rgba(18,21,29,0.45))',
  backdropFilter: 'blur(18px) saturate(145%)',
  WebkitBackdropFilter: 'blur(18px) saturate(145%)',
  border: '1px solid rgba(255,255,255,0.22)',
  boxShadow:
    'inset 0 1px 0 rgba(255,255,255,0.30), inset 0 -6px 14px rgba(0,0,0,0.18), 0 8px 22px rgba(0,0,0,0.36)',
};

/** Sleek aerodynamic low-poly EV car with sloped cabin, metallic paint & LED light bars */
const ParkedCar: React.FC<{
  position: [number, number, number];
  rotationY?: number;
  color: string;
  charging?: boolean;
  reducedMotion?: boolean;
}> = ({ position, rotationY = 0, color, charging = false, reducedMotion = false }) => {
  const ringRef = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (!charging || !ringRef.current) return;
    if (reducedMotion) {
      ringRef.current.scale.set(1, 1, 1);
      return;
    }
    const pulse = 1 + 0.16 * Math.sin(clock.getElapsedTime() * 5.2);
    ringRef.current.scale.set(pulse, pulse, 1);
  });

  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      {/* Lower sculpted body */}
      <mesh position={[0, 0.48, 0]} castShadow receiveShadow>
        <boxGeometry args={[1.82, 0.5, 4.15]} />
        <meshPhysicalMaterial color={color} roughness={0.22} metalness={0.45} clearcoat={0.9} clearcoatRoughness={0.12} />
      </mesh>
      {/* Tapered hood */}
      <mesh position={[0, 0.68, 1.15]} rotation={[0.14, 0, 0]} castShadow>
        <boxGeometry args={[1.68, 0.24, 1.55]} />
        <meshPhysicalMaterial color={color} roughness={0.22} metalness={0.45} clearcoat={0.9} />
      </mesh>
      {/* Tinted aerodynamic glass cabin */}
      <mesh position={[0, 0.96, -0.22]} castShadow>
        <boxGeometry args={[1.52, 0.46, 2.05]} />
        <meshPhysicalMaterial color="#111827" roughness={0.08} metalness={0.6} clearcoat={1} />
      </mesh>
      {/* Front white LED headlight bar & rear red taillight bar */}
      <mesh position={[0, 0.52, 2.09]}>
        <boxGeometry args={[1.56, 0.1, 0.04]} />
        <meshBasicMaterial color="#f8fafc" />
      </mesh>
      <mesh position={[0, 0.54, -2.09]}>
        <boxGeometry args={[1.56, 0.09, 0.04]} />
        <meshBasicMaterial color="#ef4444" />
      </mesh>
      {/* 4 Wheels with alloy rims */}
      {([-0.9, 0.9] as const).map((wx) =>
        ([-1.28, 1.28] as const).map((wz) => (
          <mesh key={`${wx}_${wz}`} position={[wx, 0.28, wz]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.28, 0.28, 0.22, 12]} />
            <meshStandardMaterial color="#111827" roughness={0.8} />
          </mesh>
        ))
      )}
      {charging && (
        <mesh ref={ringRef} position={[0, 0.08, 2.25]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.32, 0.5, 20]} />
          <meshBasicMaterial color="#22d3ee" transparent opacity={0.85} side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  );
};

/** Single procedural house with instanced south-facing rooftop solar panels */
const ColonyHouseMesh: React.FC<{
  spec: HouseSpec;
  telemetry?: NodeTelemetry;
  textures: ColonyTextureSet;
  nightFactor: number;
  isSelected: boolean;
  isHovered: boolean;
  isFocusedNeighbour: boolean;
  showLabels: boolean;
  collapsedLabels?: boolean;
  reducedMotion: boolean;
  onHover: (id: NodeId | null) => void;
  onSelect: (id: NodeId) => void;
}> = ({
  spec,
  telemetry,
  textures,
  nightFactor,
  isSelected,
  isHovered,
  isFocusedNeighbour,
  showLabels,
  collapsedLabels = false,
  reducedMotion,
  onHover,
  onSelect,
}) => {
  const built = useMemo<BuiltHouseGeometry>(() => buildHouse(spec), [spec]);
  const panelsRef = useRef<THREE.InstancedMesh>(null);
  const focusRingRef = useRef<THREE.Mesh>(null);

  useEffect(() => {
    const mesh = panelsRef.current;
    if (!mesh) return;
    built.panelMatrices.forEach((m, idx) => mesh.setMatrixAt(idx, m));
    mesh.instanceMatrix.needsUpdate = true;
  }, [built]);

  useEffect(() => {
    return () => {
      built.walls.dispose();
      built.roof.dispose();
      built.windows.dispose();
      built.trim.dispose();
      built.interior?.dispose();
      built.deck?.dispose();
      built.water?.dispose();
      built.foliage?.dispose();
      built.accent?.dispose();
    };
  }, [built]);

  useFrame(({ clock }) => {
    if (focusRingRef.current && (isFocusedNeighbour || isSelected)) {
      const s = reducedMotion ? 1 : 1 + 0.06 * Math.sin(clock.getElapsedTime() * 4.5);
      focusRingRef.current.scale.set(s, s, 1);
    }
  });

  const solarKw = telemetry?.solarKw ?? 0;
  const solarRatio = Math.min(1, solarKw / Math.max(1, spec.solarKwp));
  const panelEmissiveIntensity = nightFactor > 0.65 ? 0 : 0.08 + solarRatio * 0.28;
  const wallEmissiveIntensity = isHovered || isSelected ? 0.12 : 0;
  const pal = built.palette;
  const isDiorama = Boolean(pal);

  return (
    <group
      position={[spec.plotCenter.x, 0, spec.plotCenter.z]}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(spec.id);
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        onHover(null);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(spec.id);
      }}
    >
      {/* Merged architectural diorama house meshes with PBR textures */}
      <mesh geometry={built.walls} castShadow receiveShadow>
        <meshStandardMaterial
          color={pal?.wall ?? spec.wallColor}
          roughness={0.82 + (spec.houseNumber % 4) * 0.03}
          emissive="#fffaf0"
          emissiveIntensity={0.02 + wallEmissiveIntensity}
        />
      </mesh>
      <mesh geometry={built.roof} castShadow receiveShadow>
        <meshStandardMaterial
          map={textures.roofRib}
          bumpMap={textures.roofRib}
          bumpScale={0.07}
          color={pal?.roof ?? spec.roofColor}
          roughness={0.72}
          metalness={0.08}
          emissive="#ffffff"
          emissiveIntensity={wallEmissiveIntensity * 0.6}
        />
      </mesh>
      {built.interior && (
        <mesh geometry={built.interior} receiveShadow>
          <meshStandardMaterial
            map={textures.woodPlank}
            color={pal?.interior ?? '#e2d1b7'}
            emissive={pal?.interiorEmissive ?? '#ffbe63'}
            emissiveIntensity={
              isNightWindowLit(spec.houseNumber, 0) || spec.isMyHouse
                ? 0.22 + nightFactor * 1.35
                : 0.1 + nightFactor * 0.25
            }
            roughness={0.78}
          />
        </mesh>
      )}
      <mesh geometry={built.windows}>
        <meshPhysicalMaterial
          color={
            nightFactor > 0.45 && (isNightWindowLit(spec.houseNumber, 1) || spec.isMyHouse)
              ? '#ffd584'
              : isDiorama
                ? (pal?.windowTint ?? '#d8e6f3')
                : '#1e293b'
          }
          emissive="#ffbe5c"
          emissiveIntensity={
            isNightWindowLit(spec.houseNumber, 1) || spec.isMyHouse
              ? 0.04 + nightFactor * 1.65
              : 0.02 + nightFactor * 0.35
          }
          roughness={0.08}
          metalness={0.25}
          reflectivity={0.95}
          clearcoat={1}
          clearcoatRoughness={0.05}
          transparent={isDiorama}
          opacity={
            isDiorama
              ? nightFactor > 0.45 && (isNightWindowLit(spec.houseNumber, 1) || spec.isMyHouse)
                ? 0.82
                : 0.42
              : 1
          }
        />
      </mesh>
      <mesh geometry={built.trim} castShadow receiveShadow>
        <meshStandardMaterial
          color={pal?.trim ?? '#4b5563'}
          roughness={0.42}
          metalness={0.48}
        />
      </mesh>
      {built.deck && (
        <mesh geometry={built.deck} castShadow receiveShadow>
          <meshStandardMaterial
            map={textures.stonePaver}
            color={pal?.deck ?? '#ddd8cf'}
            roughness={0.82}
          />
        </mesh>
      )}
      {built.accent && (
        <mesh geometry={built.accent} castShadow receiveShadow>
          <meshStandardMaterial
            map={textures.woodPlank}
            color={pal?.accent ?? '#9c6e46'}
            roughness={0.74}
          />
        </mesh>
      )}
      {built.water && (
        <mesh geometry={built.water} receiveShadow>
          <meshPhysicalMaterial
            color={pal?.water ?? '#38b2c9'}
            roughness={0.06}
            metalness={0.1}
            clearcoat={1}
            reflectivity={0.95}
            emissive="#0e7490"
            emissiveIntensity={0.16 + nightFactor * 0.4}
          />
        </mesh>
      )}
      {built.foliage && (
        <mesh geometry={built.foliage} castShadow receiveShadow>
          <meshStandardMaterial color={pal?.foliage ?? '#557d3e'} roughness={0.9} />
        </mesh>
      )}

      {/* Instanced rooftop solar panels (1.7 x 1.0 x 0.06 m) */}
      <instancedMesh
        ref={panelsRef}
        args={[undefined, undefined, built.panelMatrices.length]}
        castShadow
      >
        <boxGeometry args={[1.7, 0.06, 1.0]} />
        <meshPhysicalMaterial
          map={textures.solarCell}
          color="#172f52"
          metalness={0.38}
          roughness={0.14}
          clearcoat={0.85}
          emissive="#38bdf8"
          emissiveIntensity={panelEmissiveIntensity * 0.45}
        />
      </instancedMesh>

      {/* Focus / selection pulsing ring */}
      {(isFocusedNeighbour || isSelected) && (
        <mesh ref={focusRingRef} position={[0, 0.1, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[9.2, 9.9, 48]} />
          <meshBasicMaterial
            color={spec.isMyHouse ? '#ffffff' : '#fb923c'}
            transparent
            opacity={0.85}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {/* Floating My Home tag + battery % (collapses to crisp dot when zoomed out) */}
      {showLabels && spec.isMyHouse && (
        <Html
          position={[0, spec.footprint.h + 3.6, 0]}
          center
          distanceFactor={68}
          zIndexRange={[15, 0]}
          occlude
        >
          {collapsedLabels && !isSelected ? (
            <div
              className="pointer-events-none h-3 w-3 rounded-full bg-emerald-400 ring-2 ring-white/80 shadow-[0_0_10px_rgba(52,211,153,0.9)]"
              title="My Home"
            />
          ) : (
            <div
              style={{
                ...LIQUID_GLASS_PILL_STYLE,
                background: 'rgba(15, 18, 24, 0.85)',
                borderColor: 'rgba(52, 211, 153, 0.45)',
              }}
              className="pointer-events-none flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold text-white whitespace-nowrap"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.95)]" />
              <span>My Home</span>
              {telemetry?.batteryPct !== undefined && (
                <span className="text-emerald-300 tabular-nums">{Math.round(telemetry.batteryPct)}%</span>
              )}
            </div>
          )}
        </Html>
      )}
    </group>
  );
};

/** Community EV Charging Stations:
 *  - ev-a (ev-1): modern flat dark-grey canopy, warm amber lights, small shop building, 4 EV bays & cars
 *  - ev-b (ev-2): curved/winged white canopy with teal accent lighting, 4 EV bays, small teal kiosks & cars
 */
const EvStationMesh: React.FC<{
  spec: EvStationSpec;
  telemetry?: NodeTelemetry;
  solarTex: THREE.CanvasTexture;
  isSelected: boolean;
  isHovered: boolean;
  showLabels: boolean;
  reducedMotion: boolean;
  onHover: (id: NodeId | null) => void;
  onSelect: (id: NodeId) => void;
}> = ({
  spec,
  telemetry,
  solarTex,
  isSelected,
  isHovered,
  showLabels,
  reducedMotion,
  onHover,
  onSelect,
}) => {
  const isEv1 = spec.id === 'ev-a';
  const carsCharging = Math.max(0, Math.min(4, Math.round(telemetry?.carsCharging ?? 2)));
  const chargingKw = telemetry?.chargingKw ?? 0;
  const canopyPanelsRef = useRef<THREE.InstancedMesh>(null);
  const emissiveLift = isHovered || isSelected ? 0.12 : 0;

  const panelMatrices = useMemo(() => {
    const mats: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 6; c++) {
        dummy.position.set((isEv1 ? 1.5 : 0) - 5.0 + c * 2.0, 4.72, -2.0 + r * 2.0);
        dummy.rotation.set(0.08, 0, 0);
        dummy.updateMatrix();
        mats.push(dummy.matrix.clone());
      }
    }
    return mats;
  }, [isEv1]);

  useEffect(() => {
    const mesh = canopyPanelsRef.current;
    if (!mesh) return;
    panelMatrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
  }, [panelMatrices]);

  const bayXs = isEv1 ? [-3.2, -0.2, 2.8, 5.8] : [-5.4, -1.8, 1.8, 5.4];
  const carColors = ['#f1f5f9', '#334155', '#0ea5e9', '#d1d5db'];

  return (
    <group
      position={[spec.plotCenter.x, 0, spec.plotCenter.z]}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(spec.id);
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        onHover(null);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(spec.id);
      }}
    >
      {/* Crisp white diorama base slab */}
      <mesh position={[0, 0.09, 0]} receiveShadow>
        <boxGeometry args={[22.4, 0.18, 22.0]} />
        <meshStandardMaterial color="#f4f5f7" roughness={0.82} />
      </mesh>
      {/* Dark asphalt forecourt */}
      <mesh position={[0, 0.2, 0]} receiveShadow>
        <boxGeometry args={[21.4, 0.06, 20.8]} />
        <meshStandardMaterial
          color="#3b4048"
          roughness={0.88}
          emissive={isEv1 ? '#f59e0b' : '#14b8a6'}
          emissiveIntensity={emissiveLift}
        />
      </mesh>

      {isEv1 ? (
        /* ev-1 (matches Hyper Market + 4-bay service hall + rounded charcoal flat canopy photo) */
        <>
          {/* Rear 4-bay charcoal EV service / fast-charge hall */}
          <group position={[2.2, 0.24, -6.8]}>
            <mesh position={[0, 1.85, 0]} castShadow receiveShadow>
              <boxGeometry args={[14.4, 3.7, 4.6]} />
              <meshStandardMaterial color="#2a2e35" roughness={0.55} metalness={0.25} />
            </mesh>
            {/* Glowing warm illuminated service bay openings */}
            {([-4.8, -1.6, 1.6, 4.8] as const).map((bx) => (
              <mesh key={bx} position={[bx, 1.35, 2.34]}>
                <boxGeometry args={[2.5, 2.4, 0.08]} />
                <meshStandardMaterial color="#fef3c7" emissive="#f59e0b" emissiveIntensity={0.55} roughness={0.3} />
              </mesh>
            ))}
          </group>

          {/* Left white & charcoal Hyper Market shop building with warm golden band */}
          <group position={[-7.8, 0.24, -1.6]}>
            <mesh position={[0, 1.75, 0]} castShadow receiveShadow>
              <boxGeometry args={[5.2, 3.5, 11.8]} />
              <meshStandardMaterial color="#f1f3f6" roughness={0.72} />
            </mesh>
            <mesh position={[0, 3.62, 0]} castShadow>
              <boxGeometry args={[5.6, 0.26, 12.2]} />
              <meshStandardMaterial color="#2b3038" roughness={0.55} metalness={0.3} />
            </mesh>
            {/* Golden amber fascia band & glowing glass storefront */}
            <mesh position={[2.64, 2.85, 0]}>
              <boxGeometry args={[0.08, 0.26, 11.0]} />
              <meshStandardMaterial color="#fbbf24" emissive="#f59e0b" emissiveIntensity={1.25} />
            </mesh>
            <mesh position={[2.64, 1.35, 0]}>
              <boxGeometry args={[0.08, 2.3, 8.2]} />
              <meshStandardMaterial color="#fef08a" emissive="#fbbf24" emissiveIntensity={0.7} roughness={0.18} />
            </mesh>
          </group>

          {/* Sleek flat dark-grey canopy with glowing warm underside rim */}
          <mesh position={[1.5, 4.45, 1.2]} castShadow receiveShadow>
            <boxGeometry args={[13.6, 0.44, 7.6]} />
            <meshPhysicalMaterial color="#323740" metalness={0.42} roughness={0.38} clearcoat={0.4} />
          </mesh>
          <mesh position={[1.5, 4.2, 5.02]}>
            <boxGeometry args={[13.2, 0.14, 0.08]} />
            <meshStandardMaterial color="#fde68a" emissive="#f59e0b" emissiveIntensity={1.45} />
          </mesh>
          <mesh position={[1.5, 4.2, -2.62]}>
            <boxGeometry args={[13.2, 0.14, 0.08]} />
            <meshStandardMaterial color="#fde68a" emissive="#f59e0b" emissiveIntensity={1.45} />
          </mesh>
          {([-3.0, 1.5, 6.0] as const).map((px) => (
            <mesh key={px} position={[px, 2.25, 1.2]} castShadow>
              <boxGeometry args={[0.38, 4.2, 0.38]} />
              <meshStandardMaterial color="#e5e7eb" roughness={0.4} metalness={0.2} />
            </mesh>
          ))}
        </>
      ) : (
        /* ev-2 (matches sculpted white & teal futuristic canopy + 3 coffee kiosks + rear teal market photo) */
        <>
          {/* Rear teal-and-charcoal market strip */}
          <group position={[0, 0.24, -7.8]}>
            <mesh position={[0, 1.65, 0]} castShadow receiveShadow>
              <boxGeometry args={[18.6, 3.3, 3.4]} />
              <meshStandardMaterial color="#1e242c" roughness={0.48} metalness={0.35} />
            </mesh>
            <mesh position={[0, 2.9, 1.74]}>
              <boxGeometry args={[18.2, 0.38, 0.08]} />
              <meshStandardMaterial color="#14b8a6" emissive="#14b8a6" emissiveIntensity={1.35} />
            </mesh>
          </group>

          {/* Sculpted winged white canopy with glowing teal perimeter */}
          <mesh position={[0, 4.6, -0.4]} castShadow receiveShadow>
            <boxGeometry args={[14.2, 0.36, 7.6]} />
            <meshPhysicalMaterial color="#f8fafc" roughness={0.22} metalness={0.2} clearcoat={0.7} />
          </mesh>
          <mesh position={[0, 4.58, 3.44]}>
            <boxGeometry args={[14.4, 0.26, 0.12]} />
            <meshStandardMaterial color="#14b8a6" emissive="#14b8a6" emissiveIntensity={1.4} />
          </mesh>
          <mesh position={[0, 4.58, -4.24]}>
            <boxGeometry args={[14.4, 0.26, 0.12]} />
            <meshStandardMaterial color="#14b8a6" emissive="#14b8a6" emissiveIntensity={1.4} />
          </mesh>
          <mesh position={[-7.8, 4.18, -0.4]} rotation={[0, 0, 0.32]} castShadow>
            <boxGeometry args={[2.6, 0.28, 7.6]} />
            <meshPhysicalMaterial color="#f8fafc" roughness={0.22} clearcoat={0.7} />
          </mesh>
          <mesh position={[7.8, 4.18, -0.4]} rotation={[0, 0, -0.32]} castShadow>
            <boxGeometry args={[2.6, 0.28, 7.6]} />
            <meshPhysicalMaterial color="#f8fafc" roughness={0.22} clearcoat={0.7} />
          </mesh>
          {/* Sleek dark steel columns with glowing teal accent strips */}
          {([-5.2, -1.8, 1.8, 5.2] as const).map((px) => (
            <group key={px} position={[px, 2.32, -0.4]}>
              <mesh castShadow>
                <boxGeometry args={[0.34, 4.3, 0.44]} />
                <meshStandardMaterial color="#181d24" metalness={0.55} roughness={0.35} />
              </mesh>
              <mesh position={[0, 0, 0.24]}>
                <boxGeometry args={[0.09, 3.8, 0.04]} />
                <meshStandardMaterial color="#22d3ee" emissive="#14b8a6" emissiveIntensity={1.3} />
              </mesh>
            </group>
          ))}
          {/* 3 small dark-glass & teal coffee/service kiosks along front edge */}
          {([-6.2, 0, 6.2] as const).map((kx) => (
            <group key={kx} position={[kx, 0.24, 7.4]}>
              <mesh position={[0, 1.3, 0]} castShadow receiveShadow>
                <boxGeometry args={[3.4, 2.6, 2.8]} />
                <meshStandardMaterial color="#1a2028" roughness={0.38} metalness={0.35} />
              </mesh>
              <mesh position={[0, 2.48, 1.44]}>
                <boxGeometry args={[3.5, 0.28, 0.08]} />
                <meshStandardMaterial color="#14b8a6" emissive="#14b8a6" emissiveIntensity={1.35} />
              </mesh>
              <mesh position={[-1.72, 1.3, 0]}>
                <boxGeometry args={[0.08, 2.5, 2.6]} />
                <meshStandardMaterial color="#14b8a6" emissive="#14b8a6" emissiveIntensity={1.0} />
              </mesh>
            </group>
          ))}
        </>
      )}

      {/* Instanced solar panels on canopy */}
      <instancedMesh
        ref={canopyPanelsRef}
        args={[undefined, undefined, panelMatrices.length]}
      >
        <boxGeometry args={[1.8, 0.06, 1.75]} />
        <meshStandardMaterial
          map={solarTex}
          color="#10243f"
          metalness={0.3}
          roughness={0.25}
          emissive="#22d3ee"
          emissiveIntensity={0.14}
        />
      </instancedMesh>

      {/* 4 charging bays + chargers + parked electric cars */}
      {bayXs.map((bx, idx) => (
        <group key={bx} position={[bx, 0.2, 0.5]}>
          <mesh position={[-1.4, 0.05, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[0.12, 6.4]} />
            <meshBasicMaterial color="#e5e7eb" />
          </mesh>
          <mesh position={[0, 0.95, -3.4]} castShadow>
            <boxGeometry args={[0.45, 1.8, 0.34]} />
            <meshStandardMaterial color={isEv1 ? '#e5e7eb' : '#1f2937'} roughness={0.4} />
          </mesh>
          <mesh position={[0, 1.35, -3.2]}>
            <boxGeometry args={[0.32, 0.32, 0.06]} />
            <meshStandardMaterial
              color={isEv1 ? '#fbbf24' : '#22d3ee'}
              emissive={isEv1 ? '#f59e0b' : '#22d3ee'}
              emissiveIntensity={idx < carsCharging ? 1.4 : 0.25}
            />
          </mesh>
          {idx < carsCharging && (
            <ParkedCar
              position={[0, 0.04, 0.4]}
              color={carColors[idx % carColors.length] ?? '#d1d5db'}
              charging
              reducedMotion={reducedMotion}
            />
          )}
        </group>
      ))}

      {/* Battery cabinet (anchor preserved) */}
      <group position={[-8.6, 1.2, 6.8]}>
        <mesh castShadow receiveShadow>
          <boxGeometry args={[2.8, 1.9, 1.2]} />
          <meshStandardMaterial color="#d1d5db" roughness={0.5} metalness={0.2} />
        </mesh>
        <mesh position={[0, 0.1, 0.62]}>
          <boxGeometry args={[2.0, 0.24, 0.04]} />
          <meshStandardMaterial color="#22d3ee" emissive="#22d3ee" emissiveIntensity={1.1} />
        </mesh>
      </group>

      {/* Floating station label */}
      {showLabels && (
        <Html position={[0, 6.2, 0]} center distanceFactor={70} zIndexRange={[10, 0]}>
          <div
            style={LIQUID_GLASS_PILL_STYLE}
            className="pointer-events-none flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium text-white whitespace-nowrap tabular-nums"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 shadow-[0_0_5px_rgba(34,211,238,0.9)]" />
            <span>
              {isEv1 ? 'EV Maple' : 'EV Palm'} · {chargingKw.toFixed(1)} kW
            </span>
          </div>
        </Html>
      )}
    </group>
  );
};

/** Grid Substation Compound Diorama (x = -65, north row):
 *  Fenced gravel compound on white diorama base, 2 grey finned transformers, steel lattice gantry
 *  with insulators & busbars, small control room, yellow warning signs, transmission pole & cable trenches.
 */
const SubstationMesh: React.FC<{
  layout: ColonyLayout;
  warningTex: THREE.CanvasTexture;
  isSelected: boolean;
  isHovered: boolean;
  showLabels: boolean;
  onHover: (id: NodeId | null) => void;
  onSelect: (id: NodeId) => void;
}> = ({ layout, warningTex, isSelected, isHovered, showLabels, onHover, onSelect }) => {
  const { plotCenter } = layout.substation;
  const emissiveLift = isHovered || isSelected ? 0.12 : 0;

  return (
    <group
      position={[plotCenter.x, 0, plotCenter.z]}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover('grid');
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        onHover(null);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect('grid');
      }}
    >
      {/* Crisp white diorama base slab + gravel bed */}
      <mesh position={[0, 0.09, 0]} receiveShadow>
        <boxGeometry args={[22.0, 0.18, 22.0]} />
        <meshStandardMaterial color="#f4f5f7" roughness={0.82} />
      </mesh>
      <mesh position={[0, 0.2, 0]} receiveShadow>
        <boxGeometry args={[20.8, 0.08, 20.6]} />
        <meshStandardMaterial color="#8c9096" roughness={0.96} />
      </mesh>

      {/* Dark concrete cable trenches connecting transformers, gantry & control room */}
      <mesh position={[-1.5, 0.25, 2.2]} receiveShadow>
        <boxGeometry args={[12.5, 0.05, 0.85]} />
        <meshStandardMaterial color="#4b525c" roughness={0.85} />
      </mesh>
      <mesh position={[5.2, 0.25, -1.0]} receiveShadow>
        <boxGeometry args={[0.85, 0.05, 9.0]} />
        <meshStandardMaterial color="#4b525c" roughness={0.85} />
      </mesh>

      {/* Perimeter mesh fence + steel corner posts */}
      {([
        [0, 1.25, -9.8, 20.4, 2.1, 0.12],
        [0, 1.25, 9.8, 20.4, 2.1, 0.12],
        [-10.2, 1.25, 0, 0.12, 2.1, 19.6],
        [10.2, 1.25, 0, 0.12, 2.1, 19.6],
      ] as const).map(([x, y, z, w, h, d], i) => (
        <mesh key={i} position={[x, y, z]}>
          <boxGeometry args={[w, h, d]} />
          <meshStandardMaterial color="#94a3b8" transparent opacity={0.3} metalness={0.5} />
        </mesh>
      ))}
      {([-10.2, 0, 10.2] as const).map((px) =>
        ([-9.8, 9.8] as const).map((pz) => (
          <mesh key={`${px}_${pz}`} position={[px, 1.3, pz]}>
            <boxGeometry args={[0.18, 2.3, 0.18]} />
            <meshStandardMaterial color="#475569" metalness={0.5} />
          </mesh>
        ))
      )}

      {/* 2 Grey Pad-Mount Transformers with cooling fins & 3 ceramic bushings each */}
      {([-5.2, -0.2] as const).map((tx) => (
        <group key={tx} position={[tx, 0.24, -1.2]}>
          {/* Concrete pad */}
          <mesh position={[0, 0.12, 0]} receiveShadow>
            <boxGeometry args={[4.2, 0.24, 3.8]} />
            <meshStandardMaterial color="#cbd5e1" roughness={0.85} />
          </mesh>
          {/* Main grey transformer tank */}
          <mesh position={[0, 1.65, 0]} castShadow receiveShadow>
            <boxGeometry args={[3.2, 2.8, 2.6]} />
            <meshStandardMaterial
              color="#6b7280"
              metalness={0.45}
              roughness={0.52}
              emissive="#60a5fa"
              emissiveIntensity={emissiveLift}
            />
          </mesh>
          {/* Side cooling radiator fins */}
          {([-1.75, 1.75] as const).map((fx) => (
            <mesh key={fx} position={[fx, 1.6, 0]} castShadow>
              <boxGeometry args={[0.26, 2.2, 2.2]} />
              <meshStandardMaterial color="#525a66" metalness={0.5} roughness={0.45} />
            </mesh>
          ))}
          {/* 3 porcelain HV bushings */}
          {([-0.9, 0, 0.9] as const).map((bx) => (
            <mesh key={bx} position={[bx, 3.55, 0]} castShadow>
              <cylinderGeometry args={[0.14, 0.2, 1.1, 8]} />
              <meshStandardMaterial color="#e2e8f0" roughness={0.28} />
            </mesh>
          ))}
        </group>
      ))}

      {/* Steel Lattice Gantry with insulators & overhead busbars behind transformers */}
      <group position={[-2.7, 0.24, -6.2]}>
        {([-5.4, 0, 5.4] as const).map((gx) => (
          <mesh key={gx} position={[gx, 3.8, 0]} castShadow>
            <cylinderGeometry args={[0.28, 0.42, 7.6, 4]} />
            <meshStandardMaterial color="#64748b" wireframe />
          </mesh>
        ))}
        {/* Horizontal gantry beam */}
        <mesh position={[0, 7.4, 0]} castShadow>
          <boxGeometry args={[12.2, 0.45, 0.55]} />
          <meshStandardMaterial color="#64748b" metalness={0.5} roughness={0.45} />
        </mesh>
        {/* 3 overhead busbar conductors + insulators */}
        {([-0.6, 0, 0.6] as const).map((bz) => (
          <mesh key={bz} position={[0, 6.8, bz]}>
            <boxGeometry args={[11.6, 0.08, 0.08]} />
            <meshStandardMaterial color="#cbd5e1" metalness={0.7} roughness={0.25} />
          </mesh>
        ))}
      </group>

      {/* Small Control Room Building on right */}
      <group position={[5.8, 0.24, 3.8]}>
        <mesh position={[0, 1.6, 0]} castShadow receiveShadow>
          <boxGeometry args={[5.4, 3.2, 4.4]} />
          <meshStandardMaterial color="#e5e7eb" roughness={0.75} />
        </mesh>
        <mesh position={[0, 3.3, 0]} castShadow>
          <boxGeometry args={[5.8, 0.24, 4.8]} />
          <meshStandardMaterial color="#475569" roughness={0.6} />
        </mesh>
        <mesh position={[0, 1.85, 2.24]}>
          <boxGeometry args={[2.2, 1.1, 0.06]} />
          <meshStandardMaterial color="#1e293b" roughness={0.2} metalness={0.5} />
        </mesh>
      </group>

      {/* Tall steel lattice transmission tower on west side of compound */}
      <group position={[-8.0, 0.24, -6.0]}>
        <mesh position={[0, 6.5, 0]}>
          <cylinderGeometry args={[0.35, 1.2, 13.0, 4]} />
          <meshStandardMaterial color="#64748b" wireframe />
        </mesh>
        <mesh position={[0, 11.8, 0]}>
          <boxGeometry args={[0.3, 0.3, 4.4]} />
          <meshStandardMaterial color="#64748b" />
        </mesh>
      </group>

      {/* Yellow warning signs on front & side fence */}
      <mesh position={[-3.2, 1.5, 9.92]}>
        <planeGeometry args={[1.3, 1.3]} />
        <meshBasicMaterial map={warningTex} />
      </mesh>
      <mesh position={[3.2, 1.5, 9.92]}>
        <planeGeometry args={[1.3, 1.3]} />
        <meshBasicMaterial map={warningTex} />
      </mesh>

      {showLabels && (
        <Html position={[0, 6.0, 0]} center distanceFactor={70} zIndexRange={[10, 0]}>
          <div
            style={LIQUID_GLASS_PILL_STYLE}
            className="pointer-events-none flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium text-white whitespace-nowrap"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-blue-400 shadow-[0_0_5px_rgba(96,165,250,0.9)]" />
            <span>Grid</span>
          </div>
        </Html>
      )}
    </group>
  );
};

/** Community Park Diorama beside House 8 (south-east plot at x = 65, z = 20.5) */
const CommunityParkMesh: React.FC<{
  nightFactor: number;
  showLabels: boolean;
}> = ({ nightFactor, showLabels }) => {
  return (
    <group position={[65, 0, COLONY_BOUNDS.southRowZ]}>
      {/* Crisp white diorama base slab + lush trimmed park lawn */}
      <mesh position={[0, 0.09, 0]} receiveShadow>
        <boxGeometry args={[22.0, 0.18, 22.0]} />
        <meshStandardMaterial color="#f4f5f7" roughness={0.82} />
      </mesh>
      <mesh position={[0, 0.2, 0]} receiveShadow>
        <boxGeometry args={[21.0, 0.08, 21.0]} />
        <meshStandardMaterial color="#588740" roughness={0.92} />
      </mesh>

      {/* Pale stone walking paths (cross + central circular plaza) */}
      <mesh position={[0, 0.25, 0]} receiveShadow>
        <boxGeometry args={[2.6, 0.05, 20.6]} />
        <meshStandardMaterial color="#dcd6cc" roughness={0.88} />
      </mesh>
      <mesh position={[0, 0.25, 0]} receiveShadow>
        <boxGeometry args={[20.6, 0.05, 2.6]} />
        <meshStandardMaterial color="#dcd6cc" roughness={0.88} />
      </mesh>
      <mesh position={[0, 0.26, 0]} receiveShadow>
        <cylinderGeometry args={[4.4, 4.4, 0.06, 24]} />
        <meshStandardMaterial color="#e4dfd6" roughness={0.85} />
      </mesh>

      {/* Central tiered turquoise water fountain */}
      <group position={[0, 0.28, 0]}>
        <mesh position={[0, 0.28, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[2.1, 2.25, 0.56, 20]} />
          <meshStandardMaterial color="#f1f5f9" roughness={0.7} />
        </mesh>
        <mesh position={[0, 0.48, 0]}>
          <cylinderGeometry args={[1.85, 1.85, 0.18, 20]} />
          <meshStandardMaterial
            color="#38b2c9"
            roughness={0.12}
            metalness={0.2}
            emissive="#0e7490"
            emissiveIntensity={0.2 + nightFactor * 0.45}
          />
        </mesh>
        <mesh position={[0, 0.95, 0]} castShadow>
          <cylinderGeometry args={[0.35, 0.48, 0.9, 12]} />
          <meshStandardMaterial color="#e5e7eb" roughness={0.65} />
        </mesh>
        <mesh position={[0, 1.45, 0]} castShadow>
          <cylinderGeometry args={[0.85, 0.45, 0.22, 16]} />
          <meshStandardMaterial color="#f1f5f9" roughness={0.65} />
        </mesh>
      </group>

      {/* 4 warm wooden park benches around the central plaza */}
      {([
        [0, 3.5, 0],
        [0, -3.5, Math.PI],
        [3.5, 0, -Math.PI / 2],
        [-3.5, 0, Math.PI / 2],
      ] as const).map(([bx, bz, rotY], i) => (
        <group key={i} position={[bx, 0.28, bz]} rotation={[0, rotY, 0]}>
          <mesh position={[0, 0.44, 0]} castShadow>
            <boxGeometry args={[1.7, 0.1, 0.52]} />
            <meshStandardMaterial color="#9c6e46" roughness={0.78} />
          </mesh>
          <mesh position={[0, 0.72, 0.22]} castShadow>
            <boxGeometry args={[1.7, 0.36, 0.08]} />
            <meshStandardMaterial color="#9c6e46" roughness={0.78} />
          </mesh>
          <mesh position={[-0.65, 0.22, 0]}>
            <boxGeometry args={[0.1, 0.44, 0.46]} />
            <meshStandardMaterial color="#374151" metalness={0.4} />
          </mesh>
          <mesh position={[0.65, 0.22, 0]}>
            <boxGeometry args={[0.1, 0.44, 0.46]} />
            <meshStandardMaterial color="#374151" metalness={0.4} />
          </mesh>
        </group>
      ))}

      {/* Shaded timber gazebo / pergola in north-east corner */}
      <group position={[6.0, 0.24, -6.0]}>
        <mesh position={[0, 0.08, 0]} receiveShadow>
          <boxGeometry args={[5.2, 0.16, 5.2]} />
          <meshStandardMaterial color="#d9d3c8" roughness={0.85} />
        </mesh>
        {([-2.2, 2.2] as const).map((px) =>
          ([-2.2, 2.2] as const).map((pz) => (
            <mesh key={`${px}_${pz}`} position={[px, 1.55, pz]} castShadow>
              <boxGeometry args={[0.22, 2.9, 0.22]} />
              <meshStandardMaterial color="#8d5d3c" roughness={0.75} />
            </mesh>
          ))
        )}
        <mesh position={[0, 3.05, 0]} castShadow>
          <boxGeometry args={[5.4, 0.18, 5.4]} />
          <meshStandardMaterial color="#9c6e46" roughness={0.78} />
        </mesh>
        {/* Picnic table inside gazebo */}
        <mesh position={[0, 0.78, 0]} castShadow>
          <boxGeometry args={[2.0, 0.1, 1.1]} />
          <meshStandardMaterial color="#a6764b" roughness={0.78} />
        </mesh>
      </group>

      {/* Small kids' play corner (swing set + slide) in south-west quadrant */}
      <group position={[-6.0, 0.24, 6.0]}>
        <mesh position={[0, 0.05, 0]} receiveShadow>
          <boxGeometry args={[5.6, 0.1, 5.2]} />
          <meshStandardMaterial color="#d8c39e" roughness={0.95} />
        </mesh>
        {/* Swing A-frame */}
        <mesh position={[-1.4, 1.35, -0.6]} castShadow>
          <cylinderGeometry args={[0.07, 0.09, 2.7, 6]} />
          <meshStandardMaterial color="#475569" metalness={0.4} />
        </mesh>
        <mesh position={[1.4, 1.35, -0.6]} castShadow>
          <cylinderGeometry args={[0.07, 0.09, 2.7, 6]} />
          <meshStandardMaterial color="#475569" metalness={0.4} />
        </mesh>
        <mesh position={[0, 2.65, -0.6]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <cylinderGeometry args={[0.07, 0.07, 3.0, 6]} />
          <meshStandardMaterial color="#475569" metalness={0.4} />
        </mesh>
        {/* Slide */}
        <mesh position={[1.4, 0.9, 1.2]} rotation={[0.45, 0, 0]} castShadow>
          <boxGeometry args={[0.7, 0.12, 2.4]} />
          <meshStandardMaterial color="#f59e0b" roughness={0.4} />
        </mesh>
      </group>

      {/* Ornamental park trees & colorful flower beds (amber/coral/white — zero purple) */}
      {([
        [-6.6, -6.4, 1.55],
        [-3.8, -7.8, 1.15],
        [6.8, 6.4, 1.45],
        [4.2, 7.6, 1.1],
        [-7.8, -2.5, 1.2],
      ] as const).map(([tx, tz, sc], idx) => (
        <group key={idx} position={[tx, 0.24, tz]}>
          <mesh position={[0, 1.2 * sc, 0]} castShadow>
            <cylinderGeometry args={[0.16, 0.22, 2.4 * sc, 6]} />
            <meshStandardMaterial color="#6d513b" roughness={0.9} />
          </mesh>
          <mesh position={[0, 2.6 * sc, 0]} castShadow>
            <dodecahedronGeometry args={[1.25 * sc, 1]} />
            <meshStandardMaterial color={idx % 2 === 0 ? '#477a38' : '#588c3f'} roughness={0.85} />
          </mesh>
        </group>
      ))}

      {/* Flower beds with warm coral & marigold blooms */}
      {([
        [-4.2, -3.6, '#f97316'],
        [4.2, 3.6, '#fbbf24'],
        [-4.2, 3.6, '#fb7185'],
        [4.2, -3.6, '#fbbf24'],
      ] as const).map(([fx, fz, color], i) => (
        <group key={i} position={[fx, 0.34, fz]}>
          <mesh>
            <cylinderGeometry args={[1.0, 1.05, 0.24, 10]} />
            <meshStandardMaterial color="#466e34" roughness={0.9} />
          </mesh>
          <mesh position={[0, 0.16, 0]}>
            <cylinderGeometry args={[0.72, 0.78, 0.14, 10]} />
            <meshStandardMaterial color={color} roughness={0.75} />
          </mesh>
        </group>
      ))}

      {/* Warm park lamp posts */}
      {([
        [-2.2, -7.2],
        [2.2, 7.2],
      ] as const).map(([lx, lz], i) => (
        <group key={i} position={[lx, 0.24, lz]}>
          <mesh position={[0, 1.8, 0]} castShadow>
            <cylinderGeometry args={[0.07, 0.1, 3.6, 6]} />
            <meshStandardMaterial color="#374151" metalness={0.45} />
          </mesh>
          <mesh position={[0, 3.7, 0]}>
            <sphereGeometry args={[0.24, 8, 8]} />
            <meshBasicMaterial
              color="#fde68a"
              transparent
              opacity={nightFactor > 0.2 ? 0.95 : 0.45}
            />
          </mesh>
        </group>
      ))}

      {showLabels && (
        <Html position={[0, 4.8, 0]} center distanceFactor={70} zIndexRange={[10, 0]}>
          <div
            style={LIQUID_GLASS_PILL_STYLE}
            className="pointer-events-none flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium text-white whitespace-nowrap"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.9)]" />
            <span>Park</span>
          </div>
        </Html>
      )}
    </group>
  );
};

/** Physical Poles, Street Lights, Catenary Wires, Service Drops & West Pylons */
const ElectricalNetworkMeshes: React.FC<{
  layout: ColonyLayout;
  network: ColonyNetwork;
  nightFactor: number;
  showLabels: boolean;
  fadeMyHouseObstructions: boolean;
}> = ({ layout, network, nightFactor, showLabels, fadeMyHouseObstructions }) => {
  // Poles directly in front of My House (x=13, z=-20.5) that block the "My House" close-up camera
  const isBlockingPole = (poleId: string) => poleId === 'pole-n-3' || poleId === 'pole-n-4';

  const wireEntries = useMemo(() => {
    const entries: Array<{ geom: THREE.TubeGeometry; blocksMyHouse: boolean }> = [];
    for (const edge of network.edges) {
      const a = network.nodes.get(edge.from);
      const b = network.nodes.get(edge.to);
      if (!a || !b) continue;

      const blocksMyHouse =
        (isBlockingPole(edge.from) && isBlockingPole(edge.to)) ||
        edge.from === 'house-3' ||
        edge.to === 'house-3';

      if (edge.kind === 'overhead' || edge.kind === 'transmission') {
        // 3 parallel conductors offset along cross-arm
        for (const offset of [-0.95, 0, 0.95]) {
          const p0 = { x: a.pos.x, y: a.pos.y, z: a.pos.z + offset };
          const p1 = { x: b.pos.x, y: b.pos.y, z: b.pos.z + offset };
          const pts = sampleCatenary(p0, p1, edge.sagRatio, 2.0).map(
            (p) => new THREE.Vector3(p.x, p.y, p.z)
          );
          const curve = new THREE.CatmullRomCurve3(pts);
          entries.push({
            geom: new THREE.TubeGeometry(curve, Math.max(8, pts.length), 0.03, 5, false),
            blocksMyHouse,
          });
        }
      } else {
        const pts = sampleCatenary(a.pos, b.pos, edge.sagRatio, 1.5).map(
          (p) => new THREE.Vector3(p.x, p.y, p.z)
        );
        const curve = new THREE.CatmullRomCurve3(pts);
        entries.push({
          geom: new THREE.TubeGeometry(curve, Math.max(6, pts.length), 0.025, 4, false),
          blocksMyHouse,
        });
      }
    }
    return entries;
  }, [network]);

  useEffect(() => {
    return () => {
      wireEntries.forEach((e) => e.geom.dispose());
    };
  }, [wireEntries]);

  return (
    <group>
      {/* 14 tapered street poles */}
      {layout.poles.map((pole) => {
        const faded = fadeMyHouseObstructions && isBlockingPole(pole.id);
        return (
          <group key={pole.id} position={[pole.x, 0, pole.z]}>
            <mesh position={[0, pole.height / 2, 0]} castShadow={!faded}>
              <cylinderGeometry args={[0.16, 0.28, pole.height, 8]} />
              <meshStandardMaterial
                color="#7b6a58"
                roughness={0.85}
                transparent={faded}
                opacity={faded ? 0.14 : 1}
                depthWrite={!faded}
              />
            </mesh>
            {/* 2.4 m cross-arm */}
            <mesh position={[0, pole.height - 0.5, 0]}>
              <boxGeometry args={[0.2, 0.2, 2.4]} />
              <meshStandardMaterial
                color="#57534e"
                roughness={0.7}
                transparent={faded}
                opacity={faded ? 0.14 : 1}
                depthWrite={!faded}
              />
            </mesh>
            {/* 3 porcelain insulators */}
            {([-0.95, 0, 0.95] as const).map((oz) => (
              <mesh key={oz} position={[0, pole.height - 0.3, oz]}>
                <cylinderGeometry args={[0.08, 0.1, 0.22, 6]} />
                <meshStandardMaterial
                  color="#e5e7eb"
                  roughness={0.3}
                  transparent={faded}
                  opacity={faded ? 0.14 : 1}
                  depthWrite={!faded}
                />
              </mesh>
            ))}
            {/* Alternating street lights with warm night glow halos & asphalt light pools */}
            {pole.hasStreetLight && (
              <group position={[0, pole.height - 1.4, pole.side === 'north' ? 1.1 : -1.1]}>
                <mesh>
                  <boxGeometry args={[0.35, 0.14, 1.2]} />
                  <meshStandardMaterial
                    color="#4b5563"
                    transparent={faded}
                    opacity={faded ? 0.14 : 1}
                    depthWrite={!faded}
                  />
                </mesh>
                <mesh position={[0, -0.1, pole.side === 'north' ? 0.35 : -0.35]}>
                  <sphereGeometry args={[0.28, 10, 10]} />
                  <meshBasicMaterial
                    color="#ffe49e"
                    transparent
                    opacity={faded ? 0.1 : nightFactor > 0.25 ? 1 : 0.22}
                  />
                </mesh>
                {nightFactor > 0.25 && !faded && (
                  <>
                    {/* Soft warm lamp halo */}
                    <mesh position={[0, -0.1, pole.side === 'north' ? 0.35 : -0.35]}>
                      <sphereGeometry args={[0.78, 10, 10]} />
                      <meshBasicMaterial
                        color="#ffba52"
                        transparent
                        opacity={0.26 * nightFactor}
                        blending={THREE.AdditiveBlending}
                        depthWrite={false}
                      />
                    </mesh>
                    {/* Warm golden light pool projected onto the road below */}
                    <mesh
                      position={[0, -(pole.height - 1.46), pole.side === 'north' ? 1.6 : -1.6]}
                      rotation={[-Math.PI / 2, 0, 0]}
                    >
                      <circleGeometry args={[5.4, 18]} />
                      <meshBasicMaterial
                        color="#ffb74d"
                        transparent
                        opacity={0.24 * nightFactor}
                        blending={THREE.AdditiveBlending}
                        depthWrite={false}
                      />
                    </mesh>
                    <mesh
                      position={[0, -(pole.height - 1.47), pole.side === 'north' ? 1.6 : -1.6]}
                      rotation={[-Math.PI / 2, 0, 0]}
                    >
                      <circleGeometry args={[2.6, 16]} />
                      <meshBasicMaterial
                        color="#ffe082"
                        transparent
                        opacity={0.22 * nightFactor}
                        blending={THREE.AdditiveBlending}
                        depthWrite={false}
                      />
                    </mesh>
                  </>
                )}
              </group>
            )}
          </group>
        );
      })}

      {/* West transmission pylons (outside the wall) */}
      {layout.pylons.map((pylon, idx) => (
        <group key={pylon.id} position={[pylon.x, 0, pylon.z]}>
          <mesh position={[0, pylon.height / 2, 0]}>
            <cylinderGeometry args={[0.45, 2.4, pylon.height, 4]} />
            <meshStandardMaterial color="#64748b" wireframe />
          </mesh>
          <mesh position={[0, pylon.height - 2.5, 0]}>
            <boxGeometry args={[0.4, 0.4, 6.2]} />
            <meshStandardMaterial color="#64748b" />
          </mesh>
          {showLabels && idx === 0 && (
            <Html position={[0, pylon.height + 1.8, 0]} center distanceFactor={76} zIndexRange={[10, 0]}>
              <div
                style={LIQUID_GLASS_PILL_STYLE}
                className="pointer-events-none rounded-full px-2 py-0.5 text-[10px] font-medium text-white/90 whitespace-nowrap"
              >
                City grid
              </div>
            </Html>
          )}
        </group>
      ))}

      {/* Physical overhead wires + service drops */}
      {wireEntries.map(({ geom, blocksMyHouse }, idx) => {
        const faded = fadeMyHouseObstructions && blocksMyHouse;
        return (
          <mesh key={idx} geometry={geom}>
            <meshStandardMaterial
              color="#1f242b"
              roughness={0.6}
              metalness={0.35}
              transparent={faded}
              opacity={faded ? 0.14 : 1}
              depthWrite={!faded}
            />
          </mesh>
        );
      })}
    </group>
  );
};

/** Animated Energy Flow Cables + Single InstancedMesh Energy Packets (<=600) + Glow Trails + Destination Rings */
const EnergyFlowsLayer: React.FC<{
  flows: ColonyFlow[];
  network: ColonyNetwork;
  layout: ColonyLayout;
  showFlows: boolean;
  showLabels: boolean;
  showAmbientFlows: boolean;
  resolvedQuality: ResolvedQuality;
  reducedMotion: boolean;
}> = ({
  flows,
  network,
  layout,
  showFlows,
  showLabels,
  showAmbientFlows,
  resolvedQuality,
  reducedMotion,
}) => {
  const { invalidate } = useThree();
  const packetsRef = useRef<THREE.InstancedMesh>(null);
  const trailsRef = useRef<THREE.InstancedMesh>(null);
  const animatedMapRef = useRef<Map<string, AnimatedFlowState>>(new Map());

  // Reusable per-frame objects (zero allocations inside useFrame!)
  const tmpMatrix = useMemo(() => new THREE.Matrix4(), []);
  const tmpPos = useMemo(() => new THREE.Vector3(), []);
  const tmpQuat = useMemo(() => new THREE.Quaternion(), []);
  const tmpScale = useMemo(() => new THREE.Vector3(1, 1, 1), []);
  const tmpColor = useMemo(() => new THREE.Color(), []);

  const filteredFlows = useMemo(() => {
    if (!showFlows) return [];
    return flows.filter((f) => showAmbientFlows || f.type !== 'ambient');
  }, [flows, showFlows, showAmbientFlows]);

  // Precompute routes & TubeGeometries for visible flows
  const routedFlows = useMemo(() => {
    return filteredFlows
      .map((flow) => {
        const route = routeBetween(network, flow.from, flow.to, 0.5);
        if (!route || route.points.length < 2) return null;
        const cumLen = buildCumulativeLengths(route.points);
        const curvePts = route.points
          .filter((_, idx) => idx % 2 === 0 || idx === route.points.length - 1)
          .map((p) => new THREE.Vector3(p.x, p.y + 0.08, p.z));
        const curve = new THREE.CatmullRomCurve3(curvePts);
        const radius =
          flow.type === 'ambient'
            ? 0.045
            : Math.min(0.14, 0.06 + (Math.max(0, flow.kw - 1) / 5) * 0.08);
        const geom = new THREE.TubeGeometry(curve, Math.max(12, Math.min(80, curvePts.length * 2)), radius, 6, false);
        return { flow, route, cumLen, geom };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [filteredFlows, network]);

  useEffect(() => {
    return () => {
      routedFlows.forEach((r) => r.geom.dispose());
    };
  }, [routedFlows]);

  // Node center lookup for destination pulsing rings
  const nodeGroundPos = useMemo(() => {
    const map = new Map<NodeId, { x: number; z: number }>();
    for (const h of layout.houses) map.set(h.id, h.plotCenter);
    for (const ev of layout.evStations) map.set(ev.id, ev.plotCenter);
    map.set('grid', layout.substation.plotCenter);
    return map;
  }, [layout]);

  const maxPackets = resolvedQuality === 'low' ? MAX_PACKETS_LOW : MAX_PACKETS_HIGH;

  useFrame(({ clock }, delta) => {
    const dtMs = Math.min(100, delta * 1000);
    animatedMapRef.current = stepAnimatedFlows(animatedMapRef.current, filteredFlows, dtMs);

    const mesh = packetsRef.current;
    if (!mesh) return;

    if (reducedMotion || !showFlows || routedFlows.length === 0) {
      mesh.count = 0;
      if (trailsRef.current) trailsRef.current.count = 0;
      return;
    }

    const trailMesh = trailsRef.current;
    const t = clock.getElapsedTime();
    let count = 0;

    for (let fIdx = 0; fIdx < routedFlows.length && count < maxPackets; fIdx++) {
      const routed = routedFlows[fIdx];
      if (!routed) continue;
      const { flow, route, cumLen } = routed;
      if (route.totalLength < 1 || flow.kw <= 0) continue;
      const anim = animatedMapRef.current.get(flow.id);
      const displayKw = anim?.displayKw ?? flow.kw;
      const speed = computePacketSpeed(displayKw, flow.type);
      const spacing = computePacketSpacing(displayKw, flow.type);
      const offset = (t * speed) % spacing;

      tmpColor.set(FLOW_COLORS[flow.type]);
      const scaleFactor = flow.type === 'ambient' ? 0.65 : 1.0;

      for (let d = offset; d < route.totalLength && count < maxPackets; d += spacing) {
        const pt = samplePolylineAtDistance(route.points, cumLen, d);
        tmpPos.set(pt.x, pt.y + 0.12, pt.z);
        tmpScale.set(scaleFactor, scaleFactor, scaleFactor);
        tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
        mesh.setMatrixAt(count, tmpMatrix);
        mesh.setColorAt(count, tmpColor);

        if (trailMesh) {
          const trailDist = Math.max(0, d - 0.85);
          const tPt = samplePolylineAtDistance(route.points, cumLen, trailDist);
          tmpPos.set(tPt.x, tPt.y + 0.12, tPt.z);
          tmpScale.set(scaleFactor * 1.45, scaleFactor * 1.45, scaleFactor * 1.45);
          tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
          trailMesh.setMatrixAt(count, tmpMatrix);
          trailMesh.setColorAt(count, tmpColor);
        }
        count++;
      }
    }

    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    if (trailMesh) {
      trailMesh.count = count;
      trailMesh.instanceMatrix.needsUpdate = true;
      if (trailMesh.instanceColor) trailMesh.instanceColor.needsUpdate = true;
    }

    if (count > 0) {
      invalidate();
    }
  });

  // Up to 6 strongest non-ambient flow labels
  const labelFlows = useMemo(() => {
    if (!showLabels) return [];
    return routedFlows
      .filter((r) => r.flow.type !== 'ambient' && r.flow.label)
      .sort((a, b) => b.flow.kw - a.flow.kw)
      .slice(0, 6);
  }, [routedFlows, showLabels]);

  // Unique destination pulsing rings for primary (non-ambient) flows
  const destRings = useMemo(() => {
    const seen = new Map<NodeId, string>();
    for (const r of routedFlows) {
      if (r.flow.type === 'ambient') continue;
      if (!seen.has(r.flow.to)) {
        seen.set(r.flow.to, FLOW_COLORS[r.flow.type]);
      }
    }
    return Array.from(seen.entries());
  }, [routedFlows]);

  return (
    <group>
      {/* Glow cables */}
      {routedFlows.map(({ flow, geom }) => (
        <mesh key={flow.id} geometry={geom}>
          <meshBasicMaterial
            color={FLOW_COLORS[flow.type]}
            transparent
            opacity={flow.type === 'ambient' ? 0.45 : flow.type === 'pending' ? 0.6 : 0.9}
            blending={resolvedQuality === 'low' ? THREE.NormalBlending : THREE.AdditiveBlending}
            depthWrite={false}
          />
        </mesh>
      ))}

      {/* Single InstancedMesh for all animated energy packets */}
      <instancedMesh
        ref={packetsRef}
        args={[undefined, undefined, maxPackets]}
        frustumCulled={false}
      >
        <sphereGeometry args={[0.18, 8, 8]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>

      {/* Soft additive glow trail behind moving packets (high quality) */}
      {resolvedQuality !== 'low' && (
        <instancedMesh
          ref={trailsRef}
          args={[undefined, undefined, maxPackets]}
          frustumCulled={false}
        >
          <sphereGeometry args={[0.24, 6, 6]} />
          <meshBasicMaterial
            transparent
            opacity={0.34}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            toneMapped={false}
          />
        </instancedMesh>
      )}

      {/* Destination pulsing ground rings */}
      {destRings.map(([nodeId, color]) => {
        const pos = nodeGroundPos.get(nodeId);
        if (!pos) return null;
        return (
          <DestinationRing
            key={nodeId}
            x={pos.x}
            z={pos.z}
            color={color}
            reducedMotion={reducedMotion}
          />
        );
      })}

      {/* Floating flow kW chips (max 6) */}
      {labelFlows.map(({ flow, route }) => (
        <Html
          key={`lbl-${flow.id}`}
          position={[route.midpoint.x, route.midpoint.y + 1.3, route.midpoint.z]}
          center
          distanceFactor={66}
          zIndexRange={[15, 0]}
        >
          <div
            className="pointer-events-none flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold text-white whitespace-nowrap tabular-nums"
            style={{
              ...LIQUID_GLASS_PILL_STYLE,
              borderLeft: `2px solid ${FLOW_COLORS[flow.type]}`,
            }}
          >
            {flow.label}
          </div>
        </Html>
      ))}
    </group>
  );
};

const DestinationRing: React.FC<{
  x: number;
  z: number;
  color: string;
  reducedMotion: boolean;
}> = ({ x, z, color, reducedMotion }) => {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (!ref.current) return;
    if (reducedMotion) {
      ref.current.scale.set(1, 1, 1);
      return;
    }
    // 1.2 s pulse period
    const phase = (clock.getElapsedTime() / 1.2) % 1;
    const scale = 0.88 + phase * 0.28;
    ref.current.scale.set(scale, scale, 1);
  });

  return (
    <mesh ref={ref} position={[x, 0.12, z]} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[8.5, 9.4, 40]} />
      <meshBasicMaterial color={color} transparent opacity={0.72} side={THREE.DoubleSide} />
    </mesh>
  );
};

/** Main Colony 3D Canvas component */
export const ColonyScene3D: React.FC<ColonyScene3DProps> = ({
  flows,
  telemetryById,
  selectedNodeId,
  focusedNeighbourNodeId,
  onSelectNode,
  onHoverNode,
  showFlows,
  showLabels,
  showAmbientFlows,
  lightMode,
  quality,
  onResolvedQualityChange,
  cameraPreset,
  cameraRequestNonce,
  compassResetNonce = 0,
  cameraNudge = null,
  paused,
  reducedMotion,
  date,
  latDeg,
  lonDeg,
  onWebGLContextLost,
}) => {
  const layout = DEFAULT_COLONY_LAYOUT;
  const network = useMemo(() => buildColonyNetwork(layout), [layout]);
  const [hoveredId, setHoveredId] = useState<NodeId | null>(null);
  const [nightFactor, setNightFactor] = useState<number>(
    lightMode === 'night' ? 1 : lightMode === 'midday' ? 0.35 : 0
  );
  const [cameraDistance, setCameraDistance] = useState<number>(125);
  const [resolvedQuality, setResolvedQuality] = useState<ResolvedQuality>(
    quality === 'low' ? 'low' : 'high'
  );

  useEffect(() => {
    if (quality === 'low' || quality === 'high') {
      setResolvedQuality(quality);
    }
  }, [quality]);

  useEffect(() => {
    onResolvedQualityChange?.(resolvedQuality);
  }, [resolvedQuality, onResolvedQualityChange]);

  const textures = useMemo<ColonyTextureSet>(() => createColonyTextures(), []);
  useEffect(() => {
    return () => disposeColonyTextures(textures);
  }, [textures]);

  // Compute camera goal whenever preset, selection, or Energy Share neighbour focus changes
  const [cameraGoal, setCameraGoal] = useState<CameraGoal>(() => getPresetCameraGoal('overview'));
  const [internalNonce, setInternalNonce] = useState(0);

  useEffect(() => {
    setCameraGoal(getPresetCameraGoal(cameraPreset));
    setInternalNonce((n) => n + 1);
  }, [cameraPreset, cameraRequestNonce]);

  useEffect(() => {
    if (compassResetNonce === 0) return;
    setCameraGoal(getCompassResetGoal());
    setInternalNonce((n) => n + 1);
  }, [compassResetNonce]);

  useEffect(() => {
    const focusId = selectedNodeId || focusedNeighbourNodeId;
    if (!focusId) return;
    const h = layout.houses.find((x) => x.id === focusId);
    if (h) {
      setCameraGoal(getFocusNodeCameraGoal(h.plotCenter));
      setInternalNonce((n) => n + 1);
      return;
    }
    const ev = layout.evStations.find((x) => x.id === focusId);
    if (ev) {
      setCameraGoal(getFocusNodeCameraGoal(ev.plotCenter));
      setInternalNonce((n) => n + 1);
      return;
    }
    if (focusId === 'grid') {
      setCameraGoal(getFocusNodeCameraGoal(layout.substation.plotCenter));
      setInternalNonce((n) => n + 1);
    }
  }, [selectedNodeId, focusedNeighbourNodeId, layout]);

  const handleDoubleClickGround = useCallback((pt: { x: number; z: number }) => {
    setCameraGoal(getFocusNodeCameraGoal(pt));
    setInternalNonce((n) => n + 1);
  }, []);

  const handleHover = (id: NodeId | null) => {
    setHoveredId(id);
    onHoverNode?.(id);
  };

  const initialCam = useMemo(() => getPresetCameraGoal('overview'), []);
  const dpr: [number, number] = resolvedQuality === 'low' ? [1, 1] : [1, 2];
  const collapsedLabels = cameraDistance > 138;

  return (
    <Canvas
      shadows={resolvedQuality !== 'low'}
      dpr={dpr}
      frameloop={paused ? 'never' : 'demand'}
      camera={{
        fov: CAMERA_LIMITS.fov,
        near: 0.5,
        far: 700,
        position: [initialCam.position.x, initialCam.position.y, initialCam.position.z],
      }}
      gl={{
        antialias: true,
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.05,
        outputColorSpace: THREE.SRGBColorSpace,
        powerPreference: 'default',
      }}
      onCreated={({ gl }) => {
        gl.shadowMap.type = THREE.PCFSoftShadowMap;
        const canvas = gl.domElement;
        const onLost = (e: Event) => {
          e.preventDefault();
          onWebGLContextLost?.();
        };
        canvas.addEventListener('webglcontextlost', onLost, false);
      }}
      onPointerMissed={() => onSelectNode(null)}
    >
      {/* Animated Sky Dome, Horizon Fog, Camera-Following Soft Shadows, ContactShadows & PBR Reflections */}
      <LightingAndSky
        lightMode={lightMode}
        date={date}
        latDeg={latDeg}
        lonDeg={lonDeg}
        resolvedQuality={resolvedQuality}
        reducedMotion={reducedMotion}
        onNightFactorChange={setNightFactor}
      />

      {/* Horizon-melted terrain, grass slab, asphalt road with kerbs, lane markings & zebra crossings */}
      <TerrainAndRoads
        layout={layout}
        textures={textures}
        nightFactor={nightFactor}
        onDoubleClickGround={handleDoubleClickGround}
      />

      {/* 8 Houses */}
      {layout.houses.map((house) => (
        <ColonyHouseMesh
          key={house.id}
          spec={house}
          telemetry={telemetryById[house.id]}
          textures={textures}
          nightFactor={nightFactor}
          isSelected={selectedNodeId === house.id}
          isHovered={hoveredId === house.id}
          isFocusedNeighbour={focusedNeighbourNodeId === house.id}
          showLabels={showLabels}
          collapsedLabels={collapsedLabels}
          reducedMotion={reducedMotion}
          onHover={handleHover}
          onSelect={(id) => onSelectNode(id)}
        />
      ))}

      {/* 2 Community EV Stations */}
      {layout.evStations.map((ev) => (
        <EvStationMesh
          key={ev.id}
          spec={ev}
          telemetry={telemetryById[ev.id]}
          solarTex={textures.solarCell}
          isSelected={selectedNodeId === ev.id}
          isHovered={hoveredId === ev.id}
          showLabels={showLabels}
          reducedMotion={reducedMotion}
          onHover={handleHover}
          onSelect={(id) => onSelectNode(id)}
        />
      ))}

      {/* Transformer / Substation compound */}
      <SubstationMesh
        layout={layout}
        warningTex={textures.warningSign}
        isSelected={selectedNodeId === 'grid'}
        isHovered={hoveredId === 'grid'}
        showLabels={showLabels}
        onHover={handleHover}
        onSelect={(id) => onSelectNode(id)}
      />

      {/* Community Park beside House 8 (south-east plot) */}
      <CommunityParkMesh nightFactor={nightFactor} showLabels={showLabels} />

      {/* Poles, street lights, catenary wires, service drops, west pylons */}
      <ElectricalNetworkMeshes
        layout={layout}
        network={network}
        nightFactor={nightFactor}
        showLabels={showLabels}
        fadeMyHouseObstructions={cameraPreset === 'my-house' || selectedNodeId === 'house-3'}
      />

      {/* Instanced swaying trees & hedges */}
      <VegetationLayer
        layout={layout}
        resolvedQuality={resolvedQuality}
        reducedMotion={reducedMotion}
      />

      {/* Live Energy Flows (glow cables + instanced packets + glow trails + destination rings) */}
      <EnergyFlowsLayer
        flows={flows}
        network={network}
        layout={layout}
        showFlows={showFlows}
        showLabels={showLabels}
        showAmbientFlows={showAmbientFlows}
        resolvedQuality={resolvedQuality}
        reducedMotion={reducedMotion}
      />

      {/* Apple Maps-style Camera Rig: curved arc fly-to, collision guard, gestures & auto quality */}
      <CameraRig
        layout={layout}
        goal={cameraGoal}
        goalNonce={internalNonce}
        nudge={cameraNudge}
        reducedMotion={reducedMotion}
        quality={quality}
        resolvedQuality={resolvedQuality}
        onStepQuality={setResolvedQuality}
        onCameraDistanceChange={setCameraDistance}
      />
    </Canvas>
  );
};

export default ColonyScene3D;
