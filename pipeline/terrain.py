"""DEM loading, ground correction and CTT1 terrain tiles. Spec: docs/chunk-format.md."""
from __future__ import annotations

import math
import struct
from dataclasses import dataclass

import numpy as np
from affine import Affine
from scipy import ndimage

MAGIC = b"CTT1"
HEADER = struct.Struct("<4sHHii")  # 16 bytes


@dataclass
class Dem:
    z: np.ndarray        # float32 (rows, cols), metres; small voids interpolated, large/edge voids set to 0 (sea)
    transform: Affine    # lon/lat of pixel corners (north-up)
    nodata_filled: int = 0       # voids that were set to 0 m (treated as water)
    nodata_interpolated: int = 0  # small interior voids filled from the nearest valid pixel
    void: np.ndarray | None = None  # bool mask of every originally-invalid pixel

    @property
    def shape(self):
        return self.z.shape


def dem_tile_names(bbox, pad_deg=0.0):
    """1-degree Copernicus GLO-30 tile ids intersecting bbox (+pad)."""
    w, s, e, n = bbox
    names = []
    # upper bound is exclusive on an integer degree (a bbox edge at exactly 73.0 does not need tile E073)
    lat_hi = max(math.ceil(n + pad_deg) - 1, math.floor(s - pad_deg))
    lon_hi = max(math.ceil(e + pad_deg) - 1, math.floor(w - pad_deg))
    for lat in range(math.floor(s - pad_deg), lat_hi + 1):
        for lon in range(math.floor(w - pad_deg), lon_hi + 1):
            ns = "N" if lat >= 0 else "S"
            ew = "E" if lon >= 0 else "W"
            names.append(f"Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM")
    return names


def load_dem(paths, bbox, pad_deg=0.02, void_interp_max_px=400) -> Dem:
    import rasterio
    from rasterio.merge import merge
    w, s, e, n = bbox
    srcs = [rasterio.open(p) for p in paths]
    try:
        arr, tr = merge(srcs, bounds=(w - pad_deg, s - pad_deg, e + pad_deg, n + pad_deg), nodata=srcs[0].nodata)
        nodata = srcs[0].nodata
    finally:
        for r in srcs:
            r.close()
    z = arr[0].astype("float32")
    bad = ~np.isfinite(z)
    if nodata is not None:
        bad |= z == nodata
    z, n_interp, n_zero = fill_voids(z, bad, void_interp_max_px)
    return Dem(z, tr, n_zero, n_interp, bad)


def fill_voids(z, bad, max_px=400):
    """Small interior voids (<= max_px, not touching the array edge) take the nearest valid pixel; larger or edge-touching
    voids are sea/missing tiles and become 0 m. Returns (z, interpolated_px, zeroed_px)."""
    z = z.copy()
    if not bad.any():
        return z, 0, 0
    lab, k = ndimage.label(bad)
    sizes = ndimage.sum(bad, lab, range(1, k + 1))
    edge = set(np.unique(np.r_[lab[0], lab[-1], lab[:, 0], lab[:, -1]]).tolist())
    small = np.zeros(k + 1, bool)
    for i, sz in enumerate(sizes, start=1):
        small[i] = sz <= max_px and i not in edge
    interp = small[lab] & bad
    zero = bad & ~interp
    if interp.any() and (~bad).any():
        idx = ndimage.distance_transform_edt(bad, return_distances=False, return_indices=True)
        z[interp] = z[tuple(i[interp] for i in idx)]
    z[zero] = 0.0
    return z, int(interp.sum()), int(zero.sum())


def sample_bilinear(z, tr: Affine, lon, lat):
    """Bilinear sample, pixel-centre convention, edge-clamped."""
    H, W = z.shape
    c = (np.asarray(lon) - tr.c) / tr.a - 0.5
    r = (np.asarray(lat) - tr.f) / tr.e - 0.5
    c0 = np.clip(np.floor(c).astype(int), 0, W - 2)
    r0 = np.clip(np.floor(r).astype(int), 0, H - 2)
    fc = np.clip(c - c0, 0, 1)
    fr = np.clip(r - r0, 0, 1)
    return (z[r0, c0] * (1 - fc) * (1 - fr) + z[r0, c0 + 1] * fc * (1 - fr)
            + z[r0 + 1, c0] * (1 - fc) * fr + z[r0 + 1, c0 + 1] * fc * fr)


