"""Pins for the 2026-11 audit fixes in workstreams A (maths/codec) and B (I/O, cache, provenance). No network."""
import json
import math

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
import shapely
from affine import Affine
from shapely.geometry import box

from pipeline import build as pb, chunks as ch, fetch, heights as hz, terrain as tr
from pipeline.config import DEFAULTS, _merge, validate
from pipeline.geo import Frame
from tests.pipeline.test_build_e2e import BBOX, _cfg, cache  # noqa: F401  (fixture re-export)


# ------------------------------------------------------------------ B1 cache validation

def _meta(cfg, **kw):
    ov = cfg["overture"]
    return dict(release=ov["release"], type=ov["type"], bbox=cfg["bbox"], **kw)


def test_overture_cache_rejects_other_bbox_release_type(tmp_path):
    cfg = _cfg()
    d = tmp_path / "overture_buildings.parquet"
    d.write_bytes(b"x")
    d.with_suffix(".meta.json").write_text(json.dumps(_meta(cfg)))
    assert fetch.read_cached("overture", cfg, d) is not None
    moved = _merge(cfg, dict(bbox=[10.0, 50.0, 10.02, 50.008]))
    assert fetch.read_cached("overture", moved, d) is None  # online: stale -> refetch
    with pytest.raises(fetch.StaleCacheError, match="bbox"):
        fetch.read_cached("overture", moved, d, offline=True)
    newrel = _merge(cfg, dict(overture=dict(release="test-2")))
    with pytest.raises(fetch.StaleCacheError, match="release"):
        fetch.read_cached("overture", newrel, d, offline=True)


def test_cache_detects_tampered_file_by_sha(tmp_path):
    cfg = _cfg()
    d = tmp_path / "overture_buildings.parquet"
    d.write_bytes(b"abc")
    d.with_suffix(".meta.json").write_text(json.dumps(_meta(cfg, sha256=fetch.sha256_file(d))))
    d.write_bytes(b"abd")
    with pytest.raises(fetch.StaleCacheError, match="sha256"):
        fetch.read_cached("overture", cfg, d, offline=True)


def test_osm_cache_keyed_by_query_text(tmp_path):
    cfg = _cfg()
    d = tmp_path / "osm_tags.json"
    d.write_text("{}")
    d.with_suffix(".meta.json").write_text(json.dumps(dict(query=fetch.overpass_query(cfg), endpoint=cfg["osm"]["endpoint"])))
    assert fetch.read_cached("osm", cfg, d) is not None
    other = _merge(cfg, dict(osm=dict(date="2020-01-01T00:00:00Z")))
    with pytest.raises(fetch.StaleCacheError, match="query"):
        fetch.read_cached("osm", other, d, offline=True)


def test_offline_build_refuses_stale_cache(cache):  # noqa: F811
    cfg = _merge(_cfg(), dict(overture=dict(release="test-2")))
    with pytest.raises(fetch.StaleCacheError):
        pb.build(cfg, cache / "out", cache / "cache", cache / "results", offline=True)


# ------------------------------------------------------------------ B2 Overpass failure inside HTTP 200

GOOD = {"osm3s": {"timestamp_osm_base": "2026-11-18T00:00:00Z"}, "elements": [{"type": "way"}]}


def test_validate_overpass_rejects_remark_missing_timestamp_and_empty():
    cfg = _cfg()
    assert fetch.validate_overpass(GOOD, cfg)["elements"] == 1
    with pytest.raises(RuntimeError, match="runtime error"):
        fetch.validate_overpass(dict(GOOD, remark="runtime error: Query timed out in \"query\" at line 1"), cfg)
    with pytest.raises(RuntimeError, match="timestamp"):
        fetch.validate_overpass({"elements": [{}]}, cfg)
    with pytest.raises(RuntimeError, match="elements"):
        fetch.validate_overpass(dict(GOOD, elements=[]), cfg)


def test_fetch_osm_does_not_cache_a_200_runtime_error(tmp_path, monkeypatch):
    cfg = _cfg()

    class R:
        status_code = 200
        content = b'{"remark": "runtime error: out of memory", "elements": []}'

        def raise_for_status(self): pass

        def json(self): return json.loads(self.content)
    monkeypatch.setattr(fetch.requests, "post", lambda *a, **k: R())
    dest = tmp_path / "osm_tags.json"
    with pytest.raises(RuntimeError, match="200 response"):
        fetch.fetch_osm(cfg, dest)
    assert not dest.exists() and not dest.with_suffix(".meta.json").exists()


