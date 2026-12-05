# Phase 1 spike: Navi Mumbai (Vashi to Nerul) 3D twin

Run 2026-11-23 on Windows 11, Intel i5-13420H, 15.6 GB RAM, NVIDIA RTX 4050 Laptop (ANGLE/D3D11), Python 3.12, Node 26.
Every number below is copied from `spike/results/*.json` (`buildings.json`, `terrain.json`, `chunks.json`, `render.json`). Raw data is in `spike/data/raw/` (gitignored). Open data only.

Bbox used: lon 72.985-73.035, lat 19.020-19.085 (about 5.2 x 7.2 km). Config: `spike/scripts/config.json` (name + bbox + chunk size).

## 1. Buildings (Overture 2026-11-18.0 vs OSM via one Overpass query)

| | Overture | OSM (ways only) |
|---|---|---|
| Count | 22,782 | 12,745 |
| Footprint area median / mean (m2) | 90 / 228 | 165 / 343 |
| Total footprint (m2) | 5.19 M | 4.37 M |
| Explicit `height` | 6 (0.03%) | 6 (0.05%) |
| Levels only | 88 (0.39%) | 85 (0.67%) |

- Overture is a conflation: 12,799 from OSM, 7,489 Google Open Buildings, 2,494 Microsoft ML. It has about 1.8x the OSM building count, mostly small structures (informal housing). 99.1% of OSM centroids lie inside an Overture footprint.
- OSM figure excludes multipolygon relations (the query was `way[building]` only), so the OSM count is a slight undercount.
- Height data is almost absent in both. Merging OSM tags onto Overture gives 6 explicit + 89 levels-derived = 0.42% with any tag; **99.58% of heights must be estimated**.
- Tagged sample (n=91-94) is skewed to towers (median 21 m, max 84 m), area vs height Spearman 0.33. It is too small and biased to calibrate an area heuristic.
- Policy used in the spike: explicit height, else levels x 3.0 m, else footprint-area buckets (<60 m2: 4.5 m; <400: 9 m; <1000: 15 m; else 21 m). **The area buckets are an assumption, not calibrated**. Rendered heights are therefore not real for 99.6% of buildings.

## 2. Terrain (Copernicus DEM GLO-30, AWS, no auth)

- Two 1-degree COGs (E072, E073 at N19), 59.2 MB downloaded. Native 1 arcsec (about 29 x 31 m per pixel); bbox grid is 180 x 235 px.
- Elevation in bbox (m): min -10.96, p50 7.06, p95 40.3, max 123.3 (Parsik hills). p1-p5 = 0.0.
- Sea mask (DSM <= 0.5 m): 18.2% of bbox.
- It is a DSM, not a DTM. Median DSM at building centroids 12.2 m vs 6.5 m at random non-building points, but that comparison is confounded by location (sea/mudflat points drag the second number down), so it does **not** prove roofs are in the DSM. At 30 m, double counting building height is plausible; to be checked in phase 2 (consider FABDEM or a smoothing step).
- Local product: Terrarium PNG tiles z9-z14, 26 tiles, 1.39 MB total (z13/z14 are oversampled from 30 m data).

## 3. Preprocessing (`scripts/preprocess.py`, city-agnostic via config)

Format `CTB1`, one file per 1 km chunk (45 chunks): per building a u16 vertex count and u8 height in 0.5 m units; vertices are int16 decimetres relative to the chunk origin, delta-encoded per ring; exterior rings only (holes dropped); 0.3 m simplification. Chosen over MVT/PMTiles because it is trivial to decode into typed arrays for a later Three.js path and needs no extra dependency.

| Artifact | Bytes |
|---|---|
| Source Overture parquet | 3,428,069 |
| GeoJSON (WGS84) of same | 6,199,774 |
| Chunks raw | 532,642 (23.4 B/building) |
| Chunks gzip -9 | 359,733 |
| Chunks brotli q11 | 307,364 (13.5 B/building) |

22,784 buildings (multipolygons exploded), 115,930 vertices, build time 18 s.

## 4. Render (MapLibre GL 5 + fill-extrusion + raster-dem terrain)

