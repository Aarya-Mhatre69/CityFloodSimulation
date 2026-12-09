"""Build orchestration: fetch -> join -> ground correction -> heights -> chunks + terrain + manifest + results."""
from __future__ import annotations

import datetime
import json
import os
import platform
import shutil
import sys
import time
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient
from shapely.ops import linemerge, polygonize
from shapely.strtree import STRtree

from . import chunks as ch
from . import fetch, heights as hz, landmap as lm, rasterheights as rh, terrain as tr
from .geo import Frame


def log(*a):
    print("[build]", *a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- inputs

def read_overture(path):
    """Returns dict: ids, height, num_floors, dataset (primary = sources[0]), datasets (all sources per feature), declared licences
    {dataset: [licence]} over ALL sources, underground / has_parts / raised flags, and lon/lat geoms."""
    import pyarrow.parquet as pq
    have = set(pq.read_schema(path).names)
    cols = ["id", "height", "num_floors", "sources", "geometry"] + [c for c in ("is_underground", "has_parts", "min_height") if c in have]
    t = pq.read_table(path, columns=cols)
    n = t.num_rows
    geoms = shapely.from_wkb(np.asarray(t.column("geometry").to_pylist(), dtype=object))
    h = np.array([np.nan if v is None else v for v in t.column("height").to_pylist()], float)
    nf = np.array([np.nan if v is None else v for v in t.column("num_floors").to_pylist()], float)
    ds, all_ds, lic = [], [], {}
    for srcs in t.column("sources").to_pylist():
        names = []
        for src in srcs or []:
            d = src.get("dataset") or "unknown"
            names.append(d)
            lic.setdefault(d, set()).add(src.get("license") or "unknown")
        ds.append(names[0] if names else "unknown")
        all_ds.append(sorted(set(names)) or ["unknown"])

    def flag(c):
        return np.array([bool(v) for v in t.column(c).to_pylist()], bool) if c in have else np.zeros(n, bool)
    mh = np.array([0.0 if v is None else v for v in t.column("min_height").to_pylist()], float) if "min_height" in have else np.zeros(n)
    return dict(ids=np.array(t.column("id").to_pylist(), dtype=object), height=h, num_floors=nf, dataset=np.array(ds, dtype=object),
                datasets=all_ds, licences={k: sorted(v) for k, v in lic.items()}, underground=flag("is_underground"),
                has_parts=flag("has_parts"), raised=mh > 0, geoms=geoms)


def filter_bbox(geoms, frame: Frame, rule):
    """'centroid' keeps features whose centroid is inside the bbox; 'intersect' keeps everything the fetch returned."""
    if rule == "intersect":
        return np.ones(len(geoms), bool)
    c = shapely.centroid(geoms)
    x, y = shapely.get_x(c), shapely.get_y(c)
    return (x >= frame.west) & (x < frame.east) & (y >= frame.south) & (y < frame.north)


def read_osm_tags(path):
    """Tagged OSM elements -> list of (representative lon/lat point, height_m|None, levels|None), plus skipped count."""
    js = json.loads(Path(path).read_text(encoding="utf-8"))
    out, skipped = [], 0
    for el in js.get("elements", []):
        t = el.get("tags", {})
        h, lv = hz.parse_height(t.get("height")), hz.parse_levels(t.get("building:levels"))
        if h is None and lv is None:
            continue
        rings, open_lines = [], []
        if el["type"] == "way" and el.get("geometry"):
            rings.append([(c["lon"], c["lat"]) for c in el["geometry"]])
        elif el["type"] == "relation":
            for m in el.get("members", []):
                if m.get("role") == "outer" and m.get("geometry"):
                    r = [(c["lon"], c["lat"]) for c in m["geometry"]]
                    (rings if len(r) >= 4 and r[0] == r[-1] else open_lines).append(r)
        polys = []
        for r in rings:
            if len(r) >= 4 and r[0] == r[-1]:
                polys.append(Polygon(r))
        if open_lines:  # multi-way outer rings: stitch the open member ways into closed rings
            try:
                polys += list(polygonize(linemerge([ln for ln in open_lines if len(ln) >= 2])))
            except Exception:
                pass
        pt = None
        for p in polys:
            if not p.is_valid:
                p = p.buffer(0)
            if not p.is_empty:
                pt = p.representative_point()
                break
        if pt is None:
            skipped += 1
            continue
        out.append((pt, h, lv))
    return out, skipped


def join_osm(ov_geoms, osm):
    """Attach OSM height/levels to the smallest Overture footprint that contains each OSM point. Returns arrays + matched count."""
    n = len(ov_geoms)
    oh, ol = np.full(n, np.nan), np.full(n, np.nan)
    matched = 0
    if osm and n:
        pts = np.array([o[0] for o in osm], dtype=object)
        tree = STRtree(ov_geoms)
        pi, ti = tree.query(pts, predicate="within")
        area = shapely.area(ov_geoms)
        best = {}
        for p, t in zip(pi, ti):
            if p not in best or area[t] < area[best[p]]:
                best[p] = t
        for p, t in best.items():
            _, h, lv = osm[p]
            if h is not None:
                oh[t] = h if np.isnan(oh[t]) else max(oh[t], h)
            if lv is not None:
                ol[t] = lv if np.isnan(ol[t]) else max(ol[t], lv)
            matched += 1
    return oh, ol, matched


# ---------------------------------------------------------------- geometry prep

def explode(geoms):
    """Multipolygons -> polygons; returns (polys, parent feature index)."""
    polys, parent = [], []
    for i, g in enumerate(geoms):
        for p in (g.geoms if g.geom_type == "MultiPolygon" else [g]):
            if p.geom_type == "Polygon" and not p.is_empty:
                polys.append(p)
                parent.append(i)
    return np.array(polys, dtype=object), np.array(parent, int)


def to_local(polys, frame: Frame):
    return shapely.transform(polys, lambda c: np.c_[(c[:, 0] - frame.west) * frame.mx, (c[:, 1] - frame.south) * frame.my])


def ground_points(polys_local, frame: Frame):
    """Sample points per polygon: exterior vertices + representative point. Returns lon, lat, group index."""
    xs, ys, gi = [], [], []
    for i, p in enumerate(polys_local):
        c = np.asarray(p.exterior.coords)[:-1]
        rp = p.representative_point()
        xs.append(np.r_[c[:, 0], rp.x])
        ys.append(np.r_[c[:, 1], rp.y])
        gi.append(np.full(len(c) + 1, i))
    x, y, g = np.concatenate(xs), np.concatenate(ys), np.concatenate(gi)
    lon, lat = frame.to_lonlat(x, y)
    return lon, lat, g


def group_median(vals, g, n):
    order = np.argsort(g, kind="stable")
    v, gg = vals[order], g[order]
    bounds = np.flatnonzero(np.r_[True, gg[1:] != gg[:-1], True])
    out = np.full(n, np.nan)
    for a, b in zip(bounds[:-1], bounds[1:]):
        out[gg[a]] = np.median(v[a:b])
    return out


def overlap_duplicates(polys, tagged, thresh=0.9):
    """Indices to drop: of two footprints whose intersection covers > thresh of the smaller one, drop the smaller
    (unless only the smaller carries a height tag, then drop the larger). Avoids coplanar roofs / z-fighting."""
    n = len(polys)
    if n < 2:
        return np.zeros(0, int)
    area = shapely.area(polys)
    tree = STRtree(polys)
    a, b = tree.query(polys, predicate="intersects")
    m = a < b
    a, b = a[m], b[m]
    if not a.size:
        return np.zeros(0, int)
    inter = shapely.area(shapely.intersection(polys[a], polys[b]))
    small = np.where(area[a] <= area[b], a, b)
    large = np.where(area[a] <= area[b], b, a)
    hit = inter > thresh * np.maximum(area[small], 1e-9)
    drop = set()
    for sm, lg in zip(small[hit], large[hit]):
        if tagged[sm] and not tagged[lg]:
            drop.add(int(lg))
        else:
            drop.add(int(sm))
    return np.array(sorted(drop), int)


def dist(a):
    a = np.asarray(a, float)
    q = np.percentile(a, [5, 25, 50, 75, 95, 99])
    return dict(n=int(a.size), mean=float(a.mean()), min=float(a.min()), p5=float(q[0]), p25=float(q[1]), p50=float(q[2]),
                p75=float(q[3]), p95=float(q[4]), p99=float(q[5]), max=float(a.max()))


def hardware():
    info = dict(python=platform.python_version(), os=platform.platform(), cpu_count=os.cpu_count(), cpu=platform.processor() or None, ram_gb=None)
    try:
        import winreg
        k = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        info["cpu"] = winreg.QueryValueEx(k, "ProcessorNameString")[0].strip()
    except Exception:
        pass
    try:
        if sys.platform == "win32":
            import ctypes

            class MS(ctypes.Structure):
                _fields_ = [("l", ctypes.c_ulong), ("m", ctypes.c_ulong)] + [(f"p{i}", ctypes.c_ulonglong) for i in range(7)]
            m = MS()
            m.l = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            info["ram_gb"] = round(m.p0 / 2**30, 1)
        else:
            info["ram_gb"] = round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30, 1)
    except Exception:
        pass
    return info