def footprint_coverage(geoms_lonlat, tr: Affine, shape, ss=4):
    """Fraction of each DEM pixel covered by building footprints (supersampled rasterisation)."""
    from rasterio.features import rasterize
    H, W = shape
    big = rasterize(((g, 1) for g in geoms_lonlat), out_shape=(H * ss, W * ss),
                    transform=tr @ Affine.scale(1 / ss), fill=0, dtype="uint8")
    return big.reshape(H, ss, W, ss).mean(axis=(1, 3))


def water_mask(z, void=None, water_max_m=0.0):
    """Pixels that are sea / creek / missing data: DEM at or below water_max_m, or an original void."""
    w = z <= water_max_m
    if void is not None:
        w |= void
    return w


def ground_correct(z, coverage, percentile=10, window_px=3, threshold=0.2, invalid=None, water_max_m=0.0):
    """Ground surface G: on built-up pixels (coverage >= threshold) use the low percentile of the DSM in a
    (2*window_px+1)^2 window; elsewhere keep the DSM. Never raises the surface (G <= Z).

    Coast handling (A11): water/void pixels (`invalid`, or z <= water_max_m when not given) are EXCLUDED from the window,
    so land next to the sea is not pulled down to 0 m. A built-up pixel whose window holds no land keeps its own value."""
    size = 2 * window_px + 1
    if invalid is None:
        invalid = water_mask(z, None, water_max_m)
    mask = coverage >= threshold
    g = z.astype("float32").copy()
    rr, cc = np.nonzero(mask)
    if rr.size:
        zz = np.where(invalid, np.nan, z).astype("float64")
        pad = np.pad(zz, window_px, mode="edge")
        win = np.lib.stride_tricks.sliding_window_view(pad, (size, size))[rr, cc].reshape(rr.size, -1)
        with np.errstate(all="ignore"):
            import warnings
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                low = np.nanpercentile(win, percentile, axis=1)
        low = np.where(np.isfinite(low), low, z[rr, cc])
        g[rr, cc] = np.minimum(low, z[rr, cc]).astype("float32")
    return g, mask


def near_water(invalid, window_px=3):
    """Pixels within the correction window of water/void (the 'coastal cells')."""
    return ndimage.binary_dilation(invalid, structure=np.ones((3, 3), bool), iterations=window_px)


def terrain_tile_samples(frame, cx, cy, chunk_m, n):
    t = np.arange(n) * (chunk_m / (n - 1))
    X, Y = np.meshgrid(cx * chunk_m + t, cy * chunk_m + t)  # rows = south->north
    return frame.to_lonlat(X, Y)


def encode_terrain(cx, cy, elev_dm) -> bytes:
    elev = np.asarray(elev_dm, dtype=np.int64)
    n = elev.shape[0]
    if elev.shape != (n, n) or n < 2:
        raise ValueError("tile must be square with n >= 2")
    if elev.min() < -32768 or elev.max() > 32767:
        raise OverflowError("terrain elevation outside int16 decimetres (+-3276.7 m); not clipping silently")
    b = HEADER.pack(MAGIC, n, 0, cx, cy) + elev.astype("<i2").tobytes()
    return b + b"\0" * (-len(b) % 4)


def decode_terrain(buf: bytes):
    if len(buf) < HEADER.size:
        raise ValueError("terrain tile shorter than its 16-byte header")
    magic, n, _, cx, cy = HEADER.unpack_from(buf, 0)
    if magic != MAGIC:
        raise ValueError("bad magic")
    if n < 2:
        raise ValueError(f"terrain grid n={n} < 2")
    need = HEADER.size + n * n * 2
    if len(buf) != need + (-need % 4):
        raise ValueError(f"terrain tile length {len(buf)} != expected {need + (-need % 4)}")
    elev = np.frombuffer(buf, "<i2", count=n * n, offset=HEADER.size).reshape(n, n)
    return dict(cx=cx, cy=cy, n=n, elev_dm=elev.copy())
