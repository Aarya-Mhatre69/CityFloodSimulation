# citytwin chunk format (CTB2 buildings, CTT1 terrain, manifest v1)

Status: spec written before the implementation (so `web/` can start). It is the contract; the pipeline code in
`pipeline/chunks.py` and `pipeline/terrain.py` implements it and `tests/pipeline/` round-trips it. Any change bumps the
magic (CTB3...) and `manifest.schema`. Full pipeline docs: `docs/pipeline.md`.

All numbers are **little endian**. All files exist twice in `out/<city>/`: raw (`*.bin`) and brotli (`*.bin.br`, quality 11,
whole-file brotli stream, no custom framing). Browsers have no native brotli `DecompressionStream`, so either serve `.bin.br`
with `Content-Encoding: br` (the browser then hands you raw bytes) or ship a small brotli wasm, or fetch the raw `.bin` in dev.
Sizes of both are in the manifest.

## 1. Coordinate frame

- Local equirectangular, per city. `origin = [west, south]` (degrees) from `manifest.bbox`; `m_per_deg = [mx, my]` in the manifest
  (WGS84 degree lengths at the area's mid-latitude, computed by the pipeline; read both values from the manifest, do not hard-code constants. For Vashi to Nerul: mx = 105,258.9 m, my = 110,692.7 m).
- Local metres: `X = (lon - west) * mx` (east), `Y = (lat - south) * my` (north), `Z` up. Inverse: `lon = west + X/mx`, `lat = south + Y/my`.
- Z (heights, ground) is metres above the Copernicus DEM vertical datum (EGM2008 geoid, about mean sea level). Sea is about 0.
- Chunk grid: square chunks of `chunk_m` (1000) metres. Chunk `(cx, cy)` (non-negative ints) covers
  `X in [cx*chunk_m, (cx+1)*chunk_m)`, `Y in [cy*chunk_m, (cy+1)*chunk_m)`. Chunk origin = `(cx*chunk_m, cy*chunk_m)`.
- Suggested three.js mapping: `x = X, y = Z, z = -Y`.

## 2. Buildings chunk `buildings/{cx}_{cy}.bin[.br]` (magic `CTB2`)

Header, 32 bytes:

| off | type | field |
|---|---|---|
| 0 | char[4] | `"CTB2"` |
| 4 | u32 | `nB` buildings (each is one simple polygon, possibly with holes) |
| 8 | u32 | `nR` rings total (exterior + holes of all buildings) |
| 12 | u32 | `nV` vertices total |
| 16 | i32 | `cx` |
| 20 | i32 | `cy` |
| 24 | u32 | `chunk_m` |
| 28 | u32 | reserved, 0 |

Then six sections, in this order, each starting at a **4-byte aligned** offset (zero padding after each section), so typed-array
views on the decompressed buffer are always legal:

| # | type | length | meaning |
|---|---|---|---|
| 1 | u16 | nB | `heightDm`: building height above its own base, decimetres (0.1 m). Max 6553.5 m. Never capped (the builder fails if exceeded) |
| 2 | i16 | nB | `groundDm`: base elevation, decimetres, after ground correction (roof top = `groundDm + heightDm`) |
| 3 | u8 | nB | `heightSource` enum, below |
| 4 | u16 | nB | `ringCount`: rings of building i (>=1). Ring 0 is the exterior, the others are holes |
| 5 | u16 | nR | `ringVerts`: vertex count of each ring, in building order then ring order (>=3) |
| 6 | i16 | 2*nV | `coords`: interleaved `x,y` pairs, decimetres, see below |

`heightSource`: `0 = osm_height` (OSM `height` tag), `1 = osm_levels` (OSM `building:levels` x metres per level),
`2 = overture` (Overture `height` or `num_floors` x metres per level), `3 = estimated` (footprint-size prior or fitted model, **not real data**), `4 = satellite_ml` (Google Open Buildings 2.5D
Temporal height, a machine-learning estimate from Sentinel-2, **not a measurement**). The UI must mark 3 and 4 as not measured.
Priority when several exist: Overture `height` > OSM `height` > OSM levels > Overture `num_floors` > satellite_ml > estimated.

`coords`: vertices of each ring are consecutive, **unclosed** (last vertex is not repeated). Per ring the first vertex is absolute,
relative to the chunk origin, in decimetres; each later vertex is a **delta** from the previous vertex (decimetres).
Decode: `x[0]=dx[0]; x[k]=x[k-1]+dx[k]` (same for y), then metres = `x*0.1`, local `X = cx*chunk_m + x*0.1`.
Winding: exterior rings counter-clockwise, hole rings clockwise (in the X-east, Y-north frame). A building belongs to the chunk
containing its footprint centroid, so its vertices can lie slightly outside the chunk square (the i16 range is +-3276.7 m).
Holes are kept. Multipolygons are exploded to one building per polygon. Triangulate in the client (earcut with hole indices = cumulative ring vertex counts).

Approximate size: 14-20 bytes per building after brotli.

## 3. Terrain chunk `terrain/{cx}_{cy}.bin[.br]` (magic `CTT1`)

Same chunk grid; one tile for **every** `(cx, cy)` in the grid, including edge chunks that only partly overlap the bbox.

Header, 16 bytes: `char[4] "CTT1"`, `u16 n` (vertices per side, manifest `terrain.grid_n`, 65), `u16 reserved`, `i32 cx`, `i32 cy`.
Then `i16 elev[n*n]`, row-major, **decimetres** above the datum, 4-byte aligned already (16 + 2*n*n, pad to 4 if needed).
Row `j` is south to north (`j=0` at `Y = cy*chunk_m`), column `i` is west to east. Vertex `(i,j)` is at
`X = cx*chunk_m + i*chunk_m/(n-1)`, `Y = cy*chunk_m + j*chunk_m/(n-1)`. Edge vertices are sampled from the same field in neighbouring tiles, so
shared edges have identical values (no cracks). The elevation is the **ground-corrected** surface (the Copernicus DSM with the building/tree bias
lowered under built-up pixels, see docs/pipeline.md), the same surface that `groundDm` of buildings is taken from. Resolution of the source is about 30 m;
65 samples per km (15.6 m) is an oversample.

## 4. `manifest.json` (schema `citytwin-manifest/1`)

```json
{
  "schema": "citytwin-manifest/1",
  "name": "navi_mumbai", "title": "Navi Mumbai (Vashi to Nerul)",
  "build_date": "2026-11-23T10:00:00+05:30",
  "bbox": [72.985, 19.020, 73.035, 19.085],
  "projection": {"type": "local-equirectangular", "origin_lonlat": [72.985, 19.020], "m_per_deg": [mx, my],
                 "axes": "X east, Y north, Z up (metres)", "vertical_datum": "EGM2008 (Copernicus DEM)"},
  "chunk_m": 1000,
  "grid": {"nx": 6, "ny": 8},
  "buildings": {
    "format": "CTB2", "unit_m": 0.1, "count": 0,
    "height_source_enum": {"osm_height": 0, "osm_levels": 1, "overture": 2, "estimated": 3, "satellite_ml": 4},
    "height_source_counts": {}, "height_source_shares": {},
    "chunks": [{"cx": 0, "cy": 0, "n": 0, "rings": 0, "verts": 0,
                "file": "buildings/0_0.bin", "file_br": "buildings/0_0.bin.br", "bytes_raw": 0, "bytes_br": 0}]
  },
  "terrain": {"format": "CTT1", "grid_n": 65, "unit_m": 0.1,
              "chunks": [{"cx": 0, "cy": 0, "file": "terrain/0_0.bin", "file_br": "terrain/0_0.bin.br", "bytes_raw": 0, "bytes_br": 0}]},
  "height_model": {"...": "calibration summary incl. held-out error"},
  "ground_correction": {"...": "method and measured effect"},
  "sources": [{"id": "overture", "name": "...", "licence": "...", "attribution": "...", "url": "...", "pin": "2026-11-18.0"}],
  "attribution": {"buildings": "...", "terrain": "...", "ui": "single combined credit string to show in the map UI"},
  "licence": {"code": "MIT", "building_tiles": "ODbL-1.0 (derived database)", "terrain_tiles": "Copernicus licence notice, not ODbL"},
  "release_pins": {"overture": "2026-11-18.0", "osm": "...", "dem": "..."}
}
```

`buildings.chunks` lists only non-empty chunks; `terrain.chunks` lists the full grid. Paths are relative to the manifest. The UI must show
`attribution.ui` and mark `height_source >= 3` as not measured, quoting `height_source_shares.estimated + height_source_shares.satellite_ml`.
