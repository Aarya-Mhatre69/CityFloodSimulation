"""OSM tag parsing, per-building height assignment, calibrated height estimation with held-out error."""
from __future__ import annotations

import math
import re

import numpy as np

SRC_OSM_HEIGHT, SRC_OSM_LEVELS, SRC_OVERTURE, SRC_ESTIMATED, SRC_SATELLITE_ML = 0, 1, 2, 3, 4
FT = 0.3048
# thousands-separated ("1,200", "1,234.5") or plain with decimal point/comma ("12", "12.5", "12,5")
_NUM = re.compile(r"[-+]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)")
_FTIN = re.compile(r"^(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(\d+(?:\.\d+)?)\s*(?:\"|in|inch|inches)?$")
_M_UNITS = ("", "m", "meter", "meters", "metre", "metres")
_FT_UNITS = ("ft", "feet", "foot", "'")


def _num(txt):
    return float(txt.replace(",", ".")) if re.fullmatch(r"[-+]?\d+,\d{1,2}|[-+]?\d+,\d{4,}", txt) else float(txt.replace(",", ""))


def parse_height(v):
    """OSM height tag -> metres. Accepts '12', '12.5 m', '12,5', '1,200 ft', '40 ft', "40'", "12'6\"", '12;15' (first value).
    Unknown units ('10 floors', '5 stories') return None rather than being read as metres. None if unusable/<=0."""
    if v is None:
        return None
    s = str(v).split(";")[0].strip().lower()
    mi = _FTIN.match(s)
    if mi:
        x = (float(mi.group(1)) * 12 + float(mi.group(2))) * 0.0254
        return x if x > 0 else None
    m = _NUM.match(s)
    if not m:
        return None
    x = _num(m.group(0))
    rest = s[m.end():].strip().rstrip(".")
    if rest in _FT_UNITS:
        x *= FT
    elif rest not in _M_UNITS:
        return None
    return x if math.isfinite(x) and x > 0 else None


def parse_levels(v):
    if v is None:
        return None
    s = str(v).split(";")[0].strip()
    m = _NUM.fullmatch(s)
    if not m:
        return None
    x = _num(m.group(0))
    return x if math.isfinite(x) and x > 0 else None


def sanitize(values, max_value):
    """NaN-out implausible values (> max_value); returns (cleaned copy, number dropped). Outliers are reported, not clipped."""
    a = np.array(values, float)
    bad = np.isfinite(a) & (a > max_value)
    a[bad] = np.nan
    return a, int(bad.sum())


def fit_m_per_level(h, lv, default, min_pairs):
    """Median(h/levels) over buildings with both tags if enough pairs, else the configured default."""
    h, lv = np.asarray(h, float), np.asarray(lv, float)
    ok = np.isfinite(h) & np.isfinite(lv) & (lv > 0)
    n = int(ok.sum())
    if n >= min_pairs:
        return float(np.median(h[ok] / lv[ok])), n, "fitted"
    return float(default), n, "config_default"


def assign_tagged(ov_h, ov_lv, osm_h, osm_lv, m_per_level):
    """Per building: (height or nan, source code or -1). Priority: Overture height > OSM height > OSM levels > Overture num_floors."""
    n = len(ov_h)
    H = np.full(n, np.nan)
    S = np.full(n, -1, np.int8)
    for i in range(n):
        if np.isfinite(ov_h[i]) and ov_h[i] > 0:
            H[i], S[i] = ov_h[i], SRC_OVERTURE
        elif np.isfinite(osm_h[i]):
            H[i], S[i] = osm_h[i], SRC_OSM_HEIGHT
        elif np.isfinite(osm_lv[i]):
            H[i], S[i] = osm_lv[i] * m_per_level, SRC_OSM_LEVELS
        elif np.isfinite(ov_lv[i]) and ov_lv[i] > 0:
            H[i], S[i] = ov_lv[i] * m_per_level, SRC_OVERTURE
    return H, S


