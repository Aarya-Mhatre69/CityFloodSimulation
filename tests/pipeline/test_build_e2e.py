"""End-to-end build on a tiny synthetic city, fully offline (network calls are made to fail)."""
import json

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
import shapely
from affine import Affine
from shapely.geometry import Polygon, box

from pipeline import build as pb, chunks as ch, fetch, terrain as tr
from pipeline.config import validate, _merge, DEFAULTS

BBOX = [10.000, 50.000, 10.012, 50.008]  # about 0.85 x 0.89 km -> 1 chunk; use chunk_m=500 for a 2x2 grid


def _cfg():
    return validate(_merge(DEFAULTS, dict(
        name="tiny", bbox=BBOX, chunk_m=500, overture=dict(release="test-1"),
        heights=dict(min_tagged=4, cv_repeats=2),
        terrain=dict(grid_n=9),
        attribution=dict(buildings="B-ATTR", terrain="T-ATTR", ui="UI-ATTR"))))


def _bld(x, y, w, h):
    return box(10.0 + x * 1e-5, 50.0 + y * 1e-5, 10.0 + (x + w) * 1e-5, 50.0 + (y + h) * 1e-5)


@pytest.fixture
def cache(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("network used")
    monkeypatch.setattr(fetch.requests, "get", boom)
    monkeypatch.setattr(fetch.requests, "post", boom)
    c = tmp_path / "cache" / "tiny"
    (c / "dem").mkdir(parents=True)
    # footprints: 12 small, 8 bigger, one with a courtyard hole, one outside the bbox (centroid rule drops it)
    rng = np.random.default_rng(0)
    geoms = [_bld(rng.uniform(0, 1000), rng.uniform(0, 700), 20, 20) for _ in range(12)]
    geoms += [_bld(rng.uniform(0, 900), rng.uniform(0, 600), 60, 40) for _ in range(8)]
    holed = Polygon(_bld(300, 300, 100, 100).exterior.coords, [_bld(330, 330, 30, 30).exterior.coords[::-1]])
    geoms += [holed, _bld(5000, 5000, 20, 20)]
    n = len(geoms)
    h = [None] * n
    nf = [None] * n
    h[12], h[13] = 24.0, 30.0
    nf[14], nf[15], nf[16] = 3, 4, 5
    src = [[dict(dataset="OpenStreetMap", license="ODbL-1.0")]] * (n - 2) + [[dict(dataset="Google Open Buildings", license="ODbL-1.0")]] * 2
    tbl = pa.table(dict(id=[f"id{i}" for i in range(n)], height=pa.array(h, pa.float64()), num_floors=pa.array(nf, pa.int32()),
                        sources=pa.array(src, pa.list_(pa.struct([("dataset", pa.string()), ("license", pa.string())]))),
                        geometry=pa.array([shapely.to_wkb(g) for g in geoms], pa.binary())))
    pq.write_table(tbl, c / "overture_buildings.parquet")
    (c / "overture_buildings.meta.json").write_text(json.dumps(dict(release="test-1", type="building", bbox=BBOX)))
    # OSM: a tag on the 20th building (index 19, height) and one untagged-geometry element
    g19 = geoms[19]
    ring = [{"lon": x, "lat": y} for x, y in g19.exterior.coords]
    osm = dict(elements=[dict(type="way", tags=dict(building="yes", height="18 m"), geometry=ring),
                         dict(type="way", tags=dict(building="yes", height="9"), geometry=[])])
    (c / "osm_tags.json").write_text(json.dumps(osm))
    (c / "osm_tags.meta.json").write_text(json.dumps(dict(osm_base_timestamp="2026-01-01T00:00:00Z", query=fetch.overpass_query(_cfg()),
                                                           endpoint=_cfg()["osm"]["endpoint"])))
    # DEM: slope + a bump where the holed building sits
    z = np.fromfunction(lambda r, c: 5 + 0.01 * c, (120, 120)).astype("float32")
    import rasterio
    with rasterio.open(c / "dem" / "Copernicus_DSM_COG_10_N50_00_E010_00_DEM.tif", "w", driver="GTiff", height=120, width=120, count=1,
                       dtype="float32", crs="EPSG:4326", transform=Affine(0.0002, 0, 9.99, 0, -0.0002, 50.02)) as f:
        f.write(z, 1)
    return tmp_path


def test_offline_build_end_to_end(cache):
    cfg = _cfg()
    man, res = pb.build(cfg, cache / "out", cache / "cache", cache / "results", offline=True)
    out = cache / "out" / "tiny"
    assert man["schema"] == "citytwin-manifest/1" and man["grid"] == dict(nx=2, ny=2)
    assert res["counts"]["overture_features_fetched"] == 22 and res["counts"]["overture_features_kept"] == 21  # centroid rule
    assert man["buildings"]["count"] == 21
    # decode every chunk and compare with manifest
    n, holes = 0, 0
    for c in man["buildings"]["chunks"]:
        d = ch.decode_buildings((out / c["file"]).read_bytes())
        assert (out / c["file_br"]).stat().st_size == c["bytes_br"] and d["height_dm"].size == c["n"]
        n += c["n"]
        holes += sum(len(r) - 1 for r in d["rings"])
        for rings in d["rings"]:  # exterior CCW, holes CW
            def sa(r): return 0.5 * np.sum(r[:, 0] * np.roll(r[:, 1], -1) - np.roll(r[:, 0], -1) * r[:, 1])
            assert sa(rings[0]) > 0 and all(sa(h) < 0 for h in rings[1:])
    assert n == 21 and holes == 1
    # sources: 2 overture heights, 3 floors -> overture; osm height matched feature 19 had none -> osm_height; rest estimated
    cnt = man["buildings"]["height_source_counts"]
    assert cnt["overture"] == 5 and cnt["osm_height"] == 1 and cnt["estimated"] == 15 and sum(cnt.values()) == 21
    assert abs(sum(man["buildings"]["height_source_shares"].values()) - 1) < 1e-9
    assert man["attribution"]["ui"] == "UI-ATTR" and man["height_model"]["n_tagged"] == 6
    # uncapped: tagged 30 m survives as 300 dm
    hs = np.concatenate([ch.decode_buildings((out / c["file"]).read_bytes())["height_dm"] for c in man["buildings"]["chunks"]])
    assert hs.max() >= 300
    # terrain: all 4 tiles, 9x9
    assert len(man["terrain"]["chunks"]) == 4
    t = tr.decode_terrain((out / "terrain/1_1.bin").read_bytes())
    assert t["elev_dm"].shape == (9, 9)
    assert (cache / "results" / "pipeline_tiny.json").exists() and (cache / "out" / ".gitignore").exists()


def test_config_requires_pinned_release():
    bad = _merge(DEFAULTS, dict(name="x", bbox=BBOX, overture={}, attribution=dict(buildings="a", terrain="b", ui="c")))
    with pytest.raises(ValueError):
        validate(bad)


def test_overpass_query_uses_pin_and_only_tagged():
    q = fetch.overpass_query(_cfg() | {"osm": dict(_cfg()["osm"], date="2026-01-01T00:00:00Z")})
    assert '[date:"2026-01-01T00:00:00Z"]' in q and '["height"]' in q and "out tags geom" in q


def test_user_agent_has_no_personal_info():
    ua = _cfg()["osm"]["user_agent"]
    assert ua == "citytwin (student project; https://github.com/Aarya-Mhatre69/CityFloodSimulation)"