def test_osm_pin_not_honoured_is_flagged_or_fatal():
    cfg = _merge(_cfg(), dict(osm=dict(date="2026-11-18T00:00:00Z")))
    late = dict(GOOD, osm3s={"timestamp_osm_base": "2026-11-22T20:37:19Z"})
    assert fetch.validate_overpass(late, cfg)["osm_pinned"] is False
    assert fetch.validate_overpass(GOOD, cfg)["osm_pinned"] is True
    strict = _merge(cfg, dict(osm=dict(require_pin=True)))
    with pytest.raises(RuntimeError, match="pin"):
        fetch.validate_overpass(late, strict)


# ------------------------------------------------------------------ B3 DEM tiles

class _Resp:
    def __init__(self, code, body=b"tif"):
        self.status_code, self.body = code, body

    def __enter__(self): return self

    def __exit__(self, *a): pass

    def raise_for_status(self):
        if self.status_code >= 400:
            raise fetch.requests.HTTPError(str(self.status_code))

    def iter_content(self, n): yield self.body


def test_dem_403_is_an_error_404_is_missing(tmp_path, monkeypatch):
    cfg = _cfg()
    codes = {"a": 200, "b": 404}
    monkeypatch.setattr(fetch.requests, "get", lambda url, **k: _Resp(codes[url.rsplit("/", 1)[1][0]]))
    r = fetch.fetch_dem(cfg, ["a", "b"], tmp_path)
    assert r["files"] == ["a.tif"] and r["missing_tiles"] == ["b"] and "a.tif" in r["sha256"]
    monkeypatch.setattr(fetch.requests, "get", lambda url, **k: _Resp(403))
    with pytest.raises(fetch.requests.HTTPError):
        fetch.fetch_dem(cfg, ["c"], tmp_path)


def test_dem_sha_verified_on_reuse(tmp_path):
    cfg = _cfg()
    (tmp_path / "t.tif").write_bytes(b"one")
    fetch.fetch_dem(cfg, ["t"], tmp_path)  # records the sidecar
    (tmp_path / "t.tif").write_bytes(b"two")
    with pytest.raises(fetch.StaleCacheError, match="sha256"):
        fetch.fetch_dem(cfg, ["t"], tmp_path)


def test_dem_tile_names_integer_edge_and_pad():
    assert tr.dem_tile_names([72.5, 19.2, 73.0, 19.4]) == ["Copernicus_DSM_COG_10_N19_00_E072_00_DEM"]  # edge on 73.0: no E073
    assert len(tr.dem_tile_names([72.99, 19.2, 73.01, 19.4])) == 2


# ------------------------------------------------------------------ B5 / B4 build hygiene

def test_build_removes_stale_files_and_is_deterministic(cache):  # noqa: F811
    cfg = _cfg()
    out = cache / "out" / "tiny"
    pb.build(cfg, cache / "out", cache / "cache", cache / "r1", offline=True)
    first = {p.relative_to(out).as_posix(): p.read_bytes() for p in out.rglob("*") if p.is_file() and p.name not in ("manifest.json", "NOTICE.txt")}
    (out / "buildings" / "99_99.bin").write_bytes(b"stale")
    # same data, rows reversed: output must not depend on parquet order
    pq_path = cache / "cache" / "tiny" / "overture_buildings.parquet"
    t = pq.read_table(pq_path)
    pq.write_table(t.take(list(range(t.num_rows))[::-1]), pq_path)
    pb.build(cfg, cache / "out", cache / "cache", cache / "r2", offline=True)
    second = {p.relative_to(out).as_posix(): p.read_bytes() for p in out.rglob("*") if p.is_file() and p.name not in ("manifest.json", "NOTICE.txt")}
    assert "buildings/99_99.bin" not in second and not (cache / "out" / "tiny.tmp").exists()
    assert first == second


def test_refuses_project_root_as_output(cache, monkeypatch):  # noqa: F811
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    with pytest.raises(ValueError):
        pb.build(_cfg(), root, cache / "cache", cache / "r", offline=True)


def test_source_date_epoch_pins_build_date(cache, monkeypatch):  # noqa: F811
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "1700000000")
    man, _ = pb.build(_cfg(), cache / "out", cache / "cache", cache / "r", offline=True)
    assert man["build_date"].startswith("2023-11-14")


# ------------------------------------------------------------------ B6 licences, sources, underground