def features(area, perimeter):
    area = np.asarray(area, float)
    per = np.asarray(perimeter, float)
    la = np.log(np.maximum(area, 1.0))
    comp = np.clip(4 * math.pi * area / np.maximum(per, 1e-6) ** 2, 0, 1)
    return la, comp


def _design(kind, la, comp):
    cols = [np.ones_like(la)]
    if kind in ("ln_area", "ln_area_compactness"):
        cols.append(la)
    if kind == "ln_area_compactness":
        cols.append(comp)
    return np.stack(cols, 1)


MODELS = ("constant_median", "ln_area", "ln_area_compactness")


def _fit(kind, la, comp, h):
    if kind == "constant_median":
        return {"kind": kind, "value": float(np.median(h))}
    X = _design(kind, la, comp)
    beta, *_ = np.linalg.lstsq(X, np.log(h), rcond=None)
    return {"kind": kind, "beta": beta.tolist()}


def _predict(model, la, comp, lo, hi):
    if model["kind"] == "constant_median":
        p = np.full_like(la, model["value"], dtype=float)
    else:
        p = np.exp(np.clip(_design(model["kind"], la, comp) @ np.array(model["beta"]), -30, 30))
    return np.clip(p, lo, hi)


def _metrics(err):
    err = np.asarray(err)
    return dict(mae_m=float(np.mean(np.abs(err))), rmse_m=float(np.sqrt(np.mean(err ** 2))),
                median_abs_err_m=float(np.median(np.abs(err))), bias_m=float(np.mean(err)))


def _cv(kind, la, comp, h, lo, hi, folds, repeats, seed):
    n = len(h)
    folds = max(2, min(folds, n))
    runs = []
    for r in range(repeats):
        rng = np.random.default_rng(seed + r)
        idx = rng.permutation(n)
        oof = np.empty(n)
        for f in range(folds):
            te = idx[f::folds]
            tr = np.setdiff1d(idx, te)
            m = _fit(kind, la[tr], comp[tr], h[tr])
            oof[te] = _predict(m, la[te], comp[te], lo, hi)
        runs.append(_metrics(oof - h))
    return {k: float(np.mean([x[k] for x in runs])) for k in runs[0]}


def calibrate(area, perimeter, h_tagged, cfg):
    """Fit candidate models on tagged buildings; select by repeated k-fold held-out MAE; return (model, report).
    Estimates are clipped to [min_estimate_m, p99 tagged height] (explicit and reported, never applied to tagged heights)."""
    la, comp = features(area, perimeter)
    h = np.asarray(h_tagged, float)
    n = len(h)
    rep = {"n_tagged": n, "min_tagged": cfg["min_tagged"], "cv": {"folds": cfg["cv_folds"], "repeats": cfg["cv_repeats"], "seed": cfg["seed"],
           "note": "random k-fold out-of-fold error on tagged buildings (no spatial blocking: tagged buildings cluster, so this is optimistic)"}}
    lo = float(cfg["min_estimate_m"])
    if n < cfg["min_tagged"]:
        hi = float(max(cfg["fallback_height_m"], lo))
        model = {"kind": "constant_fallback", "value": float(cfg["fallback_height_m"])}
        rep.update(selected="constant_fallback", calibrated=False,
                   reason=f"only {n} tagged buildings (< min_tagged {cfg['min_tagged']}); config fallback_height_m used, NOT a fit",
                   estimate_clip_m=[lo, hi])
        return model, (lo, hi), rep
    hi = float(np.percentile(h, 99))  # p99, not max: one typo'd tag must not become the clip for every estimate
    cand = {k: _cv(k, la, comp, h, lo, hi, cfg["cv_folds"], cfg["cv_repeats"], cfg["seed"]) for k in MODELS}
    # The tagged sample is a biased subsample (towers), so a constant would be applied unchanged to very different small buildings.
    # By default only footprint-dependent models are eligible; the constant is always reported as the baseline.
    pool = [k for k in MODELS if k != "constant_median"] if cfg.get("prefer_area_model", True) else list(MODELS)
    best = min(pool, key=lambda k: cand[k]["mae_m"])
    model = _fit(best, la, comp, h)
    base = cand["constant_median"]
    rep.update(selected=best, calibrated=True, candidates_cv=cand, baseline_constant_median_cv=base,
               held_out=cand[best], improvement_vs_constant_mae_m=base["mae_m"] - cand[best]["mae_m"],
               shows_skill_vs_constant=bool(cand[best]["mae_m"] < base["mae_m"]),
               model=model, estimate_clip_m=[lo, hi],
               tagged_height_m=dict(min=float(h.min()), median=float(np.median(h)), max=float(h.max())))
    return model, (lo, hi), rep


