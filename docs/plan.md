# Plan after Phase 1 spike

Decision: **GO** (data + pipeline). Numbers: `spike/REPORT.md`, `spike/results/*.json`; independently re-checked
(counts, chunk bytes, terrain stats reproduced; load time was 6.8 s vs 4.2 s reported, fps stable).

## Stack decision
Phase 2 uses **custom Three.js (TypeScript + Vite)** for terrain, buildings, water, sky, time of day and the
flood layer. Reason: the look and the flood shader need custom GLSL, not because MapLibre was slow.
MapLibre stays as a fallback and for a 2D minimap if useful. Unverified: integrated GPU / phone performance
(this is the first Phase 2 test).

## Phase 2 work order
1. Fix red-team findings first: UI attribution (OSM/Overture/Copernicus), LICENSE + NOTICE for hosted tiles,
   per-source credits, city config instead of hard-coded bbox, remove 127.5 m height cap or document it.
2. Pre-tile / chunk-stream buildings (no main-thread geojson-vt); merged chunk meshes + LOD.
3. Terrain mesh from DEM (ground correction: low-percentile under footprints or FABDEM, measured not assumed).
4. Sea, sky, time-of-day, quality tiers (Lite..Ultra), staged loading screen.
5. Mark estimated heights in the UI with the measured share; calibrate the height heuristic against tagged
   buildings and report the error.
6. Benchmarks: capped-vsync fps on iGPU and a phone, 5 runs, report variance.
7. Flood overlay only after FloodSense is re-measured; label "scenario/demo".

## Open risks
Heights ~99% estimated; DSM rooftop bias unproven; ODbL share-alike for hosted tiles is our reading, not legal advice.
