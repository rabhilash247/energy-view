import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import type { ColonyLayout } from './layout';
import type { ResolvedQuality } from './types';

interface VegetationLayerProps {
  layout: ColonyLayout;
  resolvedQuality: ResolvedQuality;
  reducedMotion: boolean;
}

// Reusable scratch objects (zero allocations inside useFrame)
const _dummy = new THREE.Object3D();
const _tint = new THREE.Color();

// Natural Apple Maps-style botanical greens (muted sage, olive, cypress, sunlit meadow)
const FOLIAGE_TINTS = ['#3e6e41', '#4c7e47', '#335d39', '#5b8b4e', '#2e5738', '#467342'];

export const VegetationLayer: React.FC<VegetationLayerProps> = ({
  layout,
  resolvedQuality,
  reducedMotion,
}) => {
  const { invalidate } = useThree();
  const trunkRef = useRef<THREE.InstancedMesh>(null);
  const canopyBaseRef = useRef<THREE.InstancedMesh>(null);
  const canopyMidRef = useRef<THREE.InstancedMesh>(null);
  const canopyTopRef = useRef<THREE.InstancedMesh>(null);
  const shadowDiscRef = useRef<THREE.InstancedMesh>(null);
  const hedgeRef = useRef<THREE.InstancedMesh>(null);

  const trees = useMemo(
    () =>
      resolvedQuality === 'low'
        ? layout.trees.filter((_, idx) => idx % 2 === 0)
        : layout.trees,
    [layout.trees, resolvedQuality]
  );

  const trunkGeom = useMemo(() => new THREE.CylinderGeometry(0.16, 0.3, 2.5, 7), []);
  const canopyBaseGeom = useMemo(() => new THREE.DodecahedronGeometry(1.65, 1), []);
  const canopyMidGeom = useMemo(() => new THREE.DodecahedronGeometry(1.32, 1), []);
  const canopyTopGeom = useMemo(() => new THREE.DodecahedronGeometry(1.02, 1), []);
  const shadowDiscGeom = useMemo(() => new THREE.CircleGeometry(1.9, 14), []);
  const hedgeGeom = useMemo(() => new THREE.BoxGeometry(1, 1, 1), []);

  useEffect(() => {
    return () => {
      trunkGeom.dispose();
      canopyBaseGeom.dispose();
      canopyMidGeom.dispose();
      canopyTopGeom.dispose();
      shadowDiscGeom.dispose();
      hedgeGeom.dispose();
    };
  }, [trunkGeom, canopyBaseGeom, canopyMidGeom, canopyTopGeom, shadowDiscGeom, hedgeGeom]);

  // Initial static placement + per-instance foliage tint variation + grounded shadow discs
  useLayoutEffect(() => {
    if (
      trunkRef.current &&
      canopyBaseRef.current &&
      canopyMidRef.current &&
      canopyTopRef.current
    ) {
      trees.forEach((tr, i) => {
        const s = tr.scale * 1.08;
        const heightMult = tr.species === 'palm' ? 1.65 : tr.species === 'ornamental' ? 0.92 : 1.1;

        _dummy.position.set(tr.x, 1.2 * s * heightMult, tr.z);
        _dummy.rotation.set(0, tr.rotationY, 0);
        _dummy.scale.set(s, s * heightMult, s);
        _dummy.updateMatrix();
        trunkRef.current!.setMatrixAt(i, _dummy.matrix);

        // Lower wide organic lobe
        _dummy.position.set(tr.x - 0.16 * s, 2.75 * s * heightMult, tr.z + 0.12 * s);
        _dummy.rotation.set(0.12, tr.rotationY, -0.08);
        _dummy.scale.set(
          tr.species === 'palm' ? s * 1.3 : s * 1.12,
          tr.species === 'palm' ? s * 0.45 : s * 0.85,
          tr.species === 'palm' ? s * 1.3 : s * 1.08
        );
        _dummy.updateMatrix();
        canopyBaseRef.current!.setMatrixAt(i, _dummy.matrix);

        // Offset mid cluster
        _dummy.position.set(tr.x + 0.45 * s, 3.35 * s * heightMult, tr.z - 0.34 * s);
        _dummy.rotation.set(-0.1, tr.rotationY + 1.1, 0.08);
        _dummy.scale.set(s * 0.95, s * 0.86, s * 0.92);
        _dummy.updateMatrix();
        canopyMidRef.current!.setMatrixAt(i, _dummy.matrix);

        // Sunlit top crown
        _dummy.position.set(tr.x - 0.1 * s, 3.95 * s * heightMult, tr.z - 0.08 * s);
        _dummy.rotation.set(0.06, tr.rotationY + 2.2, 0);
        _dummy.scale.set(s * 0.88, s * 0.78, s * 0.86);
        _dummy.updateMatrix();
        canopyTopRef.current!.setMatrixAt(i, _dummy.matrix);

        // Ground contact shadow disc
        if (shadowDiscRef.current) {
          _dummy.position.set(tr.x, 0.035, tr.z);
          _dummy.rotation.set(-Math.PI / 2, 0, 0);
          _dummy.scale.set(s * 1.15, s * 1.15, 1);
          _dummy.updateMatrix();
          shadowDiscRef.current.setMatrixAt(i, _dummy.matrix);
        }

        _tint.set(FOLIAGE_TINTS[i % FOLIAGE_TINTS.length]!);
        canopyBaseRef.current!.setColorAt(i, _tint);
        _tint.offsetHSL(0.008, 0.03, 0.045);
        canopyMidRef.current!.setColorAt(i, _tint);
        _tint.offsetHSL(0.01, 0.03, 0.05);
        canopyTopRef.current!.setColorAt(i, _tint);
      });

      trunkRef.current.instanceMatrix.needsUpdate = true;
      canopyBaseRef.current.instanceMatrix.needsUpdate = true;
      canopyMidRef.current.instanceMatrix.needsUpdate = true;
      canopyTopRef.current.instanceMatrix.needsUpdate = true;
      if (canopyBaseRef.current.instanceColor) canopyBaseRef.current.instanceColor.needsUpdate = true;
      if (canopyMidRef.current.instanceColor) canopyMidRef.current.instanceColor.needsUpdate = true;
      if (canopyTopRef.current.instanceColor) canopyTopRef.current.instanceColor.needsUpdate = true;
      if (shadowDiscRef.current) shadowDiscRef.current.instanceMatrix.needsUpdate = true;
    }

    if (hedgeRef.current) {
      layout.hedges.forEach((hg, i) => {
        _dummy.position.set(hg.x, hg.y, hg.z);
        _dummy.rotation.set(0, 0, 0);
        _dummy.scale.set(hg.w, hg.h, hg.d);
        _dummy.updateMatrix();
        hedgeRef.current!.setMatrixAt(i, _dummy.matrix);
      });
      hedgeRef.current.instanceMatrix.needsUpdate = true;
    }
    invalidate();
  }, [trees, layout.hedges, invalidate]);

  // Subtle organic wind sway on tree canopies (disabled under reducedMotion or low quality)
  const lastSwayRef = useRef(0);
  useFrame((state) => {
    if (reducedMotion || resolvedQuality === 'low') return;
    if (!canopyBaseRef.current || !canopyMidRef.current || !canopyTopRef.current) return;

    const t = state.clock.elapsedTime;
    if (t - lastSwayRef.current < 0.05) return;
    lastSwayRef.current = t;

    for (let i = 0; i < trees.length; i++) {
      const tr = trees[i]!;
      const s = tr.scale * 1.08;
      const heightMult = tr.species === 'palm' ? 1.65 : tr.species === 'ornamental' ? 0.92 : 1.1;
      const swayX = Math.sin(t * 1.1 + tr.x * 0.14 + tr.z * 0.08) * 0.045;
      const swayZ = Math.cos(t * 0.9 + tr.z * 0.12) * 0.035;

      _dummy.position.set(
        tr.x - 0.16 * s + swayX * 1.4,
        2.75 * s * heightMult,
        tr.z + 0.12 * s + swayZ * 1.4
      );
      _dummy.rotation.set(0.12 + swayZ, tr.rotationY, -0.08 + swayX);
      _dummy.scale.set(
        tr.species === 'palm' ? s * 1.3 : s * 1.12,
        tr.species === 'palm' ? s * 0.45 : s * 0.85,
        tr.species === 'palm' ? s * 1.3 : s * 1.08
      );
      _dummy.updateMatrix();
      canopyBaseRef.current.setMatrixAt(i, _dummy.matrix);

      _dummy.position.set(
        tr.x + 0.45 * s + swayX * 2.0,
        3.35 * s * heightMult,
        tr.z - 0.34 * s + swayZ * 2.0
      );
      _dummy.rotation.set(-0.1 + swayZ * 1.1, tr.rotationY + 1.1, 0.08 + swayX * 1.1);
      _dummy.scale.set(s * 0.95, s * 0.86, s * 0.92);
      _dummy.updateMatrix();
      canopyMidRef.current.setMatrixAt(i, _dummy.matrix);

      _dummy.position.set(
        tr.x - 0.1 * s + swayX * 2.5,
        3.95 * s * heightMult,
        tr.z - 0.08 * s + swayZ * 2.5
      );
      _dummy.rotation.set(0.06 + swayZ * 1.25, tr.rotationY + 2.2, swayX * 1.25);
      _dummy.scale.set(s * 0.88, s * 0.78, s * 0.86);
      _dummy.updateMatrix();
      canopyTopRef.current.setMatrixAt(i, _dummy.matrix);
    }

    canopyBaseRef.current.instanceMatrix.needsUpdate = true;
    canopyMidRef.current.instanceMatrix.needsUpdate = true;
    canopyTopRef.current.instanceMatrix.needsUpdate = true;
    invalidate();
  });

  return (
    <group>
      {/* Grounded ambient contact shadow under every tree */}
      <instancedMesh
        ref={shadowDiscRef}
        args={[shadowDiscGeom, undefined, trees.length]}
      >
        <meshBasicMaterial color="#0b1318" transparent opacity={0.28} depthWrite={false} />
      </instancedMesh>

      <instancedMesh
        ref={trunkRef}
        args={[trunkGeom, undefined, trees.length]}
        castShadow={resolvedQuality !== 'low'}
        receiveShadow
      >
        <meshStandardMaterial color="#5d4635" roughness={0.94} />
      </instancedMesh>

      <instancedMesh
        ref={canopyBaseRef}
        args={[canopyBaseGeom, undefined, trees.length]}
        castShadow={resolvedQuality !== 'low'}
        receiveShadow
      >
        <meshStandardMaterial color="#ffffff" roughness={0.88} />
      </instancedMesh>

      <instancedMesh
        ref={canopyMidRef}
        args={[canopyMidGeom, undefined, trees.length]}
        castShadow={resolvedQuality !== 'low'}
        receiveShadow
      >
        <meshStandardMaterial color="#ffffff" roughness={0.86} />
      </instancedMesh>

      <instancedMesh
        ref={canopyTopRef}
        args={[canopyTopGeom, undefined, trees.length]}
        castShadow={resolvedQuality !== 'low'}
      >
        <meshStandardMaterial color="#ffffff" roughness={0.84} />
      </instancedMesh>

      <instancedMesh
        ref={hedgeRef}
        args={[hedgeGeom, undefined, layout.hedges.length]}
        castShadow={resolvedQuality !== 'low'}
        receiveShadow
      >
        <meshStandardMaterial color="#356134" roughness={0.92} />
      </instancedMesh>
    </group>
  );
};
