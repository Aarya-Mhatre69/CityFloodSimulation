"""Building heights from the Google Open Buildings 2.5D Temporal raster (Sentinel-2 + ML; CC BY 4.0 or ODbL).

Only the study area is read from the public Cloud Optimized GeoTIFFs (no whole tile is downloaded). The 0.5 m height band
is reduced to `block` x `block` cells (mean of the pixels with a height) and cached as a small GeoTIFF, uint16 decimetres.
Per footprint we take the median of the cached cells inside it. These heights are ML estimates, NOT measurements:
the dataset authors say training heights came only from the Global North, so build.py checks them against the buildings
that do carry a height tag and only uses them if they show skill there.
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import rasterio
import requests
import shapely
from affine import Affine
from rasterio.transform import from_origin
from rasterio.warp import transform as warp_transform, transform_bounds
from rasterio.windows import Window

BUCKET = "open-buildings-temporal-data"
VERSION = "v1"
HEIGHT_BAND = 2  # bands: 1 fractional_count, 2 height, 3 presence
STRIP_ROWS = 2048  # full-resolution rows per read; keeps memory ~ 100 MB


def _log(*a):
    print("[rasterheights]", *a, file=sys.stderr, flush=True)


def utm_epsg(lon, lat):
    return (32600 if lat >= 0 else 32700) + int(math.floor((lon + 180) / 6)) + 1


def _list_manifests(epsg, year):
    """Names of the manifests for one UTM zone and year (public JSON listing, paged)."""
    out, token = [], None
    while True:
        params = {"prefix": f"{VERSION}/manifests/", "fields": "items(name),nextPageToken", "maxResults": 1000}
        if token:
            params["pageToken"] = token
        r = requests.get(f"https://storage.googleapis.com/storage/v1/b/{BUCKET}/o", params=params, timeout=60)
        r.raise_for_status()
        js = r.json()
        out += [i["name"] for i in js.get("items", []) if f"_EPSG_{epsg}_{year}_" in i["name"]]
        token = js.get("nextPageToken")
        if not token:
            return out


def tiles_for(bounds_utm, epsg, year):
    """[(https url, Affine, width, height)] of tiles that intersect `bounds_utm` (x0, y0, x1, y1 in the zone's CRS)."""
    x0, y0, x1, y1 = bounds_utm
    found = []
    for name in _list_manifests(epsg, year):
        m = requests.get(f"https://storage.googleapis.com/{BUCKET}/{name}", timeout=180).json()
        prefix = m["uriPrefix"].replace("gs://", "https://storage.googleapis.com/")
        for ts in m["tilesets"]:
            for s in ts["sources"]:
                a, d = s["affineTransform"], s["dimensions"]
                tf = Affine.translation(a["translateX"], a["translateY"]) * Affine.scale(a["scaleX"], a["scaleY"])
                left, top, right, bottom = tf.c, tf.f, tf.c + tf.a * d["width"], tf.f + tf.e * d["height"]
                if left < x1 and right > x0 and bottom < y1 and top > y0:
                    found.append((prefix + s["uris"][0], tf, d["width"], d["height"]))
    return found


def block_mean(a, block):
    """Mean of the positive pixels in each block x block cell (0 where none). a: float array, rows/cols divisible by block."""
    a = np.where(np.isfinite(a) & (a > 0), a, 0.0).astype("float32")
    r, c = a.shape
    b = a.reshape(r // block, block, c // block, block)
    s, n = b.sum(axis=(1, 3)), (b > 0).sum(axis=(1, 3))
    return np.where(n > 0, s / np.maximum(n, 1), 0.0)


def fetch_heights(cfg, dest: Path, offline=False) -> dict:
    """Crop the study area to `dest` (GeoTIFF, uint16 decimetres, cell = block * 0.5 m). Returns provenance for the manifest.
    A cached file is reused only if its sidecar `.meta.json` matches bbox, year and block."""
    rc = cfg["heights"]["raster"]
    bbox, year, block = [float(v) for v in cfg["bbox"]], int(rc["year"]), int(rc["block"])
    meta_p = dest.with_suffix(".meta.json")
    want = dict(bbox=bbox, year=year, block=block, dataset_version=VERSION)
    if dest.exists() and meta_p.exists():
        meta = json.loads(meta_p.read_text())
        if all(meta.get(k) == v for k, v in want.items()) and hashlib.sha256(dest.read_bytes()).hexdigest() == meta.get("sha256"):
            return meta
    if offline:
        raise FileNotFoundError(f"--offline but {dest} is missing or does not match the config")
    t0 = time.time()
    lon_c, lat_c = (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2
    epsg = utm_epsg(lon_c, lat_c)
    crs = f"EPSG:{epsg}"
    x0, y0, x1, y1 = transform_bounds("EPSG:4326", crs, *bbox, densify_pts=21)
    tiles = tiles_for((x0, y0, x1, y1), epsg, year)
    if not tiles:
        raise RuntimeError(f"Open Buildings Temporal has no {year} tile for bbox {bbox} (EPSG:{epsg})")
    px = 0.5 * block
    # output lattice follows the first tile so every cell is an exact block of source pixels
    tf0 = tiles[0][1]
    ox = tf0.c + math.floor((x0 - tf0.c) / px) * px
    oy = tf0.f - math.floor((tf0.f - y1) / px) * px
    W, H = math.ceil((x1 - ox) / px), math.ceil((oy - y0) / px)
    out = np.zeros((H, W), "float32")
    for url, tf, tw, th in tiles:
        if abs((tf.c - ox) / px - round((tf.c - ox) / px)) > 1e-6 or abs((tf.f - oy) / px - round((tf.f - oy) / px)) > 1e-6:
            raise RuntimeError("tiles are not on a common lattice; cannot merge")
        # window in tile pixels, snapped outwards to whole blocks
        c0 = max(0, int(math.floor((max(x0, tf.c) - tf.c) / 0.5 / block)) * block)
        c1 = min(tw, int(math.ceil((min(x1, tf.c + tw * 0.5) - tf.c) / 0.5 / block)) * block)
        r0 = max(0, int(math.floor((tf.f - min(y1, tf.f)) / 0.5 / block)) * block)
        r1 = min(th, int(math.ceil((tf.f - max(y0, tf.f - th * 0.5)) / 0.5 / block)) * block)
        if c1 <= c0 or r1 <= r0:
            continue
        _log(f"reading {url.rsplit('/', 1)[-1]} window rows {r0}-{r1} cols {c0}-{c1}")
        with rasterio.open(url) as src:
            if src.crs.to_epsg() != epsg or src.count < HEIGHT_BAND:
                raise RuntimeError(f"unexpected raster layout in {url}")
            for r in range(r0, r1, STRIP_ROWS):
                rr = min(STRIP_ROWS, r1 - r)
                rr -= rr % block
                if rr <= 0:
                    break
                a = src.read(HEIGHT_BAND, window=Window(c0, r, c1 - c0, rr))
                bm = block_mean(a, block)
                orow = int(round((tf.f - r * 0.5 - oy) / -px))
                ocol = int(round((tf.c + c0 * 0.5 - ox) / px))
                h, w = bm.shape
                sub = out[orow:orow + h, ocol:ocol + w]
                bm = bm[:sub.shape[0], :sub.shape[1]]
                sub[:bm.shape[0], :bm.shape[1]] = np.maximum(sub[:bm.shape[0], :bm.shape[1]], bm)
    dm = np.clip(np.rint(out * 10), 0, 1000).astype("uint16")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(dest, "w", driver="GTiff", height=H, width=W, count=1, dtype="uint16", crs=crs,
                       transform=from_origin(ox, oy, px, px), compress="deflate", predictor=2) as d:
        d.write(dm, 1)
    meta = dict(want, crs=crs, cell_m=px, shape=[H, W], origin=[ox, oy], tiles=[u for u, *_ in tiles],
                sha256=hashlib.sha256(dest.read_bytes()).hexdigest(), bytes=dest.stat().st_size,
                accessed=time.strftime("%Y-%m-%d"), secs=round(time.time() - t0, 1),
                source="Google Open Buildings 2.5D Temporal v1 (building_height band)",
                licence="CC BY 4.0 or ODbL 1.0 (user's choice)",
                url="https://sites.research.google/gr/open-buildings/temporal/")
    meta_p.write_text(json.dumps(meta, indent=1))
    return meta


def footprint_heights(raster: Path, polys_ll, min_cells=2, min_share=0.3):
    """Median raster height (m) per footprint (lon/lat polygons); NaN when fewer than `min_cells` cells inside carry a height
    or those cells are under `min_share` of the cells inside (a footprint the raster mostly sees as empty). Returns (heights, n_cells)."""
    with rasterio.open(raster) as d:
        data = d.read(1).astype("float32") / 10.0
        tf, crs, H, W = d.transform, d.crs, d.height, d.width
    inv = ~tf
    out = np.full(len(polys_ll), np.nan)
    ncell = np.zeros(len(polys_ll), np.int32)

    def proj(xy):
        xs, ys = warp_transform("EPSG:4326", crs, xy[:, 0].tolist(), xy[:, 1].tolist())
        c, r = inv * (np.array(xs), np.array(ys))  # noqa: affine tuple multiply
        return np.stack([c, r], 1)  # pixel space: x = column, y = row (cell centres at +0.5)

    pp = shapely.transform(np.asarray(polys_ll, dtype=object), proj)
    for i, g in enumerate(pp):
        c0, r0, c1, r1 = g.bounds
        c0, r0 = max(0, int(math.floor(c0))), max(0, int(math.floor(r0)))
        c1, r1 = min(W, int(math.ceil(c1))), min(H, int(math.ceil(r1)))
        if c1 <= c0 or r1 <= r0:
            continue
        cc, rr = np.meshgrid(np.arange(c0, c1) + 0.5, np.arange(r0, r1) + 0.5)
        inside = shapely.contains_xy(g, cc.ravel(), rr.ravel())
        if not inside.any():  # footprint smaller than one cell: take the cell under its centroid
            ct = g.centroid
            ci, ri = int(ct.x), int(ct.y)
            if 0 <= ci < W and 0 <= ri < H and data[ri, ci] > 0:
                out[i], ncell[i] = data[ri, ci], 1
            continue
        v = data[r0:r1, c0:c1].ravel()[inside]
        pos = v[v > 0]
        ncell[i] = len(pos)
        if len(pos) >= min_cells and len(pos) / len(v) >= min_share:
            out[i] = float(np.median(pos))
    return out, ncell