def prior_height(model, area):
    """Footprint-class prior: first class whose max_area_m2 >= area (last class has no bound)."""
    area = np.asarray(area, float)
    out = np.full(area.shape, float(model["classes"][-1]["height_m"]))
    for c in reversed(model["classes"][:-1]):
        out = np.where(area <= c["max_area_m2"], float(c["height_m"]), out)
    return out


def estimate(model, area, perimeter, clip):
    la, comp = features(area, perimeter)
    if model["kind"] == "constant_fallback":
        raw = np.full(len(la), model["value"])
    elif model["kind"] == "prior_classes":
        raw = prior_height(model, area)
    else:
        raw = _predict(model, la, comp, -np.inf, np.inf)
    lo, hi = clip
    return np.clip(raw, lo, hi), int(np.sum((raw < lo) | (raw > hi)))


def select_estimator(area_t, per_t, h_t, area_u, cfg):
    """Choose how untagged buildings get a height and say why (A4).

    The fitted area model is used only if (a) it beats a constant median in repeated k-fold held-out MAE and (b) the tagged
    sample is not much larger than the untagged population (towers are tagged, huts are not, so extrapolating is unsafe).
    Otherwise a documented footprint-class prior is used; every such height keeps source=estimated in the chunks, and
    the manifest says which estimator ran. Held-out error of every candidate on the tagged set is reported, with the caveat
    that the tagged set is not representative of the untagged one.
    """
    fit_model, fit_clip, rep = calibrate(area_t, per_t, h_t, cfg)
    want = cfg.get("estimate", "auto")
    lo = float(cfg["min_estimate_m"])
    classes = cfg["prior"]
    ht = np.asarray(h_t, float)
    prior_model = {"kind": "prior_classes", "classes": classes}
    pe = prior_height(prior_model, area_t) if len(ht) else np.array([])
    cm = float(np.median(ht)) if len(ht) else float("nan")
    ratio = (float(np.median(area_t)) / float(np.median(area_u))) if len(area_t) and len(area_u) else None
    fit_ok = bool(rep.get("calibrated"))
    skill = bool(rep.get("shows_skill_vs_constant")) if fit_ok else False
    ratio_ok = ratio is None or ratio <= float(cfg.get("max_footprint_ratio", 3.0))
    if want == "flat":
        used, why = "flat", "heights.estimate=flat"
    elif want == "prior":
        used, why = "prior", "heights.estimate=prior"
    elif want == "fit":
        used, why = ("fit", "heights.estimate=fit (forced)") if fit_ok else ("flat", "fit requested but too few tagged buildings")
    elif fit_ok and skill and ratio_ok:
        used, why = "fit", "fit shows held-out skill vs constant and tagged/untagged footprints are comparable"
    else:
        bits = []
        if not fit_ok:
            bits.append(f"only {rep['n_tagged']} tagged buildings")
        elif not skill:
            bits.append("fitted model has no held-out skill vs a constant median")
        if not ratio_ok:
            bits.append(f"tagged median footprint is {ratio:.1f}x the untagged one (limit {cfg.get('max_footprint_ratio', 3.0)}x)")
        used, why = "prior", "; ".join(bits)
    hi_flat = float(max(cfg["fallback_height_m"], lo))
    if used == "fit":
        model, clip = fit_model, fit_clip
    elif used == "prior":
        model, clip = prior_model, (lo, float(max(c["height_m"] for c in classes)))
    else:
        model, clip = {"kind": "constant_fallback", "value": float(cfg["fallback_height_m"])}, (lo, hi_flat)
    rep["fit_calibrated"] = fit_ok
    rep["fit_selected"] = rep.get("selected")
    rep["calibrated"] = used == "fit"
    rep["selected"] = {"fit": rep.get("selected"), "prior": "prior_by_footprint_class", "flat": "constant_fallback"}[used]
    rep["estimate_clip_m"] = [clip[0], clip[1]]
    rep["estimate_mode"] = dict(requested=want, used=used, reason=why, tagged_to_untagged_median_footprint_ratio=ratio,
                                shows_skill_vs_constant=skill if fit_ok else None)
    rep["prior_classes"] = classes
    flat_err = np.full(len(ht), float(cfg["fallback_height_m"]))
    rep["heldout_on_tagged"] = dict(
        note="tagged buildings are a biased sample (mostly towers): these errors say the estimators cannot recover tower heights, "
             "which is expected; they are NOT the error on the untagged huts. No ground truth exists for those.",
        fit_cv_mae_m=rep.get("held_out", {}).get("mae_m"),
        constant_median_cv_mae_m=rep.get("baseline_constant_median_cv", {}).get("mae_m"),
        prior_mae_m=float(np.mean(np.abs(pe - ht))) if len(ht) else None,
        flat_mae_m=float(np.mean(np.abs(flat_err - ht))) if len(ht) else None,
        tagged_median_m=cm)
    rep["model"] = model
    return model, clip, rep


