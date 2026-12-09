# Pipeline (`pipeline/`)

City-agnostic build of building and terrain tiles from open data. Binary formats: **`docs/chunk-format.md`** (the contract for `web/`).
Data licences: `docs/data-licences.md`, `NOTICE`. Code: MIT (`LICENSE`).

```
pip install -r pipeline/requirements.txt
python -m pipeline build --config configs/navi_mumbai.yaml            # fetch (cached in cache/<city>/) + build into out/<city>/
python -m pipeline build --config configs/navi_mumbai.yaml --offline  # cached inputs only, never touches the network
python -m pytest tests/pipeline                                       # no network
```
`out/` and `cache/` are generated and self-ignored (the pipeline writes a `.gitignore` containing `*` in each). Measured outputs go to `results/pipeline_<city>.json`.

## Config (`configs/<city>.yaml`)
Required: `name`, `bbox` [W,S,E,N], `overture.release` (pinned; the build refuses without it), `attribution.{buildings,terrain,ui}`.
Optional with defaults (see `pipeline/config.py`): `chunk_m` 1000, `bbox_rule`, `simplify_m` 0.3, `osm.{endpoint,date,user_agent}`, `dem.*`, `ground.*`, `heights.*`, `terrain.grid_n` 65.
Adding a city = copy the YAML and change name, bbox, release pin and attribution. No code has a hard-coded bbox or CRS (a local equirectangular frame is derived from the bbox).

## Steps
1. **Overture buildings** (`fetch.py`): `overturemaps` library, pinned release, STAC-filtered S3 read. **Intersect vs contain:** Overture's bbox filter returns every feature whose
   bounding box *overlaps* the query bbox (intersect), so edge buildings come back whole. The build then applies `bbox_rule: centroid` (default): keep a feature iff its
   centroid lies in the bbox. This means no half buildings, and two adjacent cities never double count a building. `bbox_rule: intersect` keeps everything the fetch returned
   (chunk index is then clamped into the grid). Measured: 22,782 fetched, 22,714 kept.
2. **OSM height/levels** (`fetch.py`): one Overpass query for only `building` ways/relations that carry `height` or `building:levels` (about 90 elements, 84 KB), with an `[date:...]` pin,
   User-Agent `citytwin (student project; https://github.com/<placeholder>)` (no personal info), one request, wait 30 s and retry on 429/406/502/503/504, cached. A point inside
   each element (representative point) is joined to the smallest containing Overture footprint. Caveat: Overpass reports `timestamp_osm_base` of the live database; whether the
   attic `date` pin took effect is not independently verified (both are recorded in the manifest). For bigger areas use a Geofabrik extract (not implemented).
3. **DEM** (`fetch.py`, `terrain.py`): Copernicus GLO-30 COGs from the AWS bucket for the 1-degree cells covering bbox + 0.02 degrees; sha256 recorded.
4. **Ground correction** (`terrain.py`): GLO-30 is a DSM. Building footprints are rasterised onto the DEM grid (4x supersampled) to get per-pixel coverage; pixels with coverage >= 0.2 are replaced by the
   10th percentile of the DSM in a 7x7 window (never raised). Terrain tiles are sampled from this surface, and each building's `groundDm` is the median of the same surface under its footprint (vertices + one interior point),
   so buildings sit on the terrain they are drawn on. `ground.mode: none` disables it. **The effect is measured, not assumed** (below); accuracy against a real DTM is not measured (none is in the pipeline).
5. **Heights** (`heights.py`): priority Overture `height` > OSM `height` > OSM `building:levels` x m/level > Overture `num_floors` x m/level > estimated. m/level is the median of height/levels over buildings having both
   if there are >= 30 such pairs, else the config default 3.0 (measured: 5 pairs, so 3.0 was used). Between tagged and estimated sits step 5b below. Estimation: candidate models fitted on tagged buildings in log space
   (`constant_median`, `ln_area`, `ln_area_compactness`), scored by repeated 5-fold out-of-fold error (5 repeats, seed 0) on the tagged set; held-out MAE/RMSE/median error and the constant baseline are written to the manifest and results.
   Because the tagged sample is a biased subsample, only area-dependent models are eligible by default (`prefer_area_model`); with fewer than `min_tagged` (30) tagged buildings a configured constant is used and flagged `calibrated: false`.
   **No silent cap:** tagged heights are stored as uint16 decimetres (max 6553.5 m; the build raises instead of clamping). Estimates are clipped to the explicit range [2.5 m, max tagged height] and the number clipped is reported (0 here).
6. **Chunks and terrain** (`chunks.py`, `terrain.py`): footprints simplified at 0.3 m (topology preserving), holes kept, oriented CCW/CW, quantised to decimetres, written as CTB2 / CTT1, raw and brotli q11.
7. **Manifest** with bbox, chunk index, counts, height-source shares, per-source licence + attribution, release pins, build date, the height-model and ground-correction reports.

