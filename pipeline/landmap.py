"""Ground map and trees from Overture base + transportation layers (land, land_cover, land_use, water, segment).

Output for the viewer, in the same local metre frame as the building tiles (x east, y north from the bbox SW corner):
  ground.png  RGB, row 0 = north.  R = surface class (CLASSES), G = road class (ROADS), B = 0
  trees.bin   float32 x4 per tree: east, north, kind (0 broadleaf, 1 palm/tall, 2 shrub), scale (0.7..1.3)
Mapped tree points are used as they are; forest, mangrove and park areas are filled with a seeded jittered grid, so the same
inputs always give the same trees. Generated trees are decoration, not a tree census (the manifest says how many are which).
"""
from __future__ import annotations

import hashlib
import json
import struct
import sys
import time
import zlib
from pathlib import Path

import numpy as np
import shapely
from rasterio.features import rasterize
from rasterio.transform import from_origin

from .geo import Frame

LAYERS = ("land", "land_cover", "land_use", "water", "segment")
CLASSES = {"ground": 0, "grass": 1, "forest": 2, "sand": 3, "bare": 4, "wetland": 5, "residential": 6, "industrial": 7, "water": 8, "crop": 9}
ROADS = {"none": 0, "path": 1, "minor": 2, "main": 3, "major": 4, "rail": 5}
ROAD_WIDTH_M = {1: 2.5, 2: 6.0, 3: 10.0, 4: 16.0, 5: 4.0}

_LAND_COVER = {"forest": "forest", "grass": "grass", "shrub": "grass", "mangrove": "wetland", "wetland": "wetland", "barren": "bare", "crop": None, "urban": None, "moss": "grass", "snow": None}
_LAND = {"forest": "forest", "wood": "forest", "grass": "grass", "grassland": "grass", "scrub": "grass", "shrub": "grass", "heath": "grass", "wetland": "wetland",
         "mangrove": "wetland", "sand": "sand", "beach": "sand", "bare_rock": "bare", "rock": "bare"}
_LAND_USE = {"park": "grass", "garden": "grass", "grass": "grass", "recreation_ground": "grass", "pitch": "grass", "playground": "grass", "golf_course": "grass",
             "village_green": "grass", "cemetery": "grass", "horticulture": "crop", "agriculture": "crop", "farmland": "crop", "orchard": "crop",
             "residential": "residential", "commercial": "industrial", "industrial": "industrial", "retail": "industrial", "construction": "bare",
             "resource_extraction": "bare", "quarry": "bare", "landfill": "bare"}
_ROAD = {"motorway": "major", "trunk": "major", "primary": "major", "secondary": "main", "tertiary": "main", "residential": "minor", "living_street": "minor",
         "unclassified": "minor", "service": "minor", "unknown": "minor", "footway": "path", "pedestrian": "path", "steps": "path", "path": "path",
         "cycleway": "path", "track": "path", "bridleway": "path"}


def _log(*a):
    print("[landmap]", *a, file=sys.stderr, flush=True)


def fetch_layers(cfg, dest_dir: Path, offline=False) -> dict:
    """Each layer cached as GeoParquet; reused only if the sidecar matches release and bbox."""
    import overturemaps.core as oc
    import pyarrow.parquet as pq
    release, bbox = cfg["overture"]["release"], [float(v) for v in cfg["bbox"]]
    meta_p = dest_dir / "layers.meta.json"
    want = dict(release=release, bbox=bbox, layers=list(LAYERS))
    if meta_p.exists():
        m = json.loads(meta_p.read_text())
        if all(m.get(k) == v for k, v in want.items()) and all((dest_dir / f"{t}.parquet").exists() for t in LAYERS):
            return m
    if offline:
        raise FileNotFoundError(f"--offline but ground-map layers in {dest_dir} are missing or stale")
    dest_dir.mkdir(parents=True, exist_ok=True)
    t0, rows = time.time(), {}
    for t in LAYERS:
        reader = None
        for stac in (True, False):
            reader = oc.record_batch_reader(t, tuple(bbox), release=release, stac=stac)
            if reader is not None:
                break
        if reader is None:
            raise RuntimeError(f"Overture returned no reader for {t}")
        p = dest_dir / f"{t}.parquet"
        n = 0
        with pq.ParquetWriter(p.with_suffix(".part"), reader.schema) as w:
            for b in reader:
                w.write_batch(b)
                n += b.num_rows
        p.with_suffix(".part").replace(p)
        rows[t] = n
        _log(t, n, "rows")
    meta = dict(want, rows=rows, secs=round(time.time() - t0, 1),
                sha256={t: hashlib.sha256((dest_dir / f"{t}.parquet").read_bytes()).hexdigest() for t in LAYERS})
    meta_p.write_text(json.dumps(meta, indent=1))
    return meta


def _read(dest_dir, layer):
    import pyarrow.parquet as pq
    t = pq.read_table(dest_dir / f"{layer}.parquet")
    geoms = shapely.from_wkb(np.array(t["geometry"].to_pylist(), dtype=object))
    col = lambda n: np.array(t[n].to_pylist(), dtype=object) if n in t.column_names else np.full(len(geoms), None, dtype=object)
    return geoms, col("subtype"), col("class")


def _local(geoms, frame: Frame):
    def f(xy):
        x, y = frame.to_local(xy[:, 0], xy[:, 1])
        return np.stack([x, y], 1)
    return shapely.transform(geoms, f)


