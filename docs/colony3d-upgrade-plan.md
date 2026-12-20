# HomeView 3D Colony — Apple Maps-Style Upgrade Plan

**Workspace:** `/Users/nayana/HomeView/homeview`
**Branch:** `feat/colony3d-apple-maps-upgrade`
**Scope:** `web/src/features/community/` and `web/src/features/energy-share/` only. Existing uncommitted changes preserved untouched.

## Architecture & Module Split

Split the monolithic `ColonyScene3D.tsx` (2,070 lines) into focused modules while keeping `ColonyScene3D` named/default exports and `ColonyScene3DProps` unchanged:

1. **`colonyLogic.ts`** (pure `.ts`, zero React/Three DOM dependencies, unit-tested in `colony3d.test.ts`):
   - Curved shallow-arc camera fly-to (`sampleArcCameraPose`, shortest-angle heading interpolation, reduced-motion linear fast glide).
   - Camera-vs-building collision guard (`resolveCameraBuildingCollision`) against every house, EV station, and substation AABB.
   - Compass north-up reset (`getCompassResetGoal`).
   - Smooth 1.2 s light-mode & sky palette interpolation (`lerpSkyPalette`, `computeTargetLighting`).
   - Screen-space label collision avoidance, occlusion culling, priority ordering (`selected > active flows > rest`), and zoom-out dot collapse (`resolveVisibleLabels`).
2. **`LightingAndSky.tsx`**:
   - Real-time sun direction from `sunAngles.ts` in Auto mode + smooth 1.2 s animated transitions across Day / Mid Day / Night.
   - Sky dome gradient shader (day sky → warm golden horizon → deep blue night sky) blended seamlessly into distance fog so the horizon melts into the sky.
   - Camera-following directional shadow frustum (`PCFSoftShadowMap`, 2048 high / 1024 low) with tight texel density and zero shadow acne.
   - `ContactShadows` under houses, trees, and cars (high tier) + procedural `RoomEnvironment` PBR reflections.
3. **`TerrainAndRoads.tsx`**:
   - Horizon-blended outer terrain plane + soft-edge radial alpha fade around the 176 × 96 m grass slab (no harsh cut-off).
   - Asphalt road with procedural noise texture, kerbs, pavements, dashed lane markings, zebra pedestrian crossings, footpaths, boundary walls, and south gate.
   - Double-click / double-tap ground zoom handler.
4. **`VegetationLayer.tsx`**:
   - Instanced broadleaf, palm, and ornamental trees with per-instance scale & foliage tint variation, plus gentle wind sway in `useFrame` (disabled under `prefers-reduced-motion`, zero allocations per frame).
   - Instanced hedges along plot boundaries.
5. **`CameraRig.tsx`**:
   - `OrbitControls` with smooth inertia, left-drag pan, right-drag / two-finger tilt & rotate, wheel/pinch zoom.
   - Curved shallow-arc fly-to (900 ms ease in-out, cancels immediately on user pointer/wheel input).
   - Continuous camera-house collision guard.
   - Render-on-demand invalidation (`invalidate()`) on camera motion, active flows, wind sway, and lighting transitions.
6. **`EnergyFlowsLayer.tsx`** (extracted & upgraded):
   - Preserves `flows.ts`, `network.ts`, and `FLOW_COLORS` contracts verbatim.
   - Adds soft glowing trail capsules behind moving packets, dims cables & halts packets on zero flow.
   - Glowing selection ring on selected house plot.
7. **`LabelsOverlay.tsx`**:
   - 3D-to-2D projected HTML labels with ray/AABB occlusion hiding, priority-based collision avoidance, and zoom-out dot collapse.
8. **`Colony3DCard.tsx`** upgrades:
   - Keyboard navigation: arrow keys pan, `+`/`-` zoom, `0` compass reset, `Tab` cycles houses with visible focus rings.
   - Double-click / double-tap ground zoom, compass-style Reset button, live floating telemetry card on selected house.

## Execution Phases

- **Phase 1:** Pure logic (`colonyLogic.ts`) + unit tests (`colony3d.test.ts`).
- **Phase 2:** Lighting, sky gradient dome, animated 1.2 s light transitions, camera-following soft shadows, ContactShadows, matte/reflective PBR materials, randomized 25% lit night windows.
- **Phase 3:** Ground horizon melt, kerbs, pavements, lane markings, zebra crossings, instanced swaying trees, warm night street lamps & light pools.
- **Phase 4:** Curved arc camera fly-to, collision guard, gestures (pan/rotate/tilt/pinch/double-click), compass Reset, keyboard controls, reduced motion.
- **Phase 5:** Occlusion-aware & collision-avoided 3D labels + glowing plot ring + flow glow trails.
- **Phase 6:** `frameloop="demand"` with `invalidate()`, zero `useFrame` allocations, quality auto step-down (24 ms threshold, DPR 2 high / 1 low), strict geometry/material/texture disposal.
- **Phase 7:** Full verification (`node --test`, `npm run typecheck`, `npm run lint`, `npm run build`).