## Measured results, Navi Mumbai (`results/pipeline_navi_mumbai.json`, 2026-11-23, i5-13420H 12 threads, 15.6 GB, Windows 11, Python 3.12)
- Features: 22,782 fetched, 22,714 kept (centroid rule), 22,716 polygons written (multipolygons exploded), 0 degenerate dropped; 91 hole rings in 59 buildings preserved; 115,995 vertices; 41 building chunks, 48 terrain chunks (6 x 8 grid).
- Heights (rebuilt 2026-12-09 with satellite heights): osm_height 0, osm_levels 83 (0.37%), overture 9 (0.04%), **satellite_ml 19,656 (86.5%)**, estimated (footprint prior) 2,956 (13.0%). OSM tagged elements 94 (91 with usable geometry, all 91 matched to an Overture footprint). Before 2026-12-09: estimated 22,622 (99.59%).
- Height calibration (n=94 tagged, skewed to towers: median footprint 540 m2 tagged vs 89 m2 untagged): selected `ln_area` (slope 0.11 on ln area). Held-out (5x5-fold out-of-fold) MAE 19.2 m, RMSE 24.8 m, median abs error 14.1 m. The constant-median baseline scores MAE 18.5 m, so **the model shows no skill over a constant**. Estimated heights span 14.2 to 36.1 m (median 18.9 m): effectively a flat placeholder, likely too high for small untagged buildings, and must be shown as estimates. Random k-fold is optimistic here (no spatial blocking).
- Ground correction: built-up share of DEM pixels 8.7%; DSM minus corrected ground at building footprints: median 2.08 m, mean 2.65 m, p95 7.17 m, max 33.6 m; 70.8% of buildings lowered by more than 1 m, 34.3% by more than 3 m. Median shift by percentile: p5 2.46, p10 2.08, p25 1.14, p50 0.25 m.
  Without correction, buildings would sit on average about 2.7 m higher (relevant only if the DSM roof bias is real; that is not proven).
- Bytes: buildings 670,192 raw / 346,796 brotli (15.3 B per building); terrain 406,464 raw / 164,706 brotli; manifest 24 KB. Inputs: Overture parquet 3.43 MB, OSM JSON 84 KB, DEM tiles 59.2 MB.
- Time: 156.9 s for the first live run (112.3 s of it fetching, incl. one 30 s Overpass retry after a 502); 37.1 s offline on cached inputs (read/join 10.5, DEM+ground 16.6, chunks 8.5, terrain 1.3).

## Limits and open items
- Heights are not real for 99.6% of buildings; this is a data limit that tuning the model will not fix. A better source (licensed ML heights, lidar) is needed.
- Ground correction is a bias reduction, validated only by its measured size.
- ODbL share-alike for the hosted building tiles is our reading, not legal advice (`docs/data-licences.md` section 9). Terrain redistribution under the full Copernicus licence text is unverified.
- Brotli is served as `.bin.br` plus raw `.bin`; the host must send `Content-Encoding: br` for `.br`, or the client needs a brotli decoder.

## Audit 2026-11 changes (workstreams A/B)

- Cache: `.meta.json` is checked against release, bbox, type, Overpass query text and sha256; stale = refetch online, error with `--offline`. DEM tiles keep a `.sha256` sidecar. Only HTTP 404 means a missing DEM tile.
- Overpass answers with `remark: runtime error` inside HTTP 200 are rejected, never cached. `osm_pinned` in `release_pins` says whether the attic date pin was honoured.
- Satellite heights (`rasterheights.py`, `heights.raster.*`): the study area is cropped from the public Google Open Buildings 2.5D Temporal COGs (UTM tiles found through the bucket's manifests, only the needed window is read, ~35 s, 3.4 MB cached at 2 m cells as the mean of the 0.5 m height pixels). Per footprint: median of the cells inside (needs >= 2 cells and >= 30% of the footprint's cells non-empty; footprints smaller than a cell use the cell under the centroid). `mode: auto` uses them only if, on the tagged buildings that have one (n=92), the rank correlation is >= 0.3 and the MAE beats the estimate it replaces. Measured: Spearman 0.69, MAE 10.6 m vs 23.3 m for the footprint prior, bias -4.0 m (raster median 17.7 m vs tagged 21.0 m). Caveat: the tagged set is mostly towers; the dataset's authors state heights were trained on Global North data only, so small buildings are unchecked. Untagged raster heights: median 5.9 m, p95 15.6 m, max 92 m; clipped below at `min_estimate_m`. Licence CC BY 4.0 or ODbL 1.0.
- Heights: `heights.estimate: auto|fit|prior|flat`. `auto` uses the fitted model only if it beats a constant in held-out MAE and tagged/untagged median footprints are within 3x; otherwise a footprint-class prior (`heights.prior`) is used. Heights stay `source=estimated`; the choice and errors are in `height_model.estimate_mode` / `heldout_on_tagged`.
- Ground: water/void pixels (DEM <= `ground.water_max_m`) are excluded from the percentile window; small voids are interpolated. Not validated against a DTM (`validated_against_dtm: false`).
- Overture licences in the manifest follow the attribution page via `overture.source_licences`; the raw parquet value is kept as `licences_declared_in_data`.
- Output is built in `out/<city>.tmp` and swapped in; `--results` defaults to `results/runs/<timestamp>`. `SOURCE_DATE_EPOCH` fixes the build date. Frame uses WGS84 degree lengths (m/deg changed ~0.1%).
