import React, { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { COLONY_BOUNDS, type ColonyLayout } from './layout';
import type { ColonyTextureSet } from './textures';

interface TerrainAndRoadsProps {
  layout: ColonyLayout;
  textures: ColonyTextureSet;
  nightFactor: number;
  onDoubleClickGround: (point: { x: number; z: number }) => void;
}

/**
 * Deterministic low-contrast surrounding neighborhood context buildings
 * (Apple Maps-style matte urban massing outside the colony that fades into horizon fog).
 */
interface ContextBuilding {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  shade: number;
}

function generateContextBuildings(): ContextBuilding[] {
  const out: ContextBuilding[] = [];
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Ring of soft neighborhood blocks around the 176 × 96 colony
  for (let gx = -240; gx <= 240; gx += 26) {
    for (let gz = -180; gz <= 180; gz += 24) {
      // Skip the colony footprint itself (with comfortable buffer) and main road corridors
      if (Math.abs(gx) < 102 && Math.abs(gz) < 62) continue;
      if (Math.abs(gz) < 12) continue; // keep extended east-west avenue clear
      if (Math.abs(Math.abs(gx) - 118) < 10) continue; // keep cross-streets clear
      if (rand() < 0.24) continue; // natural open plots / parks

      const dist = Math.hypot(gx, gz);
      if (dist > 265) continue;

      const w = 10 + rand() * 11;
      const d = 9 + rand() * 10;
      const h = 4.5 + rand() * (dist > 165 ? 11 : 7.5);
      const jitterX = (rand() - 0.5) * 6;
      const jitterZ = (rand() - 0.5) * 6;
      out.push({
        x: gx + jitterX,
        z: gz + jitterZ,
        w,
        h,
        d,
        shade: 0.88 + rand() * 0.2,
      });
    }
  }
  return out;
}

export const TerrainAndRoads: React.FC<TerrainAndRoadsProps> = ({
  layout,
  textures,
  nightFactor,
  onDoubleClickGround,
}) => {
  const contextBuildings = useMemo(() => generateContextBuildings(), []);
  const contextBoxGeom = useMemo(() => new THREE.BoxGeometry(1, 1, 1), []);
  useEffect(() => () => contextBoxGeom.dispose(), [contextBoxGeom]);

  const contextMeshRef = React.useRef<THREE.InstancedMesh>(null);
  React.useLayoutEffect(() => {
    const mesh = contextMeshRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const baseHex = nightFactor > 0.55 ? '#1c263b' : nightFactor > 0.2 ? '#9ca6b2' : '#cfd6de';
    const baseColor = new THREE.Color(baseHex);

    contextBuildings.forEach((b, i) => {
      dummy.position.set(b.x, b.h / 2 - 0.04, b.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      color.copy(baseColor).multiplyScalar(b.shade);
      mesh.setColorAt(i, color);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [contextBuildings, nightFactor]);

  // Dashed lane markings along the extended central road
  const laneDashes = useMemo(() => {
    const xs: number[] = [];
    for (let x = -220; x <= 220; x += 8) {
      if (Math.abs(x + 40) < 4 || Math.abs(x) < 4 || Math.abs(x - 40) < 4) continue;
      if (Math.abs(Math.abs(x) - 118) < 8) continue;
      xs.push(x);
    }
    return xs;
  }, []);

  const crossingXs = useMemo(() => [-40, 0, 40], []);
  const zebraStripes = useMemo(() => [-3.6, -2.16, -0.72, 0.72, 2.16, 3.6], []);

  // Cohesive world terrain palette that melts seamlessly into the colony & horizon fog
  const worldGroundColor =
    nightFactor > 0.55 ? '#121b26' : nightFactor > 0.2 ? '#596b59' : '#6c8764';
  const colonyGrassTint =
    nightFactor > 0.55 ? '#5b7265' : nightFactor > 0.2 ? '#c4cbb8' : '#e4ecd8';
  const outerRoadColor = nightFactor > 0.55 ? '#18202c' : '#3a414c';
  const pavementColor = nightFactor > 0.55 ? '#4c5461' : '#cbc6ba';
  const kerbColor = nightFactor > 0.55 ? '#626b79' : '#ded9ce';
  const wallColor = nightFactor > 0.55 ? '#3b4454' : '#b8b2a5';

  return (
    <group>
      {/* Seamless infinite-feel world terrain plane flush with colony ground */}
      <mesh
        position={[0, -0.05, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClickGround({ x: e.point.x, z: e.point.z });
        }}
      >
        <planeGeometry args={[1200, 1200]} />
        <meshStandardMaterial color={worldGroundColor} roughness={0.97} />
      </mesh>

      {/* Main colony lush grass lawn (flush with terrain, no floating slab edge) */}
      <mesh
        position={[0, -0.01, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClickGround({ x: e.point.x, z: e.point.z });
        }}
      >
        <planeGeometry args={[COLONY_BOUNDS.slabWidth + 4, COLONY_BOUNDS.slabDepth + 4]} />
        <meshStandardMaterial
          map={textures.grass}
          color={colonyGrassTint}
          roughness={0.95}
        />
      </mesh>

      {/* Soft surrounding neighborhood massing blocks (Apple Maps 3D urban context) */}
      <instancedMesh
        ref={contextMeshRef}
        args={[contextBoxGeom, undefined, contextBuildings.length]}
        receiveShadow
      >
        <meshStandardMaterial color="#ffffff" roughness={0.92} metalness={0.02} />
      </instancedMesh>

      {/* Extended east-west avenue continuing seamlessly beyond the colony into fog */}
      <mesh
        position={[0, 0.015, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
      >
        <planeGeometry args={[760, COLONY_BOUNDS.roadWidth]} />
        <meshStandardMaterial color={outerRoadColor} roughness={0.9} />
      </mesh>

      {/* Subtle north-south cross avenues outside the east & west colony gates */}
      {([-118, 118] as const).map((rx) => (
        <mesh
          key={`cross-road-${rx}`}
          position={[rx, 0.012, 0]}
          rotation={[-Math.PI / 2, 0, 0]}
          receiveShadow
        >
          <planeGeometry args={[9, 520]} />
          <meshStandardMaterial color={outerRoadColor} roughness={0.92} />
        </mesh>
      ))}

      {/* Central textured asphalt road inside the colony (176 × 10 m) */}
      <mesh
        position={[0, 0.03, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        receiveShadow
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClickGround({ x: e.point.x, z: e.point.z });
        }}
      >
        <planeGeometry args={[COLONY_BOUNDS.slabWidth, COLONY_BOUNDS.roadWidth]} />
        <meshStandardMaterial
          map={textures.asphalt}
          color={nightFactor > 0.55 ? '#6d7787' : '#d8dce2'}
          roughness={0.86}
        />
      </mesh>

      {/* Crisp dashed center lane markings */}
      {laneDashes.map((x) => (
        <mesh key={`dash-${x}`} position={[x, 0.042, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[3.4, 0.22]} />
          <meshStandardMaterial
            color={nightFactor > 0.55 ? '#94a3b8' : '#e5e7eb'}
            roughness={0.7}
          />
        </mesh>
      ))}

      {/* Road edge shoulder lines */}
      {([-4.6, 4.6] as const).map((z) => (
        <mesh key={`edge-${z}`} position={[0, 0.04, z]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[COLONY_BOUNDS.slabWidth - 2, 0.14]} />
          <meshStandardMaterial
            color="#cbd5e1"
            roughness={0.75}
            transparent
            opacity={nightFactor > 0.55 ? 0.32 : 0.55}
          />
        </mesh>
      ))}

      {/* Zebra pedestrian crossings at x = -40, 0, 40 */}
      {crossingXs.map((cx) =>
        zebraStripes.map((sz, idx) => (
          <mesh
            key={`zebra-${cx}-${idx}`}
            position={[cx, 0.044, sz]}
            rotation={[-Math.PI / 2, 0, 0]}
          >
            <planeGeometry args={[3.0, 0.68]} />
            <meshStandardMaterial
              color={nightFactor > 0.55 ? '#9aa5b4' : '#f1f5f9'}
              roughness={0.68}
            />
          </mesh>
        ))
      )}

      {/* Raised stone kerbs + 2 m pedestrian pavements on north & south sides */}
      {([-6, 6] as const).map((fz) => (
        <group key={`pavement-${fz}`}>
          <mesh position={[0, 0.09, fz]} receiveShadow>
            <boxGeometry args={[COLONY_BOUNDS.slabWidth, 0.18, COLONY_BOUNDS.footpathWidth]} />
            <meshStandardMaterial color={pavementColor} roughness={0.88} />
          </mesh>
          {/* Distinct kerb stone lip along the road edge */}
          <mesh position={[0, 0.12, fz > 0 ? 5.02 : -5.02]} receiveShadow castShadow>
            <boxGeometry args={[COLONY_BOUNDS.slabWidth, 0.22, 0.24]} />
            <meshStandardMaterial color={kerbColor} roughness={0.84} />
          </mesh>
        </group>
      ))}

      {/* Sleek low architectural boundary walls with south gate opening */}
      {([
        [0, 0.65, -47.7, 174, 1.3, 0.38],
        [-17, 0.65, 47.7, 140, 1.3, 0.38],
        [80, 0.65, 47.7, 14, 1.3, 0.38],
        [-87.7, 0.65, 0, 0.38, 1.3, 94],
        [87.7, 0.65, 0, 0.38, 1.3, 94],
      ] as const).map(([x, y, z, w, h, d], idx) => (
        <mesh key={idx} position={[x, y, z]} castShadow receiveShadow>
          <boxGeometry args={[w, h, d]} />
          <meshStandardMaterial color={wallColor} roughness={0.88} />
        </mesh>
      ))}

      {/* South gate guard room + boom barrier */}
      <group position={[layout.gateCenter.x, 0, layout.gateCenter.z]}>
        <mesh position={[-5.6, 1.5, -2.0]} castShadow receiveShadow>
          <boxGeometry args={[3.4, 3.0, 3.2]} />
          <meshStandardMaterial color={pavementColor} roughness={0.82} />
        </mesh>
        <mesh position={[-5.6, 3.1, -2.0]} castShadow>
          <boxGeometry args={[3.9, 0.25, 3.7]} />
          <meshStandardMaterial color="#475569" roughness={0.72} />
        </mesh>
        <mesh position={[0, 1.0, 0]}>
          <boxGeometry args={[6.8, 0.14, 0.14]} />
          <meshStandardMaterial color="#f59e0b" roughness={0.4} />
        </mesh>
      </group>
    </group>
  );
};
