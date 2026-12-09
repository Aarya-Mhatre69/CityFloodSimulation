"""City config (YAML). Everything city specific lives here; code has no hard-coded bbox."""
from __future__ import annotations

import copy
from pathlib import Path

import yaml

DEFAULTS = {
    "chunk_m": 1000,
    "bbox_rule": "centroid",
    "simplify_m": 0.3,
    "overture": {"theme": "buildings", "type": "building",
                 # Authoritative per-source licences from https://docs.overturemaps.org/attribution/ (the parquet `license`
                 # field is recorded separately in the manifest as `declared_in_data`; it disagrees for Google/Esri).
                 "source_licences": {"OpenStreetMap": "ODbL-1.0", "Microsoft ML Buildings": "ODbL-1.0",
                                     "Google Open Buildings": "CC-BY-4.0", "Esri Community Maps": "CC-BY-4.0"}},
    "osm": {
        "source": "overpass",
        "endpoint": "https://overpass-api.de/api/interpreter",
        "date": None,
        "require_pin": False,      # True: fail when Overpass answers with data newer than `date` (attic pin not honoured)
        "min_elements": 1,         # fail loudly if fewer tagged elements come back (0 disables the check)
        "user_agent": "citytwin (student project; https://github.com/Aarya-Mhatre69/CityFloodSimulation)",
    },
    "dem": {
        "product": "Copernicus GLO-30",
        "base_url": "https://copernicus-dem-30m.s3.amazonaws.com",
        "pad_deg": 0.02,
        "accessed": None,
        "user_agent": "citytwin-pipeline (open-data build script)", "sha256": {},
    },
    "ground": {"mode": "footprint_percentile", "percentile": 10, "window_px": 3, "coverage_threshold": 0.2,
               "sensitivity_percentiles": [5, 10, 25, 50],
               "water_max_m": 0.0,          # DEM pixels <= this are sea/creek/void: excluded from the ground percentile window
               "void_interp_max_px": 400},  # nodata voids up to this size (not touching the edge) are interpolated, larger = water
    "heights": {"m_per_level": 3.0, "min_tagged": 30, "cv_folds": 5, "cv_repeats": 5, "seed": 0,
                "min_estimate_m": 2.5, "prefer_area_model": True, "fallback_height_m": 6.0, "min_pairs_for_level_fit": 30,
                "max_height_m": 850.0, "max_levels": 200,
                # estimate: auto = fitted model only if it shows held-out skill vs a constant AND the tagged sample is
                # not much larger than the untagged one, else footprint-class prior; fit | prior | flat force a choice.
                "estimate": "auto", "max_footprint_ratio": 3.0,
                "prior": [{"max_area_m2": 60, "height_m": 3.5}, {"max_area_m2": 200, "height_m": 6.0}, {"height_m": 9.0}],
                # Google Open Buildings 2.5D Temporal heights (satellite ML) for untagged buildings; off unless a city config turns it on.
                # mode: auto = use only if it shows skill on tagged buildings | always | never
                "raster": {"enabled": False, "year": 2023, "block": 4, "mode": "auto", "min_validation": 20, "min_spearman": 0.3,
                           "min_cells": 2, "min_share": 0.3}},
    # Ground map (surface classes + roads) and trees for the viewer, from Overture base/transportation layers.
    "landmap": {"enabled": False, "px_m": 3.0, "seed": 0},
    "terrain": {"grid_n": 65},
}

REQUIRED = ["name", "bbox", "overture", "attribution"]


def _merge(base, over):
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config(path) -> dict:
    cfg = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    return validate(_merge(DEFAULTS, cfg))


def validate(cfg: dict) -> dict:
    for k in REQUIRED:
        if k not in cfg:
            raise ValueError(f"config missing '{k}'")
    if len(cfg["bbox"]) != 4:
        raise ValueError("bbox must be [west, south, east, north]")
    if not cfg["overture"].get("release"):
        raise ValueError("overture.release must be pinned (e.g. 2026-11-18.0)")
    if cfg["bbox_rule"] not in ("centroid", "intersect"):
        raise ValueError("bbox_rule must be 'centroid' or 'intersect'")
    w, s_, e, n = cfg["bbox"]
    if not (-180 <= w < e <= 180 and -85 <= s_ < n <= 85):
        raise ValueError("bbox must satisfy -180<=west<east<=180 and -85<=south<north<=85")
    if not 100 <= cfg["chunk_m"] <= 3000:
        raise ValueError("chunk_m must be in 100..3000 (int16 decimetre coordinates relative to the chunk origin)")
    if not 2 <= cfg["terrain"]["grid_n"] <= 1025:
        raise ValueError("terrain.grid_n must be in 2..1025")
    if not 0 <= cfg["simplify_m"] <= 5:
        raise ValueError("simplify_m must be in 0..5")
    if cfg["dem"]["pad_deg"] * 110000 < cfg["chunk_m"]:
        raise ValueError("dem.pad_deg must cover at least one chunk (pad_deg*110 km >= chunk_m)")
    h = cfg["heights"]
    if h["estimate"] not in ("auto", "fit", "prior", "flat"):
        raise ValueError("heights.estimate must be auto|fit|prior|flat")
    if not (0 < h["m_per_level"] <= 10 and 0 < h["min_estimate_m"] <= h["fallback_height_m"] <= h["max_height_m"]):
        raise ValueError("heights: need 0<m_per_level<=10 and 0<min_estimate_m<=fallback_height_m<=max_height_m")
    if h["max_height_m"] > 6553.5 or h["max_levels"] < 1 or h["cv_folds"] < 2 or h["cv_repeats"] < 1:
        raise ValueError("heights: max_height_m<=6553.5, max_levels>=1, cv_folds>=2, cv_repeats>=1")
    r = h["raster"]
    if r["mode"] not in ("auto", "always", "never") or r["block"] < 1 or r["min_validation"] < 3:
        raise ValueError("heights.raster: mode auto|always|never, block>=1, min_validation>=3")
    if not h["prior"] or h["prior"][-1].get("max_area_m2") is not None:
        raise ValueError("heights.prior must be a list of classes ending with one that has no max_area_m2")
    if cfg["osm"].get("user_agent", "").find("<placeholder>") >= 0:
        import sys
        print("[config] WARNING: osm.user_agent still has the placeholder contact; Overpass policy asks for a real one", file=sys.stderr)
    for k in ("buildings", "terrain", "ui"):
        if k not in cfg["attribution"]:
            raise ValueError(f"attribution.{k} required")
    return cfg
