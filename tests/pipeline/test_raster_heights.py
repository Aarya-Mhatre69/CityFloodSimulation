import numpy as np
import rasterio
import shapely
from rasterio.transform import from_origin
from rasterio.warp import transform as warp

from pipeline import heights as hz
from pipeline import rasterheights as rh

CFG = dict(mode="auto", min_validation=5, min_spearman=0.3)


def test_block_mean_ignores_empty_and_bad_pixels():
    a = np.zeros((4, 8), "float32")
    a[:2, :2] = [[10, 20], [-99, np.nan]]  # one block: mean of the positive pixels only
    a[2:, 4:6] = 8
    m = rh.block_mean(a, 2)
    assert m.shape == (2, 4)
    assert m[0, 0] == 15 and m[1, 2] == 8 and m[0, 1] == 0 and m.sum() == 23


def test_utm_epsg():
    assert rh.utm_epsg(73.0, 19.0) == 32643 and rh.utm_epsg(-70.0, -33.0) == 32719


def _raster(tmp_path):
    p = tmp_path / "h.tif"
    data = np.zeros((40, 40), "uint16")
    data[10:20, 10:20] = 150  # a 20 m x 20 m building, 15 m high (cell = 2 m)
    with rasterio.open(p, "w", driver="GTiff", height=40, width=40, count=1, dtype="uint16", crs="EPSG:32643",
                       transform=from_origin(288000, 2110000, 2, 2)) as d:
        d.write(data, 1)
    return p


def _poly_ll(x0, y0, x1, y1):
    xs, ys = warp("EPSG:32643", "EPSG:4326", [x0, x1, x1, x0], [y0, y0, y1, y1])
    return shapely.Polygon(list(zip(xs, ys)))


def test_footprint_heights_median_and_empty(tmp_path):
    p = _raster(tmp_path)
    on = _poly_ll(288020, 2109960, 288040, 2109980)   # exactly over the 10..20 cell block
    off = _poly_ll(288060, 2109920, 288076, 2109936)  # nothing there
    tiny = _poly_ll(288027, 2109967, 288028, 2109968)  # smaller than a cell, but on the building
    h, n = rh.footprint_heights(p, np.array([on, off, tiny], dtype=object))
    assert abs(h[0] - 15) < 1e-3 and n[0] > 20
    assert np.isnan(h[1]) and abs(h[2] - 15) < 1e-3


def test_check_raster_uses_only_with_skill():
    t = np.array([10, 20, 30, 40, 50, 60.0])
    base = np.full(6, 25.0)
    use, rep = hz.check_raster(t * 0.9, t, base, CFG)
    assert use and rep["spearman"] > 0.9
    use, rep = hz.check_raster(np.array([50, 10, 60, 20, 40, 30.0]), t, base, CFG)
    assert not use and "correlation" in rep["reason"]
    use, rep = hz.check_raster(t[:3] * 0.9, t[:3], base[:3], CFG)
    assert not use and "cannot validate" in rep["reason"]
    assert hz.check_raster(t, t, base, dict(CFG, mode="never"))[0] is False
    assert hz.check_raster(np.full(6, np.nan), t, base, dict(CFG, mode="always"))[0] is True