def build_ground(cfg, layers_dir: Path, frame: Frame, px_m: float, seed: int = 0):
    """Returns (image uint8 HxWx3, trees float32 Nx4, report)."""
    wm, hm = frame.size_m
    W, H = int(np.ceil(wm / px_m)), int(np.ceil(hm / px_m))
    tf = from_origin(0, H * px_m, px_m, px_m)  # row 0 = north (y = H*px_m)
    cls = np.zeros((H, W), np.uint8)
    road = np.zeros((H, W), np.uint8)
    shapes = []  # (geometry, class code) painted in order, later wins
    trees, kinds_report = [], {"mapped_trees": 0, "mapped_shrubs": 0}

    def paint(geoms, codes):
        sel = [(g, c) for g, c in zip(geoms, codes) if c is not None and g is not None and not shapely.is_empty(g) and g.geom_type in ("Polygon", "MultiPolygon")]
        if sel:
            _paint_into(cls, sel, tf)

    for layer, table in (("land_cover", _LAND_COVER), ("land", _LAND), ("land_use", _LAND_USE), ("water", None)):
        g, sub, cl = _read(layers_dir, layer)
        g = _local(g, frame)
        if layer == "land":
            for geom, s, c in zip(g, sub, cl):
                if geom.geom_type == "Point":
                    k = (c or s)
                    if k == "tree":
                        trees.append((geom.x, geom.y, 0)); kinds_report["mapped_trees"] += 1
                    elif k in ("shrub", "scrub"):
                        trees.append((geom.x, geom.y, 2)); kinds_report["mapped_shrubs"] += 1
        if table is None:
            codes = ["water"] * len(g)
        else:
            codes = [table.get(c) or table.get(s) for s, c in zip(sub, cl)] if layer != "land_cover" else [table.get(s) for s in sub]
        paint(g, codes)

    g, sub, cl = _read(layers_dir, "segment")
    g = _local(g, frame)
    order = sorted(range(len(g)), key=lambda i: ROADS[("rail" if sub[i] == "rail" else _ROAD.get(cl[i], "minor"))])
    by = {}
    for i in order:
        r = "rail" if sub[i] == "rail" else _ROAD.get(cl[i], "minor")
        by.setdefault(ROADS[r], []).append(g[i])
    for code in sorted(by):
        polys = [x for x in shapely.buffer(np.array(by[code], dtype=object), ROAD_WIDTH_M[code] / 2, cap_style="flat") if not shapely.is_empty(x)]
        _paint_into(road, [(p, code) for p in polys], tf, raw=True)
    # roads are not painted on water (bridges would look like cut channels) and keep the land class underneath
    road[cls == CLASSES["water"]] = 0

    # generated trees on vegetated surface
    rng = np.random.default_rng(seed)
    gen = {"forest": 0, "wetland": 0, "grass": 0}
    for name, spacing, keep, kind_p in (("forest", 9.0, 0.8, (0.8, 0.2)), ("wetland", 12.0, 0.5, (0.9, 0.1)), ("grass", 16.0, 0.35, (0.75, 0.25))):
        m = (cls == CLASSES[name]) & (road == 0)
        step = max(1, int(round(spacing / px_m)))
        rr, cc = np.mgrid[step // 2:H:step, step // 2:W:step]
        rr, cc = rr.ravel(), cc.ravel()
        ok = m[rr, cc] & (rng.random(rr.size) < keep)
        rr, cc = rr[ok], cc[ok]
        e = (cc + rng.uniform(-0.45, 0.45, cc.size) * step + 0.5) * px_m
        n = (H - rr - rng.uniform(-0.45, 0.45, rr.size) * step - 0.5) * px_m
        k = np.where(rng.random(e.size) < kind_p[0], 0, 1)
        trees += list(zip(e.tolist(), n.tolist(), k.tolist()))
        gen[name] = int(ok.sum())
    arr = np.array(trees, np.float32).reshape(-1, 3)
    scale = rng.uniform(0.7, 1.3, len(arr)).astype(np.float32)
    # no trees on roads, water or inside the sea; keep inside the map
    ix, iy = np.clip((arr[:, 0] / px_m).astype(int), 0, W - 1), np.clip(H - 1 - (arr[:, 1] / px_m).astype(int), 0, H - 1)
    keep = (cls[iy, ix] != CLASSES["water"]) & (road[iy, ix] == 0) & (arr[:, 0] >= 0) & (arr[:, 0] < wm) & (arr[:, 1] >= 0) & (arr[:, 1] < hm)
    arr, scale = arr[keep], scale[keep]
    out_trees = np.concatenate([arr, scale[:, None]], 1).astype("<f4")
    img = np.stack([cls, road, np.zeros_like(cls)], 2)
    cover = {k: round(float((cls == v).mean()), 4) for k, v in CLASSES.items()}
    rep = dict(px_m=px_m, size=[W, H], class_codes=CLASSES, road_codes=ROADS, class_share=cover,
               road_share=round(float((road > 0).mean()), 4), trees=int(len(out_trees)), **kinds_report, generated_by_area=gen,
               note="Surface classes come from Overture land/land_cover/land_use/water; trees inside forest, wetland and park are generated on a seeded grid for looks")
    return img, out_trees, rep


def _paint_into(arr, shapes, tf, raw=False):
    out = rasterize([(g, int(c) if raw else CLASSES[c]) for g, c in shapes], out_shape=arr.shape, transform=tf, fill=0, dtype="uint8")
    mask = out > 0
    arr[mask] = out[mask]
    return arr


def write_png(path: Path, img: np.ndarray):
    """Minimal RGB8 PNG writer (no Pillow dependency)."""
    h, w, c = img.shape
    assert c == 3 and img.dtype == np.uint8
    raw = b"".join(b"\x00" + img[r].tobytes() for r in range(h))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))