def test_manifest_uses_authoritative_overture_licences(cache):  # noqa: F811
    man, _ = pb.build(_cfg(), cache / "out", cache / "cache", cache / "r", offline=True)
    ov = next(s for s in man["sources"] if s["id"] == "overture")
    assert ov["source_licences"]["Google Open Buildings"] == "CC-BY-4.0"
    assert ov["source_licences"]["OpenStreetMap"] == "ODbL-1.0"
    assert "Google Open Buildings: CC-BY-4.0" in ov["licence"]
    assert ov["licences_declared_in_data"]["Google Open Buildings"] == ["ODbL-1.0"]  # raw data field kept for transparency
    assert ov["footprint_dataset_membership_counts"]["Google Open Buildings"] == 1  # the other Google feature is outside the bbox
    assert man["release_pins"]["sha256"]["overture_parquet"] and (cache / "out" / "tiny" / "NOTICE.txt").exists()
    assert man["licence"]["building_tiles_url"].startswith("https://opendatacommons.org/licenses/odbl")
    assert man["height_model"]["estimate_mode"]["used"] in ("fit", "prior", "flat")


def test_read_overture_all_sources_and_underground(tmp_path):
    srcs = [[dict(dataset="A", license="x"), dict(dataset="B", license="y")], [dict(dataset="A", license="x")]]
    t = pa.table(dict(id=["i1", "i2"], height=pa.array([None, None], pa.float64()), num_floors=pa.array([None, None], pa.int32()),
                      sources=pa.array(srcs, pa.list_(pa.struct([("dataset", pa.string()), ("license", pa.string())]))),
                      geometry=pa.array([shapely.to_wkb(box(0, 0, 1, 1))] * 2, pa.binary()),
                      is_underground=pa.array([False, True]), has_parts=pa.array([True, False]),
                      min_height=pa.array([None, 4.0], pa.float64())))
    pq.write_table(t, tmp_path / "o.parquet")
    r = pb.read_overture(tmp_path / "o.parquet")
    assert r["datasets"][0] == ["A", "B"] and set(r["licences"]) == {"A", "B"}
    assert r["underground"].tolist() == [False, True] and r["has_parts"].tolist() == [True, False] and r["raised"].tolist() == [False, True]


# ------------------------------------------------------------------ B7 / B8 OSM stitching, overlaps

def test_osm_multiway_outer_is_stitched(tmp_path):
    a = [dict(lon=0, lat=0), dict(lon=1, lat=0), dict(lon=1, lat=1)]
    b = [dict(lon=1, lat=1), dict(lon=0, lat=1), dict(lon=0, lat=0)]
    el = dict(type="relation", tags=dict(height="12"), members=[dict(role="outer", geometry=a), dict(role="outer", geometry=b)])
    p = tmp_path / "o.json"
    p.write_text(json.dumps(dict(elements=[el])))
    out, skipped = pb.read_osm_tags(p)
    assert skipped == 0 and len(out) == 1 and out[0][1] == 12.0


def test_overlap_duplicates_drop_smaller_unless_only_it_is_tagged():
    polys = np.array([box(0, 0, 10, 10), box(0.1, 0.1, 9.9, 9.9), box(50, 50, 60, 60)], dtype=object)
    assert pb.overlap_duplicates(polys, np.array([False, False, False])).tolist() == [1]
    assert pb.overlap_duplicates(polys, np.array([False, True, False])).tolist() == [0]
    assert pb.overlap_duplicates(np.array([box(0, 0, 10, 10), box(9, 0, 19, 10)], dtype=object), np.zeros(2, bool)).size == 0


# ------------------------------------------------------------------ B11 config bounds

@pytest.mark.parametrize("over", [dict(chunk_m=5000), dict(chunk_m=10), dict(terrain=dict(grid_n=1)), dict(simplify_m=-1),
                                  dict(heights=dict(estimate="magic")), dict(dem=dict(pad_deg=0.001)), dict(bbox=[10, 50, 9, 51]),
                                  dict(heights=dict(max_height_m=99999))])
def test_config_bounds(over):
    base = dict(name="x", bbox=BBOX, overture=dict(release="r"), attribution=dict(buildings="a", terrain="b", ui="c"))
    with pytest.raises(ValueError):
        validate(_merge(DEFAULTS, _merge(base, over)))


# ------------------------------------------------------------------ A3 tag parsing

@pytest.mark.parametrize("txt,want", [("1,200 ft", 1200 * 0.3048), ("12,5", 12.5), ("1,234.5", 1234.5), ("12'6\"", (12 * 12 + 6) * 0.0254),
                                      ("10 floors", None), ("5 stories", None), ("approx 12", None), ("12 m", 12.0), ("12;15", 12.0),
                                      ("40'", 40 * 0.3048), ("-3", None)])