# ---------------------------------------------------------------- main build

def _resolve_dirs(out_root, cache_root):
    for d in (Path(out_root), Path(cache_root)):
        r = d.resolve()
        if r == Path.cwd().resolve() or (r / "pipeline" / "build.py").exists() or r == r.parent:
            raise ValueError(f"refusing to use {d} as an output/cache directory (it is the project root or a filesystem root)")


def _osm_pinned(meta_osm, date):
    if meta_osm.get("osm_pinned") is not None:
        return meta_osm["osm_pinned"]
    return fetch.pin_matches(date, meta_osm.get("osm_base_timestamp"))


def _tile_key(name):
    parts = name.split("_")
    lat, lon = int(parts[3][1:]), int(parts[5][1:])
    return (-lat if parts[3][0] == "S" else lat), (-lon if parts[5][0] == "W" else lon)


def _write_tile(out, f, raw):
    """Write <f>.bin and its brotli twin <f>.bin.br; returns the manifest file entry."""
    br = ch.compress(raw)
    (out / f"{f}.bin").write_bytes(raw)
    (out / f"{f}.bin.br").write_bytes(br)
    return dict(file=f"{f}.bin", file_br=f"{f}.bin.br", bytes_raw=len(raw), bytes_br=len(br))


COPDEM_LIABILITY = "The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30"


