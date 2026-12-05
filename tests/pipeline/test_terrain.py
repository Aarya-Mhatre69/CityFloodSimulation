import numpy as np
import pytest
from affine import Affine

from pipeline import terrain as tr
from pipeline.geo import Frame


def test_tile_names_across_hemispheres():
    assert tr.dem_tile_names([72.985, 19.02, 73.035, 19.085]) == [
        "Copernicus_DSM_COG_10_N19_00_E072_00_DEM", "Copernicus_DSM_COG_10_N19_00_E073_00_DEM"]
    assert tr.dem_tile_names([-0.5, -0.5, -0.2, -0.2]) == ["Copernicus_DSM_COG_10_S01_00_W001_00_DEM"]


def test_bilinear_exact_on_ramp():
    z = np.tile(np.arange(10, dtype="float32"), (10, 1))  # value = column index
    tr_ = Affine(0.1, 0, 0, 0, -0.1, 1.0)
    v = tr.sample_bilinear(z, tr_, np.array([0.45]), np.array([0.5]))  # col centre 4 -> 4.0
    assert abs(v[0] - 4.0) < 1e-5


def test_ground_correction_lowers_only_builtup_and_never_raises():
    z = np.full((20, 20), 5.0, "float32")
    z[8:12, 8:12] = 25.0  # tower block in DSM
    cov = np.zeros_like(z)
    cov[8:12, 8:12] = 1.0
    g, mask = tr.ground_correct(z, cov, percentile=10, window_px=3, threshold=0.2)
    assert (g <= z).all()
    assert g[0, 0] == 5.0 and g[10, 10] == 5.0 and mask.sum() == 16


def test_footprint_coverage_fraction():
    from shapely.geometry import box
    cov = tr.footprint_coverage([box(0.0, 0.5, 0.5, 1.0)], Affine(0.5, 0, 0, 0, -0.5, 1.0), (2, 2))
    assert cov.tolist() == [[1.0, 0.0], [0.0, 0.0]]


def test_terrain_codec_and_edge_sharing():
    fr = Frame.from_bbox([10, 50, 10.02, 50.02])
    n = 5
    lon, lat = tr.terrain_tile_samples(fr, 0, 0, 1000, n)
    lon1, lat1 = tr.terrain_tile_samples(fr, 1, 0, 1000, n)
    np.testing.assert_allclose(lon[:, -1], lon1[:, 0])
    elev = np.arange(n * n).reshape(n, n) - 5
    raw = tr.encode_terrain(1, 2, elev)
    d = tr.decode_terrain(raw)
    assert (d["cx"], d["cy"], d["n"]) == (1, 2, n) and (d["elev_dm"] == elev).all() and len(raw) % 4 == 0


def test_terrain_overflow_not_clipped():
    with pytest.raises(OverflowError):
        tr.encode_terrain(0, 0, np.full((3, 3), 40000))


def test_load_dem_from_tiny_geotiff(tmp_path):
    import rasterio
    p = tmp_path / "d.tif"
    data = np.arange(100, dtype="float32").reshape(10, 10)
    with rasterio.open(p, "w", driver="GTiff", height=10, width=10, count=1, dtype="float32", crs="EPSG:4326",
                       transform=Affine(0.001, 0, 10.0, 0, -0.001, 50.01), nodata=-32767.0) as f:
        f.write(data, 1)
    dem = tr.load_dem([p], [10.002, 50.002, 10.008, 50.008], pad_deg=0.001)
    assert dem.z.ndim == 2 and np.isfinite(dem.z).all()