def check_raster(raster_h, tagged_h, baseline_h, cfg):
    """Decide whether satellite-ML raster heights may replace estimates, judged on tagged buildings that also have a raster height.

    Used only if there are at least `min_validation` such buildings, the rank correlation with the tagged heights is at least
    `min_spearman`, and the raster's MAE beats `baseline_h` (the estimate it would replace) on the same buildings.
    mode "always" uses the raster regardless (the report still says how it did); "never" skips it. Returns (use, report).
    """
    from scipy.stats import spearmanr
    r, t, b = (np.asarray(x, float) for x in (raster_h, tagged_h, baseline_h))
    ok = np.isfinite(r) & np.isfinite(t)
    n = int(ok.sum())
    rep = dict(n_compared=n, min_validation=cfg["min_validation"], min_spearman=cfg["min_spearman"], mode=cfg["mode"],
               caveat="compared only on buildings that carry an OSM/Overture height tag, mostly towers: this is the only check available, "
                      "it is not representative of the small untagged buildings")
    if n:
        e = r[ok] - t[ok]
        rho = float(spearmanr(r[ok], t[ok]).statistic) if n >= 3 and np.ptp(r[ok]) > 0 else float("nan")
        rep.update(raster_mae_m=float(np.mean(np.abs(e))), raster_bias_m=float(np.mean(e)), spearman=rho,
                   baseline_mae_m=float(np.mean(np.abs(b[ok] - t[ok]))), tagged_median_m=float(np.median(t[ok])),
                   raster_median_m=float(np.median(r[ok])))
    if cfg["mode"] == "never":
        use, why = False, "heights.raster.mode=never"
    elif cfg["mode"] == "always":
        use, why = True, "heights.raster.mode=always (forced)"
    elif n < cfg["min_validation"]:
        use, why = False, f"only {n} tagged buildings have a raster height (< {cfg['min_validation']}): cannot validate"
    elif not (rep["spearman"] >= cfg["min_spearman"]):
        use, why = False, f"rank correlation {rep['spearman']:.2f} with tagged heights is below {cfg['min_spearman']}"
    elif not (rep["raster_mae_m"] < rep["baseline_mae_m"]):
        use, why = False, f"raster MAE {rep['raster_mae_m']:.1f} m is not better than the estimate's {rep['baseline_mae_m']:.1f} m"
    else:
        use, why = True, "raster shows skill against tagged heights"
    rep.update(used=use, reason=why)
    return use, rep