Vite + TypeScript. Chunks are decoded in the browser into a GeoJSON source (MapLibre tiles it with geojson-vt); terrain from local Terrarium tiles; hillshade. deck.gl was not tried: the MapLibre path worked first time.

Method: puppeteer-core driving headless Chrome 157 with the real RTX 4050, production build, 1920x1080 dpr 1, rAF frame deltas during a scripted 20 s 360-degree orbit (pitch 60). Rows with more than 22,784 buildings re-add the same footprints shifted in 350 m steps so they stay in view (synthetic overdraw, not real density).

| Buildings | Load to idle | avg fps | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|
| 22,784 (real) | 4.2 s | 122.7 | 7.5 | 11.4 | 14.9 |
| 45,568 | 5.8 s | 121.0 | 7.9 | 12.0 | 16.2 |
| 91,136 | 14.1 s | 113.8 | 8.4 | 12.6 | 23.8 |
| 182,272 | 12.3 s | 113.8 | 8.3 | 13.1 | 17.1 |
| 364,544 | 24.2 s | 103.7 | 7.5 | 12.9 | 59.6 |

Bundle: JS 1.06 MB (285 KB gzip, mostly MapLibre), building data 0.54 MB raw, terrain 1.39 MB.

Caveats (important):
- **The built-in Browser pane measurement was discarded**: the pane was hidden, rAF was throttled to about 1 fps (1006 ms frames). Not a real number.
- Headless Chrome has no vsync, so these are uncapped throughputs, and rAF interval may under-report GPU time. Treat as "no evidence of a problem on an RTX 4050", not a guarantee. **Nothing was measured on integrated GPUs or phones.**
- Load time is dominated by main-thread geojson-vt tiling (4.2 s for 22k, 24 s for 365k), and p99 spikes (60 ms, max 584 ms) at 365k are likely tile (re)generation.
- Visual check (screenshot in the pane, 1024x768): extruded buildings sit on terrain, Parsik hills visible, no sea shading yet.

## 5. Verdict

**GO** for phase 2 on data and pipeline: open data covers the area, the chunk format is compact (about 0.3 MB brotli for 22k buildings), and the quick MapLibre version renders it.

**Custom Three.js: not justified by performance evidence.** The measured limit was not reached: 364k extruded buildings still ran at about 104 fps average on the RTX 4050 (60 fps limit not found; true scale limit is at least that on this GPU, unknown on weaker hardware). The measured bottlenecks are (a) load/tiling time on the main thread, fixable by pre-tiling to vector tiles/PMTiles or a worker, and (b) data quality: 99.6% of heights are guesses. Go custom Three.js (merged chunk meshes first, instancing for repeated generic blocks, LOD by chunk distance) only if phase 2 needs things MapLibre cannot do (custom shading, flood/water sim, landmark models, per-building picking at scale), or if tests on integrated GPU/mobile fail. Recommended next steps: test an Intel UHD run; replace the area heuristic with a calibrated or ML-height source (needs licence check); check DSM vs roof double counting; add sea/water polygons.

## Reproduce

```
python -m overturemaps download --bbox=72.985,19.020,73.035,19.085 -f geoparquet -t building -o spike/data/raw/overture/buildings.parquet
# removed 2026-12-05 (replaced by pipeline/; see `python -m pipeline build`):
# python -I spike/scripts/fetch_osm.py spike/scripts/config.json spike/data/raw/osm/buildings.json
python -I spike/scripts/buildings_stats.py spike/scripts/config.json
# python -I spike/scripts/terrain.py spike/scripts/config.json spike/web/public
# python -I spike/scripts/preprocess.py spike/scripts/config.json spike/web/public/data
cd spike/web && npm i && npx vite build && npx vite preview --port 4173
node spike/scripts/bench.mjs "http://localhost:4173/?dup=1" 1920 1080 dup1
```
(DEM tiles: curl `https://copernicus-dem-30m.s3.amazonaws.com/<tile>/<tile>.tif` for N19 E072 and E073 into `spike/data/raw/dem/`.)