def build(cfg, out_root="out", cache_root="cache", results_dir="results", offline=False):
    T0 = time.time()
    stage = {}
    name = cfg["name"]
    frame = Frame.from_bbox(cfg["bbox"])
    CH = int(cfg["chunk_m"])
    nx, ny = frame.grid(CH)
    _resolve_dirs(out_root, cache_root)
    final = Path(out_root) / name
    out = Path(out_root) / (name + ".tmp")  # built here, swapped into place only on success (B5): no stale files, no half builds
    cache = Path(cache_root) / name
    for d in (Path(out_root), Path(cache_root)):
        if not d.exists():
            d.mkdir(parents=True)
            (d / ".gitignore").write_text("*\n")
    if out.exists():
        shutil.rmtree(out)
    for sub in ("buildings", "terrain"):
        (out / sub).mkdir(parents=True, exist_ok=True)

    # 1. fetch (cache is validated against bbox / release / query / hashes)
    t = time.time()
    ov_p, osm_p, dem_d = cache / "overture_buildings.parquet", cache / "osm_tags.json", cache / "dem"
    names = tr.dem_tile_names(cfg["bbox"], cfg["dem"]["pad_deg"])
    if offline:
        meta = {}
        for kind, p in (("overture", ov_p), ("osm", osm_p)):
            m = fetch.read_cached(kind, cfg, p, offline=True)
            if m is None:
                raise FileNotFoundError(f"--offline but {p} missing")
            meta[kind] = m
        have = [n for n in names if (dem_d / f"{n}.tif").exists()]
        meta["dem"] = fetch.fetch_dem(cfg, have, dem_d)
    else:
        meta = {"overture": fetch.fetch_overture(cfg, ov_p), "osm": fetch.fetch_osm(cfg, osm_p), "dem": fetch.fetch_dem(cfg, names, dem_d)}
    got_tiles = [Path(f).stem for f in meta["dem"]["files"]]
    missing_tiles = [n for n in names if n not in got_tiles]
    bb = cfg["bbox"]
    centre = tr.dem_tile_names([(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2] * 2)[0]
    if centre in missing_tiles:
        raise RuntimeError(f"the DEM tile under the bbox centre ({centre}) is missing; refusing to build a flat 0 m city")
    stage["fetch_secs"] = round(time.time() - t, 2)

    # 2. read + bbox rule + underground filter, deterministic order (B4)
    t = time.time()
    ov = read_overture(ov_p)
    n_fetched = len(ov["geoms"])
    keep = filter_bbox(ov["geoms"], frame, cfg["bbox_rule"])
    n_underground = int((keep & ov["underground"]).sum())
    keep &= ~ov["underground"]
    sel = np.flatnonzero(keep)
    sel = sel[np.argsort(ov["ids"][sel].astype(str), kind="stable")]
    ov_h, ov_nf, dsname, g_ll = ov["height"][sel], ov["num_floors"][sel], ov["dataset"][sel], ov["geoms"][sel]
    ds_member = {}
    for i in sel:
        for d in ov["datasets"][i]:
            ds_member[d] = ds_member.get(d, 0) + 1
    n_parts, n_raised = int(ov["has_parts"][sel].sum()), int(ov["raised"][sel].sum())
    lic = ov["licences"]
    n_feat = len(g_ll)
    log(f"overture features fetched {n_fetched}, kept {n_feat} (rule {cfg['bbox_rule']}, underground dropped {n_underground})")

    # 3. OSM join (feature level, lon/lat) and tag-derived heights
    osm, osm_skipped = read_osm_tags(osm_p)
    osm_h, osm_lv, osm_matched = join_osm(g_ll, osm)
    hcfg = cfg["heights"]
    ov_h, d1 = hz.sanitize(ov_h, hcfg["max_height_m"])
    osm_h, d2 = hz.sanitize(osm_h, hcfg["max_height_m"])
    ov_nf, d3 = hz.sanitize(ov_nf, hcfg["max_levels"])
    osm_lv, d4 = hz.sanitize(osm_lv, hcfg["max_levels"])
    outliers = dict(overture_height=d1, osm_height=d2, overture_levels=d3, osm_levels=d4,
                    max_height_m=hcfg["max_height_m"], max_levels=hcfg["max_levels"])
    pair_h = np.where(np.isfinite(ov_h), ov_h, osm_h)
    pair_l = np.where(np.isfinite(ov_nf), ov_nf, osm_lv)
    mpl, n_pairs, mpl_src = hz.fit_m_per_level(pair_h, pair_l, hcfg["m_per_level"], hcfg["min_pairs_for_level_fit"])
    feat_h, feat_src = hz.assign_tagged(ov_h, ov_nf, osm_h, osm_lv, mpl)

    # 4. explode + local metres + simplify + overlap dedupe
    polys_ll, parent = explode(g_ll)
    polys = to_local(polys_ll, frame)
    area = shapely.area(polys)
    perim = shapely.length(shapely.get_exterior_ring(polys))
    simp = shapely.simplify(polys, cfg["simplify_m"], preserve_topology=True)
    good = np.array([p.geom_type == "Polygon" and not p.is_empty for p in simp])
    simp = np.where(good, simp, polys)
    simp = np.array([orient(p, 1.0) for p in simp], dtype=object)
    drop = overlap_duplicates(simp, feat_src[parent] >= 0)
    n_overlap_dropped = int(drop.size)
    if n_overlap_dropped:
        k = np.ones(len(simp), bool)
        k[drop] = False
        polys_ll, parent, polys, area, perim, simp = polys_ll[k], parent[k], polys[k], area[k], perim[k], simp[k]
    stage["read_join_prep_secs"] = round(time.time() - t, 2)

    # footprints over a missing DEM tile would sit on a 0 m hole (B3)
    cen_ll = shapely.centroid(polys_ll)
    clon, clat = shapely.get_x(cen_ll), shapely.get_y(cen_ll)
    over_missing = 0
    for mt in missing_tiles:
        la, lo = _tile_key(mt)
        over_missing += int(((np.floor(clat) == la) & (np.floor(clon) == lo)).sum())
    if missing_tiles:
        log(f"WARNING missing DEM tiles {missing_tiles}: {over_missing} footprints sit on them (ground = 0 m there)")

    # 5. ground correction
    t = time.time()
    gc = cfg["ground"]
    dem = tr.load_dem([dem_d / f for f in meta["dem"]["files"]], cfg["bbox"], cfg["dem"]["pad_deg"], gc.get("void_interp_max_px", 400))
    invalid = tr.water_mask(dem.z, dem.void, gc.get("water_max_m", 0.0))
    coastal_px = tr.near_water(invalid, gc["window_px"])
    cov = tr.footprint_coverage(list(polys_ll), dem.transform, dem.shape)
    px_lon, px_lat, gidx = ground_points(simp, frame)
    raw_b = group_median(tr.sample_bilinear(dem.z, dem.transform, px_lon, px_lat), gidx, len(simp))
    if gc["mode"] == "none":
        G, mask = dem.z, np.zeros(dem.shape, bool)
    else:
        G, mask = tr.ground_correct(dem.z, cov, gc["percentile"], gc["window_px"], gc["coverage_threshold"], invalid=invalid)
    ground_b = group_median(tr.sample_bilinear(G, dem.transform, px_lon, px_lat), gidx, len(simp))
    diff = raw_b - ground_b
    coastal_b = group_median(tr.sample_bilinear(coastal_px.astype("float32"), dem.transform, px_lon, px_lat), gidx, len(simp)) > 0
    sens = {}
    for p in gc["sensitivity_percentiles"]:
        Gp, _ = tr.ground_correct(dem.z, cov, p, gc["window_px"], gc["coverage_threshold"], invalid=invalid)
        sens[str(p)] = dist(raw_b - group_median(tr.sample_bilinear(Gp, dem.transform, px_lon, px_lat), gidx, len(simp)))["p50"]
    ground_report = dict(
        method="low-percentile of the DSM in a window, applied only on built-up DEM pixels; water/void pixels are excluded from the "
               "window; building base = median of that surface under the footprint (vertices + representative point)",
        mode=gc["mode"], percentile=gc["percentile"], window_px=gc["window_px"], coverage_threshold=gc["coverage_threshold"],
        water_max_m=gc.get("water_max_m", 0.0),
        dem_pixels=int(dem.z.size), built_up_pixels=int(mask.sum()), built_up_share=float(mask.mean()),
        water_or_void_pixels=int(invalid.sum()), water_or_void_share=float(invalid.mean()),
        dem_nodata_set_to_zero_px=dem.nodata_filled, dem_nodata_interpolated_px=dem.nodata_interpolated,
        dem_nodata_filled_px=dem.nodata_filled + dem.nodata_interpolated,
        dsm_minus_ground_at_buildings_m=dist(diff),
        coastal_buildings=int(coastal_b.sum()),
        dsm_minus_ground_coastal_buildings_m=dist(diff[coastal_b]) if coastal_b.any() else None,
        dsm_minus_ground_inland_buildings_m=dist(diff[~coastal_b]) if (~coastal_b).any() else None,
        share_buildings_lowered_over_1m=float((diff > 1).mean()), share_buildings_lowered_over_3m=float((diff > 3).mean()),
        median_shift_m_by_percentile=sens,
        raw_dsm_at_buildings_m=dist(raw_b), corrected_ground_at_buildings_m=dist(ground_b),
        validated_against_dtm=False,
        flood_use_gate="NOT validated against a DTM or survey benchmarks: do not present flood depths from this ground as accurate",
        caveat="No ground-truth DTM in the pipeline: this measures how much the correction moves the surface, not its accuracy. "
               "At 30 m a pixel mixes roofs, trees and ground; a low percentile reduces the bias, it is not a bare-earth DTM.")
    stage["dem_ground_secs"] = round(time.time() - t, 2)

    # 6. height estimation
    t = time.time()
    h_poly, s_poly = feat_h[parent], feat_src[parent]
    tagged = s_poly >= 0
    model, clip, hrep = hz.select_estimator(area[tagged], perim[tagged], h_poly[tagged], area[~tagged], hcfg)
    est, n_clipped = hz.estimate(model, area, perim, clip)
    H = np.where(tagged, h_poly, est)
    S = np.where(tagged, s_poly, hz.SRC_ESTIMATED).astype(np.uint8)
    rcfg, raster_rep, raster_meta = hcfg["raster"], None, None
    if rcfg["enabled"] and rcfg["mode"] != "never":
        raster_meta = rh.fetch_heights(cfg, cache / "open_buildings_heights.tif", offline=offline)
        rast_h, _ = rh.footprint_heights(cache / "open_buildings_heights.tif", polys_ll, rcfg["min_cells"], rcfg["min_share"])
        base, _ = hz.estimate(model, area[tagged], perim[tagged], clip)
        use, raster_rep = hz.check_raster(rast_h[tagged], h_poly[tagged], base, rcfg)
        have = np.isfinite(rast_h)
        raster_rep.update(footprints_with_raster_height=int(have.sum()), untagged_with_raster_height=int((have & ~tagged).sum()),
                          untagged_total=int((~tagged).sum()), raster_height_m_untagged=dist(rast_h[have & ~tagged]) if (have & ~tagged).any() else None)
        if use:
            take = have & ~tagged
            H = np.where(take, np.clip(rast_h, clip[0], hcfg["max_height_m"]), H)
            S = np.where(take, hz.SRC_SATELLITE_ML, S).astype(np.uint8)
            raster_rep["applied_to"] = int(take.sum())
        log(f"satellite-ML heights: {raster_rep['reason']} (used={use})")
    hrep["raster_heights"] = raster_rep
    hdm = np.rint(H * 10).astype(np.int64)
    n_over = int((hdm > 65535).sum())
    if n_over:
        raise OverflowError(f"{n_over} heights exceed 6553.5 m (uint16 dm); refusing to clamp silently")
    hdm = np.maximum(hdm, 1)
    hrep.update(m_per_level=mpl, m_per_level_source=mpl_src, level_height_pairs=n_pairs, estimates_clipped=n_clipped,
                tag_outliers_dropped=outliers,
                tagged_median_footprint_m2=float(np.median(area[tagged])) if tagged.any() else None,
                untagged_median_footprint_m2=float(np.median(area[~tagged])) if (~tagged).any() else None,
                heights_clamped_to_uint16=0,
                estimated_height_m=dist(est[~tagged]) if (~tagged).any() else None,
                caveat="Heights of untagged buildings are ESTIMATES (height_source=estimated). Tagged buildings are few and skew to larger "
                       "towers, so a model fitted on them would paint every hut as a tower; when it shows no held-out skill a footprint-class "
                       "prior is used instead (see estimate_mode). No ground truth exists for the untagged buildings.")
    stage["heights_secs"] = round(time.time() - t, 2)

    # 7. chunks
    t = time.time()
    cen = shapely.centroid(simp)
    cxs = np.clip(np.floor(shapely.get_x(cen) / CH).astype(int), 0, nx - 1)
    cys = np.clip(np.floor(shapely.get_y(cen) / CH).astype(int), 0, ny - 1)
    gdm = np.rint(ground_b * 10).astype(np.int64)
    groups = {}
    for i in range(len(simp)):
        groups.setdefault((int(cxs[i]), int(cys[i])), []).append(i)
    b_chunks, tot_raw, tot_br = [], 0, 0
    n_written = n_dropped = n_rings = n_holes = n_verts = 0
    src_counts = np.zeros(len(ch.SOURCE_ENUM), int)
    for (cx, cy), idxs in sorted(groups.items()):
        origin = (cx * CH, cy * CH)
        bl, hh, gg, ss = [], [], [], []
        for i in idxs:
            p = simp[i]
            rings = ch.quantize_rings([np.asarray(p.exterior.coords)[:-1]] + [np.asarray(r.coords)[:-1] for r in p.interiors], origin)
            if len(rings[0]) < 3:
                n_dropped += 1
                continue
            rings = [rings[0]] + [r for r in rings[1:] if len(r) >= 3]
            bl.append(rings)
            hh.append(hdm[i]); gg.append(gdm[i]); ss.append(S[i])
            src_counts[S[i]] += 1
            n_rings += len(rings); n_holes += len(rings) - 1; n_verts += sum(len(r) for r in rings)
        if not bl:
            continue
        e = _write_tile(out, f"buildings/{cx}_{cy}", ch.encode_buildings(cx, cy, CH, hh, gg, ss, bl))
        tot_raw += e["bytes_raw"]; tot_br += e["bytes_br"]; n_written += len(bl)
        b_chunks.append(dict(cx=cx, cy=cy, n=len(bl), rings=sum(len(b) for b in bl), verts=sum(len(r) for b in bl for r in b), **e))
    stage["chunks_secs"] = round(time.time() - t, 2)

    # 8. terrain tiles
    t = time.time()
    N = cfg["terrain"]["grid_n"]
    t_chunks, t_raw, t_br = [], 0, 0
    H_, W_ = dem.shape
    d_left, d_top = dem.transform.c, dem.transform.f
    d_right, d_bottom = d_left + dem.transform.a * W_, d_top + dem.transform.e * H_
    tol = abs(dem.transform.a)
    for cy in range(ny):
        for cx in range(nx):
            lon, lat = tr.terrain_tile_samples(frame, cx, cy, CH, N)
            if lon.min() < d_left - tol or lon.max() > d_right + tol or lat.min() < d_bottom - tol or lat.max() > d_top + tol:
                raise RuntimeError(f"terrain tile {cx}_{cy} samples fall outside the padded DEM; increase dem.pad_deg (would clamp silently)")
            elev = np.rint(tr.sample_bilinear(G, dem.transform, lon, lat) * 10)
            e = _write_tile(out, f"terrain/{cx}_{cy}", tr.encode_terrain(cx, cy, elev))
            t_raw += e["bytes_raw"]; t_br += e["bytes_br"]
            t_chunks.append(dict(cx=cx, cy=cy, **e))
    stage["terrain_secs"] = round(time.time() - t, 2)

    # 8b. ground map + trees (viewer scenery)
    t = time.time()
    lm_rep, lm_meta = None, None
    if cfg["landmap"]["enabled"]:
        lm_meta = lm.fetch_layers(cfg, cache / "layers", offline=offline)
        gimg, gtrees, lm_rep = lm.build_ground(cfg, cache / "layers", frame, float(cfg["landmap"]["px_m"]), int(cfg["landmap"]["seed"]))
        lm.write_png(out / "ground.png", gimg)
        (out / "trees.bin").write_bytes(gtrees.tobytes())
        lm_rep.update(file="ground.png", png_bytes=(out / "ground.png").stat().st_size, trees_file="trees.bin", tree_floats_per_tree=4,
                      layers_release=lm_meta["release"], layer_rows=lm_meta["rows"])
    stage["landmap_secs"] = round(time.time() - t, 2)

    # 9. manifest + results
    sde = os.environ.get("SOURCE_DATE_EPOCH")
    if sde and sde.isdigit():
        now = datetime.datetime.fromtimestamp(int(sde), datetime.timezone.utc).isoformat(timespec="seconds")
    else:
        now = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    shares = {k: float(src_counts[v] / max(n_written, 1)) for k, v in ch.SOURCE_ENUM.items()}
    counts = {k: int(src_counts[v]) for k, v in ch.SOURCE_ENUM.items()}
    ds_counts = {str(k): int(v) for k, v in zip(*np.unique(dsname, return_counts=True))}
    att = cfg["attribution"]
    auth = dict(cfg["overture"].get("source_licences") or {})
    src_lic = {d: auth.get(d) or "/".join(declared) for d, declared in sorted(lic.items())}
    pinned = _osm_pinned(meta["osm"], cfg["osm"].get("date"))
    pins = dict(overture=cfg["overture"]["release"], osm=meta["osm"].get("osm_base_timestamp") or cfg["osm"].get("date"),
                osm_requested_date=cfg["osm"].get("date"), osm_pinned=pinned,
                dem=cfg["dem"]["product"] + " tiles " + ", ".join(meta["dem"]["files"]),
                dem_accessed=cfg["dem"].get("accessed") or now[:10],
                sha256=dict(overture_parquet=meta["overture"].get("sha256"), osm_json=meta["osm"].get("sha256"), dem=meta["dem"]["sha256"]))
    sources = [
        dict(id="overture", name="Overture Maps Foundation buildings",
             licence="ODbL-1.0 theme; sub-sources: " + "; ".join(f"{k}: {v}" for k, v in src_lic.items()),
             source_licences=src_lic,
             licences_declared_in_data={k: v for k, v in sorted(lic.items())},
             licence_note="source_licences follow https://docs.overturemaps.org/attribution/; licences_declared_in_data is the raw "
                          "`license` field of the downloaded parquet, which can disagree",
             attribution=att["buildings"], url="https://docs.overturemaps.org/attribution/", pin=cfg["overture"]["release"],
             footprint_dataset_counts=ds_counts, footprint_dataset_membership_counts=dict(sorted(ds_member.items())),
             sha256=meta["overture"].get("sha256")),
        dict(id="osm", name="OpenStreetMap height/levels tags", licence="ODbL-1.0", attribution="© OpenStreetMap contributors",
             url="https://www.openstreetmap.org/copyright", pin=pins["osm"], pinned_to_requested_date=pinned, sha256=meta["osm"].get("sha256")),
        *([dict(id="open-buildings-temporal", name="Google Open Buildings 2.5D Temporal (building height)", licence=raster_meta["licence"],
                attribution="Building heights (where marked satellite_ml): Google Open Buildings 2.5D Temporal Dataset, Sentinel-2 based ML estimates",
                url=raster_meta["url"], pin=f"v1 {raster_meta['year']}", used=bool(raster_rep and raster_rep.get("used")), sha256=raster_meta["sha256"])]
          if raster_meta else []),
        dict(id="copernicus-dem", name="Copernicus DEM GLO-30", licence="Copernicus free licence (modification notice required)",
             attribution=att["terrain"], url="https://doi.org/10.5270/ESA-c5d3d65", pin=pins["dem"], sha256=meta["dem"]["sha256"],
             missing_tiles=missing_tiles, footprints_over_missing_tiles=over_missing),
    ]
    manifest = dict(
        schema="citytwin-manifest/1", name=name, title=cfg.get("title", name), build_date=now, bbox=cfg["bbox"],
        projection=dict(type="local-equirectangular", origin_lonlat=[frame.west, frame.south], m_per_deg=[frame.mx, frame.my],
                        axes="X east, Y north, Z up (metres)", vertical_datum="EGM2008 (Copernicus DEM)"),
        chunk_m=CH, grid=dict(nx=nx, ny=ny),
        buildings=dict(format="CTB2", unit_m=0.1, count=n_written, height_source_enum=ch.SOURCE_ENUM, height_source_counts=counts,
                       height_source_shares=shares, bbox_rule=cfg["bbox_rule"], chunks=b_chunks),
        terrain=dict(format="CTT1", grid_n=N, unit_m=0.1, chunks=t_chunks), groundmap=lm_rep,
        height_model=hrep, ground_correction=ground_report, sources=sources,
        attribution=dict(buildings=att["buildings"], terrain=att["terrain"], ui=att["ui"]),
        licence=dict(code="MIT", building_tiles="ODbL-1.0 (derived database; share-alike, our reading, not legal advice)",
                     building_tiles_url="https://opendatacommons.org/licenses/odbl/1-0/", notice_file="NOTICE.txt",
                     terrain_tiles="Copernicus WorldDEM-30 licence (License-COPDEM-30, Art. 4: distribution and modification allowed with notices; not ODbL); keep terrain files separate from building files. " + COPDEM_LIABILITY + ". Anyone who redistributes these terrain tiles must keep the source notice and this sentence, and bind later recipients to the same."),
        release_pins=pins)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    (out / "NOTICE.txt").write_text(
        f"{cfg.get('title', name)} tiles, built {now}\n\nBuildings (buildings/*): {att['buildings']}\n"
        "Derived database under the ODbL 1.0: https://opendatacommons.org/licenses/odbl/1-0/ (see LICENSE-DATA).\n"
        "Overture sub-source licences: " + "; ".join(f"{k}: {v}" for k, v in src_lic.items()) + "\n"
        "Details: https://docs.overturemaps.org/attribution/\n\n" + f"Terrain (terrain/*): {att['terrain']}\n\n" + COPDEM_LIABILITY + "\nRedistributors of the terrain tiles must keep this notice (Copernicus licence, Art. 6).\n", encoding="utf-8")
    (out / "LICENSE-DATA").write_text(
        "The building tiles in this directory are a Produced Work / derived database of OpenStreetMap and Overture Maps data\n"
        "made available under the Open Database License (ODbL) 1.0.\nFull text: https://opendatacommons.org/licenses/odbl/1-0/\n"
        "Terrain tiles are NOT under the ODbL; see NOTICE.txt.\n", encoding="utf-8")
    total_secs = round(time.time() - T0, 2)
    results = dict(
        name=name, date=now, hardware=None if sde else hardware(), config_bbox=cfg["bbox"], chunk_m=CH, grid=[nx, ny], build_secs_total=total_secs,
        stage_secs=stage, release_pins=pins,
        counts=dict(overture_features_fetched=n_fetched, overture_features_kept=n_feat, bbox_rule=cfg["bbox_rule"],
                    underground_dropped=n_underground, features_with_parts=n_parts, features_with_min_height=n_raised,
                    polygons_after_explode=len(simp) + n_overlap_dropped, overlap_duplicates_dropped=n_overlap_dropped,
                    buildings_written=n_written, dropped_degenerate=n_dropped,
                    rings=n_rings, hole_rings=n_holes, buildings_with_holes=int(sum(1 for p in simp if len(p.interiors))), vertices=n_verts,
                    building_chunks=len(b_chunks), terrain_chunks=len(t_chunks),
                    osm_tagged_elements=len(osm), osm_tagged_unusable_geometry=osm_skipped, osm_tagged_matched_to_overture=osm_matched,
                    overture_height_present=int(np.isfinite(ov_h).sum()), overture_num_floors_present=int(np.isfinite(ov_nf).sum()),
                    overture_footprint_dataset_counts=ds_counts, tag_outliers_dropped=outliers),
        height_source_counts=counts, height_source_shares=shares,
        height_calibration=hrep, ground_correction=ground_report,
        bytes=dict(buildings_raw=tot_raw, buildings_brotli=tot_br, terrain_raw=t_raw, terrain_brotli=t_br,
                   buildings_brotli_per_building=tot_br / max(n_written, 1), manifest=(out / "manifest.json").stat().st_size,
                   overture_parquet=ov_p.stat().st_size, osm_json=osm_p.stat().st_size, dem_tifs=meta["dem"]["bytes"]),
        fetch=meta)
    # swap the finished build into place (rename; if the directory is locked, e.g. by a dev server or a sync client, replace in place)
    old = final.with_name(name + ".old")
    if old.exists():
        shutil.rmtree(old, ignore_errors=True)
    try:
        if final.exists():
            final.rename(old)
        out.rename(final)
        shutil.rmtree(old, ignore_errors=True)
    except OSError:
        if old.exists() and not final.exists():
            old.rename(final)
        for sub in final.iterdir() if final.exists() else []:
            shutil.rmtree(sub) if sub.is_dir() else sub.unlink()
        shutil.copytree(out, final, dirs_exist_ok=True)
        shutil.rmtree(out, ignore_errors=True)
    Path(results_dir).mkdir(parents=True, exist_ok=True)
    rp = Path(results_dir) / f"pipeline_{name}.json"
    rp.write_text(json.dumps(results, indent=2, default=float), encoding="utf-8")
    log("done in", total_secs, "s ->", final, rp)
    return manifest, results
