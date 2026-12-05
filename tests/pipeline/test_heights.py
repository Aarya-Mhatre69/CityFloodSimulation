import numpy as np

from pipeline import heights as hz

CFG = dict(m_per_level=3.0, min_tagged=30, cv_folds=5, cv_repeats=2, seed=0, min_estimate_m=2.5, fallback_height_m=6.0,
           min_pairs_for_level_fit=30)


def test_parse_height_and_levels():
    assert hz.parse_height("12") == 12
    assert hz.parse_height("12.5 m") == 12.5
    assert hz.parse_height("12,5") == 12.5
    assert abs(hz.parse_height("40 ft") - 12.192) < 1e-6
    assert hz.parse_height("12;15") == 12
    assert hz.parse_height("tall") is None and hz.parse_height("0") is None and hz.parse_height(None) is None
    assert hz.parse_levels("5") == 5 and hz.parse_levels("4;6") == 4 and hz.parse_levels("x") is None


def test_assign_priority_and_sources():
    n = np.nan
    H, S = hz.assign_tagged(np.array([20, n, n, n, n]), np.array([n, n, n, n, 4]), np.array([n, 30, n, n, n]), np.array([n, n, 5, n, n]), 3.0)
    assert H[:3].tolist() == [20, 30, 15] and np.isnan(H[3]) and H[4] == 12
    assert S.tolist() == [hz.SRC_OVERTURE, hz.SRC_OSM_HEIGHT, hz.SRC_OSM_LEVELS, -1, hz.SRC_OVERTURE]


def test_m_per_level_fit_needs_enough_pairs():
    assert hz.fit_m_per_level([6, 9], [2, 3], 3.2, 30) == (3.2, 2, "config_default")
    v, n, src = hz.fit_m_per_level(np.full(40, 7.0), np.full(40, 2.0), 3.0, 30)
    assert (v, n, src) == (3.5, 40, "fitted")


def test_calibration_recovers_signal_and_reports_heldout():
    rng = np.random.default_rng(1)
    area = rng.uniform(40, 2000, 200)
    per = 4 * np.sqrt(area)
    h = 2.0 * np.log(area) ** 1.5 * rng.lognormal(0, 0.05, 200)
    model, clip, rep = hz.calibrate(area, per, h, CFG)
    assert rep["calibrated"] and rep["selected"] in ("ln_area", "ln_area_compactness")
    assert rep["held_out"]["mae_m"] < rep["baseline_constant_median_cv"]["mae_m"] and rep["shows_skill_vs_constant"]
    est, nclip = hz.estimate(model, np.array([50.0, 1500.0]), np.array([28.0, 155.0]), clip)
    assert est[0] < est[1] and tuple(clip) == (2.5, float(np.percentile(h, 99)))


def test_too_few_tagged_uses_fallback_not_a_fit():
    model, clip, rep = hz.calibrate(np.array([100.0] * 5), np.array([40.0] * 5), np.array([9.0] * 5), CFG)
    assert rep["calibrated"] is False and model["value"] == 6.0


def test_estimates_clipped_and_counted_explicitly():
    model = {"kind": "ln_area", "beta": [0.0, 1.0]}  # h = area
    est, n = hz.estimate(model, np.array([1.0, 10.0, 1000.0]), np.array([4.0, 12.0, 120.0]), (2.5, 50.0))
    np.testing.assert_allclose(est, [2.5, 10.0, 50.0]); assert n == 2