def test_parse_height_units_and_separators(txt, want):
    got = hz.parse_height(txt)
    assert (got is None) if want is None else abs(got - want) < 1e-9


def test_parse_levels_strict():
    assert hz.parse_levels("5") == 5 and hz.parse_levels("4;6") == 4 and hz.parse_levels("5 floors") is None


def test_sanitize_drops_outliers_and_reports():
    a, n = hz.sanitize([10, 5000, np.nan, 850], 850)
    assert n == 1 and np.isnan(a[1]) and a[3] == 850


def test_clip_uses_p99_not_max():
    rng = np.random.default_rng(2)
    area = rng.uniform(40, 2000, 200)
    h = np.r_[rng.uniform(5, 40, 199), 5000.0]
    cfg = dict(min_tagged=30, cv_folds=5, cv_repeats=1, seed=0, min_estimate_m=2.5, fallback_height_m=6.0)
    _, clip, _ = hz.calibrate(area, 4 * np.sqrt(area), h, cfg)
    assert clip[1] < 100


# ------------------------------------------------------------------ A4 estimator choice

HCFG = dict(m_per_level=3.0, min_tagged=30, cv_folds=5, cv_repeats=2, seed=0, min_estimate_m=2.5, fallback_height_m=6.0,
            estimate="auto", max_footprint_ratio=3.0, prior=DEFAULTS["heights"]["prior"])


def test_no_skill_means_prior_not_fit_and_small_footprints_are_low():
    rng = np.random.default_rng(3)
    area_t = rng.uniform(200, 3000, 94)
    h_t = rng.uniform(3, 84, 94)  # unrelated to area: the fit cannot beat a constant
    area_u = rng.uniform(20, 150, 5000)
    model, clip, rep = hz.select_estimator(area_t, 4 * np.sqrt(area_t), h_t, area_u, HCFG)
    assert rep["estimate_mode"]["used"] == "prior" and rep["calibrated"] is False and rep["shows_skill_vs_constant"] is False
    est, _ = hz.estimate(model, np.array([30.0, 100.0, 5000.0]), np.array([20.0, 40.0, 300.0]), clip)
    assert est.tolist() == [3.5, 6.0, 9.0]
    assert "no held-out skill" in rep["estimate_mode"]["reason"] and rep["heldout_on_tagged"]["prior_mae_m"] is not None


def test_skilled_fit_with_comparable_footprints_is_used():
    rng = np.random.default_rng(1)
    area = rng.uniform(40, 2000, 200)
    h = 2.0 * np.log(area) ** 1.5 * rng.lognormal(0, 0.05, 200)
    _, _, rep = hz.select_estimator(area, 4 * np.sqrt(area), h, area, HCFG)
    assert rep["estimate_mode"]["used"] == "fit" and rep["calibrated"] is True


def test_footprint_ratio_blocks_fit_even_with_skill():
    rng = np.random.default_rng(1)
    area = rng.uniform(400, 4000, 200)
    h = 2.0 * np.log(area) ** 1.5 * rng.lognormal(0, 0.05, 200)
    _, _, rep = hz.select_estimator(area, 4 * np.sqrt(area), h, area / 10, HCFG)
    assert rep["estimate_mode"]["used"] == "prior" and "x the untagged" in rep["estimate_mode"]["reason"]


def test_forced_modes():
    a = np.linspace(50, 500, 50)
    for mode, kind in (("flat", "constant_fallback"), ("prior", "prior_classes")):
        m, _, rep = hz.select_estimator(a, 4 * np.sqrt(a), a / 10, a, dict(HCFG, estimate=mode))
        assert m["kind"] == kind and rep["estimate_mode"]["used"] == mode and rep["calibrated"] is False


# ------------------------------------------------------------------ A11 / A6 coast and voids

def test_coastal_land_is_not_pulled_to_sea_level():
    z = np.zeros((20, 20), "float32")
    z[:, 10:] = 4.0              # land at 4 m east of a shoreline, sea (0 m) to the west
    cov = np.zeros_like(z)
    cov[8:12, 10:14] = 1.0       # buildings right on the shore
    old = np.where(cov >= 0.2, np.minimum(__import__("scipy.ndimage").ndimage.percentile_filter(z, 10, size=7, mode="nearest"), z), z)
    assert old[10, 10] == 0.0    # the old behaviour: shore pixels dragged to sea level
    g, mask = tr.ground_correct(z, cov, percentile=10, window_px=3, threshold=0.2, water_max_m=0.0)
    assert (g[8:12, 10:14] == 4.0).all() and (g <= z).all()


