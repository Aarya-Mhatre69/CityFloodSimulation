# CityTwin design

Short rationale for the structure. Numbers live in `results/*.json`, not here.

## Goals
* Original viewer built only from open data, with sources credited in the UI at all times.
* Honest about uncertainty: estimated building heights are marked, the flood layer is labelled a scenario.
* City-agnostic: a new city is a config file plus a bbox; no code changes in the pipeline.

## Architecture
```
Overture + OSM + Copernicus GLO-30
   -> pipeline/ (fetch -> height join -> ground correction -> chunking)
   -> out/<city>/ manifest.json + buildings (CTB2) + terrain (CTT1), brotli
   -> web/ (Vite + TS + Three.js)
        main thread: camera, sky/time of day, water, UI, quality governor
        worker pool: decode chunk -> build merged mesh (3 distance LODs) -> transfer
        sim/ (optional): WebGL2 shallow-water solver on the DEM, rain + tide, HUD
```

## Decisions
| Decision | Why | Cost |
|---|---|---|
| Pre-built binary chunks, not runtime geojson | no heavy parsing on the main thread; small downloads | a build step; format must be versioned (`docs/chunk-format.md`) |
| One merged mesh per chunk, `setDrawRange` LODs | few draw calls, cheap LOD switch | LOD changes are hidden by a per-building dither dissolve (rank by footprint area, distance-based); draw ranges prune only after the fade ends | extra fragment work; only checked in a still frame |
| Workers for meshing | keeps frames smooth while streaming | transfer and pool management code |
| Quality tiers + Auto governor | one build must run on very different GPUs | governor can step down in a throttled/hidden tab |
| Height prior 3.5/6/9 m by footprint class | the fitted model had no skill over a constant | most heights are guesses; the UI says so |
| Flood solver on the GPU, CPU reference for tests | interactive rates; tests can check physics | uncalibrated, uniform rain, no drains |
| CSP, https-only external links, WebGL fallback | basic hardening for a static site | stricter hosting config |

## Non-goals
Operational flood forecasting, calibrated hydraulics, real drainage networks, native mobile, accounts or backends.

## Known weak spots
Heights, ground correction (no ground truth), one GPU benchmarked, Copernicus tile redistribution unresolved.
See `docs/AUDIT_2026-11.md` and `docs/RELEASE_CHECKLIST.md`.
