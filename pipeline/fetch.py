"""Network fetchers (each cached on disk; a cached file is reused only if it still answers the current config).

Cache validity (B1): the `.meta.json` next to each download records what was requested (Overture release/bbox/type,
Overpass query text + endpoint) and the sha256 of the file. A mismatch refetches online and is an error with --offline.
DEM tiles keep a `.sha256` sidecar that is verified on every reuse.

Overture intersect rule: the Overture query returns every feature whose *bounding box overlaps* the query bbox
(`bbox.xmin < xmax and bbox.xmax > xmin ...`), i.e. INTERSECT semantics, so features straddling the edge come back whole.
build.py then applies `bbox_rule` (default 'centroid': keep a feature only if its centroid is inside the bbox) so two
adjacent city builds never double-count and no building is cut in half.
"""
from __future__ import annotations

import datetime
import hashlib
import json
import sys
import time
from pathlib import Path

import requests


def _log(*a):
    print("[fetch]", *a, file=sys.stderr, flush=True)


class StaleCacheError(RuntimeError):
    pass


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def _same_bbox(a, b):
    return a is not None and b is not None and len(a) == len(b) and all(abs(float(x) - float(y)) < 1e-9 for x, y in zip(a, b))


def overture_mismatch(cfg, meta: dict, path: Path | None = None) -> list:
    """Reasons a cached Overture file does not answer the current config (empty list = valid)."""
    ov, bad = cfg["overture"], []
    if meta.get("release") != ov["release"]:
        bad.append(f"release {meta.get('release')!r} != {ov['release']!r}")
    if not _same_bbox(meta.get("bbox"), cfg["bbox"]):
        bad.append(f"bbox {meta.get('bbox')} != {cfg['bbox']}")
    if meta.get("type") != ov["type"]:
        bad.append(f"type {meta.get('type')!r} != {ov['type']!r}")
    if path is not None and meta.get("sha256") and sha256_file(path) != meta["sha256"]:
        bad.append("sha256 of the parquet differs from the one recorded at download")
    return bad


def osm_mismatch(cfg, meta: dict, path: Path | None = None) -> list:
    bad = []
    if meta.get("query") != overpass_query(cfg):
        bad.append("Overpass query text (bbox / date pin / tags) differs")
    if meta.get("endpoint") != cfg["osm"]["endpoint"]:
        bad.append("endpoint differs")
    if path is not None and meta.get("sha256") and sha256_file(path) != meta["sha256"]:
        bad.append("sha256 of the OSM json differs from the one recorded at download")
    return bad


def read_cached(kind, cfg, dest: Path, offline=False):
    """Return the cache meta if the cached file matches cfg; None if absent or stale (stale + offline raises)."""
    meta_p = dest.with_suffix(".meta.json")
    if not (dest.exists() and meta_p.exists()):
        return None
    meta = json.loads(meta_p.read_text())
    bad = (overture_mismatch if kind == "overture" else osm_mismatch)(cfg, meta, dest)
    if bad:
        msg = f"{kind} cache {dest} is stale: " + "; ".join(bad)
        if offline:
            raise StaleCacheError(msg + " (--offline cannot refetch; delete it or fix the config)")
        _log(msg, "-> refetching")
        return None
    if not meta.get("sha256"):
        meta["sha256"] = sha256_file(dest)  # legacy cache written before hashes were recorded
    return meta


def fetch_overture(cfg, dest: Path) -> dict:
    meta_p = dest.with_suffix(".meta.json")
    cached = read_cached("overture", cfg, dest)
    if cached is not None:
        _log("overture cached", dest)
        return cached
    import pyarrow.parquet as pq
    import overturemaps.core as oc
    ov = cfg["overture"]
    t = time.time()
    reader = None
    for stac in (True, False):
        reader = oc.record_batch_reader(ov["type"], tuple(cfg["bbox"]), release=ov["release"], stac=stac)
        if reader is not None:
            break
    if reader is None:
        raise RuntimeError("Overture query returned no reader")
    dest.parent.mkdir(parents=True, exist_ok=True)
    rows = 0
    tmp = dest.with_suffix(".part")
    with pq.ParquetWriter(tmp, reader.schema) as w:
        for b in reader:
            w.write_batch(b)
            rows += b.num_rows
    tmp.replace(dest)
    meta = dict(source="overture", release=ov["release"], theme=ov["theme"], type=ov["type"], bbox=cfg["bbox"],
                rule="bbox-overlap (intersect) at fetch; centroid filter applied in build", rows=rows,
                sha256=sha256_file(dest), bytes=dest.stat().st_size, secs=round(time.time() - t, 2))
    meta_p.write_text(json.dumps(meta, indent=1))
    return meta


def overpass_query(cfg) -> str:
    w, s, e, n = cfg["bbox"]
    date = cfg["osm"].get("date")
    pin = f'[date:"{date}"]' if date else ""
    bb = f"({s},{w},{n},{e})"
    # only buildings that carry height or levels: a few hundred small elements, not the whole building layer
    body = "".join(f'{t}["building"]["{k}"]{bb};' for t in ("way", "relation") for k in ("height", "building:levels"))
    return f"[out:json][timeout:180]{pin};({body});out tags geom;"