def test_ground_correct_still_lowers_roofs_inland():
    z = np.full((20, 20), 5.0, "float32")
    z[8:12, 8:12] = 25.0
    cov = np.zeros_like(z)
    cov[8:12, 8:12] = 1.0
    g, _ = tr.ground_correct(z, cov, 10, 3, 0.2, water_max_m=0.0)
    assert g[10, 10] == 5.0


def test_fill_voids_interpolates_small_and_zeroes_large_or_edge():
    z = np.full((30, 30), 7.0, "float32")
    bad = np.zeros_like(z, bool)
    bad[10:12, 10:12] = True      # small interior void
    bad[:, 25:] = True            # touches the edge: sea
    z[bad] = -9999
    out, n_i, n_z = tr.fill_voids(z, bad, max_px=400)
    assert (out[10:12, 10:12] == 7.0).all() and (out[:, 25:] == 0.0).all() and n_i == 4 and n_z == int(bad.sum()) - 4


def test_dem_void_shapes_load(tmp_path):
    import rasterio
    p = tmp_path / "d.tif"
    data = np.full((10, 10), 3.0, "float32")
    data[4, 4] = -32767.0
    with rasterio.open(p, "w", driver="GTiff", height=10, width=10, count=1, dtype="float32", crs="EPSG:4326",
                       transform=Affine(0.001, 0, 10.0, 0, -0.001, 50.01), nodata=-32767.0) as f:
        f.write(data, 1)
    dem = tr.load_dem([p], [10.002, 50.002, 10.008, 50.008], pad_deg=0.001)
    assert dem.nodata_interpolated == 1 and dem.z.min() == 3.0 and dem.void.sum() == 1


# ------------------------------------------------------------------ A1 / A10 / A12 / A7 codecs and frame

def _chunk():
    sq = np.array([[0, 0], [100, 0], [100, 100], [0, 100]])
    return ch.encode_buildings(0, 0, 1000, [100, 120], [0, 0], [3, 2], [[sq], [sq + 200]])


def test_decoder_rejects_every_truncation_and_header_lies():
    raw = _chunk()
    for cut in range(len(raw)):
        with pytest.raises(ValueError):
            ch.decode_buildings(raw[:cut])
    with pytest.raises(ValueError):
        ch.decode_buildings(raw + b"\0\0\0\0")
    bad = bytearray(raw)
    bad[8:12] = (999).to_bytes(4, "little")  # nR lies
    with pytest.raises(ValueError):
        ch.decode_buildings(bytes(bad))


def test_decoder_fuzz_never_crashes_other_than_valueerror():
    raw = bytearray(_chunk())
    rng = np.random.default_rng(0)
    for _ in range(300):
        m = bytearray(raw)
        for _ in range(rng.integers(1, 4)):
            m[rng.integers(0, len(m))] = rng.integers(0, 256)
        try:
            ch.decode_buildings(bytes(m))
        except ValueError:
            pass


def test_encoder_validates_ring_count_source_and_lengths():
    sq = np.array([[0, 0], [10, 0], [10, 10]])
    with pytest.raises(ValueError):
        ch.encode_buildings(0, 0, 1000, [10], [0], [3], [[]])
    with pytest.raises(ValueError):
        ch.encode_buildings(0, 0, 1000, [10], [0], [4], [[sq]])
    with pytest.raises(ValueError):
        ch.encode_buildings(0, 0, 1000, [10, 11], [0], [3], [[sq]])


def test_terrain_decoder_validates():
    raw = tr.encode_terrain(0, 0, np.zeros((3, 3), int))
    for bad in (raw[:10], raw[:-4], raw + b"\0\0\0\0"):
        with pytest.raises(ValueError):
            tr.decode_terrain(bad)
    with pytest.raises(ValueError):
        tr.encode_terrain(0, 0, np.zeros((1, 1), int))


def test_frame_uses_wgs84_degree_lengths():
    f = Frame.from_bbox([72.985, 19.02, 73.035, 19.085])
    assert abs(f.my - 110693) < 5 and abs(f.mx - 111320 * math.cos(math.radians(19.0525))) < 60
    with pytest.raises(ValueError):
        Frame.from_bbox([0, 86, 1, 87])
