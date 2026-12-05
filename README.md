# CityTwin

An open-data 3D city viewer. First area: **Navi Mumbai, Vashi to Nerul** (about 5 x 7 km).
Python pipeline builds compact tiles from open data; a Three.js app renders terrain, buildings, sea,
sky and time of day. Status: **working prototype, not yet deployed.** An optional **flood scenario demo** (simple physics on the DEM, uncalibrated; see below) is included. It is **not** the FloodSense model.

## What is measured (all numbers from `results/*.json`)
| Item | Value | Source |
|---|---|---|
| Buildings rendered | 22,716 (41 chunks) | `results/pipeline_navi_mumbai.json` |
| Tile size, buildings / terrain (brotli) | 346,796 B / 164,706 B | same |
| Pipeline build time | 157 s live (112 s fetching) per `docs/pipeline.md`; 37 s offline is what `results/pipeline_navi_mumbai.json` now holds. i5-13420H | `docs/pipeline.md`, same |
| JS bundle | ~135 KB gzip | `npm run build` |
| Frame rate | Median frame 8.0 ms (125 Hz cap) in all 4 tiers, but average fps over a 20 s orbit was 69.7-126.4 (tier medians: lite 110.6, balanced 78.8, high 88.1, ultra 76.1); 0-18 frames over 33 ms per run (tier medians 5/15/12/16), worst frame ~510-525 ms. 1280x720, RTX 4050 laptop only | `results/web_2026-11-22_pipeline.json` |

Caveats, stated plainly:
* **Building heights are mostly guesses.** 99.59% are estimated (22,622 of 22,716). The height model has no
  skill over a constant on held-out tagged buildings (MAE 19.2 m vs 18.6 m). The UI marks estimated buildings.
* The refresh rate was held by the median frame only: the stalls (~500 ms frames) cost enough wall time to pull average fps well below the cap, so do not read this as a smooth 125 Hz. The fps figures are display-capped, so they are not GPU headroom. Only one GPU
  was tested; no integrated GPU or phone. About 14 stall frames of ~500 ms per run were reproduced in a bare
  WebGL clear loop on the same machine, so they are not attributed to this app.
* The ground-correction step (median 2.08 m shift under footprints) has no ground-truth check.
* The terrain is a surface model (includes rooftops and trees).

## Data and licences
See `docs/data-licences.md` and `NOTICE`. Buildings: Overture Maps (ODbL; sub-sources incl. Google, Microsoft,
Esri; Google Open Buildings and Esri are CC BY 4.0, Microsoft ML Buildings is ODbL per Overture's attribution page), OSM heights/landmarks (ODbL). Terrain: Copernicus GLO-30. Derived tiles are treated as an ODbL
derivative database (our reading, not legal advice). **Redistribution of the terrain tiles under the full
Copernicus licence is unverified: do not publish tiles before that is resolved.** Code is MIT.

## Run it
```bash
pip install -r pipeline/requirements.txt
python -m pipeline build --config configs/navi_mumbai.yaml   # writes out/navi_mumbai/
python -m pytest tests/pipeline -q
cd web && npm install && npm run dev                          # http://localhost:5174
npm test && npm run build
```
Add a city: copy `configs/navi_mumbai.yaml`, change the bbox and name, add a city file under `web/src/cities/`.

## Architecture
```
Overture + OSM + Copernicus DEM
        -> pipeline/ (fetch, height join, ground correction, chunking)
        -> out/<city>/{manifest.json, buildings CTB2, terrain CTT1}   (docs/chunk-format.md)
        -> web/ (Vite + TypeScript + Three.js; workers build chunk meshes; LOD; quality tiers)
```

## Flood scenario (demo)
Click **Flood demo** (or open `?flood=1`). Rain falls over the real terrain and buildings and a 2D water simulation plays out. The UI is
labelled **SCENARIO DEMO: uncalibrated, not a forecast**. It is **not FloodSense**: the FloodSense GNN was trained on a synthetic network,
is worse than simple baselines and has no Mumbai drainage data, so nothing here uses it.

**Model** (`web/src/sim/`, WebGL2 GPU solver, CPU reference in `cpuSolver.ts` used by the tests):
* Rain (mm/h, slider or a scripted "cloudburst": 8 mm/h plus a 150 mm/h Gaussian burst, about 122 mm in 3 h; made up, not a real event),
  uniform over the map.
* One uniform **drain/infiltration capacity** (assumption, default 25 mm/h) removes ponded water everywhere; no real drain network.
* 2D shallow water, local-inertial form (de Almeida et al. 2012) with Manning n = 0.04 (assumption), cell-outflow limiter so depth stays
  >= 0, CFL-controlled time step. Grid = the DEM nodes (15.6 m; 31 m on the Lite tier).
* Sea: cells at or below 0 m connected to the map edge are a fixed-level boundary (tide slider -2 to +2.5 m about mean sea level).
  Other map edges are free-outflow weirs. Inland depressions below 0 m are land and fill from rain.
* Terrain is a surface model. The pipeline lowers it under footprints; footprints are rasterised per cell and act as **partial**
  obstacles (porosity: less storage and conveyance, min free area 30%), not solid walls. Trees, bridges, embankments stay as the DEM has them.
* Water is drawn depth-tinted with ripples, rain rings and foam over the existing sky/time of day; rain streaks, overcast/fog while it
  rains, optional procedural rain sound. Building window lights are not affected.
* Readouts come from the sim: flooded area (cells deeper than 0.10 m), area deeper than 1 m, max depth, peak so far, and a mass check.

**Limits, plainly:** not calibrated against any observation; uniform rain; no drains, pumps, culverts, nullahs, creek bunds or sea defences
(so high-tide flooding is likely exaggerated); 15 m DEM noise creates ponds that real streets would not have; max depth is often a
single-cell DEM pit or a dense-building cell (porosity multiplies depth), so read it with the deep-area number; no water enters from outside
the map; the cloudburst shape is invented. Treat results as a visual scenario, not information about any real flood.

**Validation** (`web/tests/sim*.test.ts`, run `npm test`): basin fills to the analytic level with no NaN or negative depth; mass balance
(rain = stored + drained + net sea/edge outflow); dam-break stability at the CFL step (and instability at 4x CFL); porosity slows conveyance;
sea mask and footprint raster. In the browser `window.__flood.selfTest()` checks GPU vs CPU parity on the real DEM and GPU mass balance
over a full cloudburst. Measured numbers, including frame time per quality tier with the flood on and off, are in `results/sim_<date>.json`.

## Docs
`docs/prior-art.md`, `docs/design.md`, `docs/data-licences.md`, `docs/pipeline.md`, `docs/chunk-format.md`, `docs/plan.md`, `docs/RELEASE_CHECKLIST.md`, `spike/REPORT.md`.

## Not done yet
Calibrated flood modelling (the demo below is uncalibrated), shadows, deployment (see checklist below), iGPU/phone benchmarks, real height data, LOD pop between levels is now hidden by a dither dissolve (visually checked only in a still frame, no stall-frame measurement). (CI workflow exists in `.github/workflows/ci.yml` but has not run on GitHub.)