def _parse_ts(v):
    try:
        d = datetime.datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        return None


def pin_matches(date, base):
    """True/False when the served OSM base timestamp is within a day of the requested date pin; None if either is missing/unparseable."""
    a, b = (_parse_ts(date) if date else None), (_parse_ts(base) if base else None)
    return None if a is None or b is None else abs((b - a).total_seconds()) <= 86400


def validate_overpass(js: dict, cfg) -> dict:
    """Overpass answers timeouts / out-of-memory with HTTP 200 + a 'remark' (B2). Never cache those. Returns pin info."""
    remark = str(js.get("remark") or "").lower()
    if "runtime error" in remark or "timed out" in remark or "out of memory" in remark:
        raise RuntimeError(f"Overpass reported a failure inside a 200 response: {js.get('remark')!r}")
    base = (js.get("osm3s") or {}).get("timestamp_osm_base")
    if not base:
        raise RuntimeError("Overpass response has no osm3s.timestamp_osm_base: not a complete answer")
    n = len(js.get("elements") or [])
    need = int(cfg["osm"].get("min_elements", 1))
    if n < need:
        raise RuntimeError(f"Overpass returned {n} elements (< osm.min_elements {need}); refusing to cache a probably-partial result")
    want = cfg["osm"].get("date")
    pinned = pin_matches(want, base)
    if pinned is False:
        msg = f"requested OSM date pin {want} but Overpass served data from {base}: the attic pin did not take effect"
        if cfg["osm"].get("require_pin"):
            raise RuntimeError(msg)
        _log("WARNING", msg)
    return dict(osm_pinned=pinned, osm_base_timestamp=base, elements=n)


def fetch_osm(cfg, dest: Path, retries=3) -> dict:
    meta_p = dest.with_suffix(".meta.json")
    cached = read_cached("osm", cfg, dest)
    if cached is not None:
        _log("osm cached", dest)
        return cached
    o = cfg["osm"]
    q = overpass_query(cfg)
    headers = {"User-Agent": o["user_agent"]}
    t = time.time()
    for attempt in range(retries):
        r = requests.post(o["endpoint"], data={"data": q}, headers=headers, timeout=240)  # one query, no parallelism
        if r.status_code in (429, 406, 502, 503, 504):
            _log("overpass busy", r.status_code, "waiting 30 s")
            time.sleep(30)
            continue
        r.raise_for_status()
        break
    else:
        raise RuntimeError("Overpass kept refusing; try again later or use a Geofabrik extract")
    js = r.json()
    info = validate_overpass(js, cfg)  # raises before anything is written
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".part")
    tmp.write_bytes(r.content)
    tmp.replace(dest)
    meta = dict(source="osm-overpass", endpoint=o["endpoint"], query=q, requested_date_pin=o.get("date"),
                osm_base_timestamp=info["osm_base_timestamp"], osm_pinned=info["osm_pinned"], elements=info["elements"],
                sha256=sha256_file(dest), bytes=len(r.content), secs=round(time.time() - t, 2), user_agent=o["user_agent"])
    meta_p.write_text(json.dumps(meta, indent=1))
    return meta


def fetch_dem(cfg, names, dest_dir: Path) -> dict:
    """Download (cached) DEM tiles. Only HTTP 404 means 'no tile (all ocean)'; 403 and everything else raise (B3).
    Each tile's sha256 is stored next to it on first download and verified on every reuse (and against dem.sha256 pins)."""
    base = cfg["dem"]["base_url"].rstrip("/")
    headers = {"User-Agent": cfg["dem"].get("user_agent") or "citytwin-pipeline"}
    pins = cfg["dem"].get("sha256") or {}
    dest_dir.mkdir(parents=True, exist_ok=True)
    files, missing, nbytes, t, sha = [], [], 0, time.time(), {}
    for name in names:
        p = dest_dir / f"{name}.tif"
        side = p.with_suffix(".sha256")
        if not p.exists():
            url = f"{base}/{name}/{name}.tif"
            _log("downloading", url)
            with requests.get(url, headers=headers, stream=True, timeout=120) as r:
                if r.status_code == 404:  # GLO-30 has no tile for all-ocean cells
                    missing.append(name)
                    continue
                r.raise_for_status()
                tmp = p.with_suffix(".part")
                with open(tmp, "wb") as f:
                    for chunk in r.iter_content(1 << 20):
                        f.write(chunk)
                tmp.replace(p)
            side.write_text(sha256_file(p))
        digest = sha256_file(p)
        want = pins.get(name) or pins.get(p.name) or (side.read_text().strip() if side.exists() else None)
        if want and want != digest:
            raise StaleCacheError(f"DEM tile {p.name} sha256 {digest[:12]} does not match the recorded {want[:12]}")
        if not side.exists():
            side.write_text(digest)
        sha[p.name] = digest
        files.append(p)
        nbytes += p.stat().st_size
    if not files:
        raise RuntimeError(f"no DEM tiles available for {names}")
    return dict(files=[p.name for p in files], missing_tiles=missing, bytes=nbytes, sha256=sha, secs=round(time.time() - t, 2))
