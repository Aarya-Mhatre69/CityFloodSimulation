"""Small local layers, no network or downloaded city data."""

import numpy as np
import pytest
import rasterio
from shapely import LineString, Point, box

from pipeline import landmap
from pipeline.geo import Frame


@pytest.fixture
def ground(monkeypatch, tmp_path):
    # One local metre per coordinate unit and one pixel per metre.
    frame = Frame(0, 0, 80, 60, 1, 1)
    layers = {
        "land_cover": [(box(0, 0, 80, 60), "forest")],
        "water": [(box(0, 45, 80, 60), "water")],
        "segment": [(LineString([(40, 0), (40, 60)]), "residential")],
        "land": [(Point(8, 55), "tree"), (Point(40, 12), "tree"), (Point(8, 12), "shrub")],
    }

    def read(_directory, layer):
        rows = layers.get(layer, [])
        geoms = np.array([g for g, _ in rows], dtype=object)
        return geoms, [name for _, name in rows], [None] * len(rows)

    monkeypatch.setattr(landmap, "_read", read)
    return landmap.build_ground({}, tmp_path, frame, px_m=1, seed=42)


# This PNG is a texture in local coordinates, with no embedded georeferencing.
@pytest.mark.filterwarnings("ignore::rasterio.errors.NotGeoreferencedWarning")
def test_ground_png_starts_at_north(ground, tmp_path):
    image, _, _ = ground
    path = tmp_path / "ground.png"
    landmap.write_png(path, image)
    with rasterio.open(path) as png:
        surface = png.read(1)
    assert surface.shape == (60, 80)
    assert np.all(surface[0] == landmap.CLASSES["water"])
    assert np.all(surface[-1] == landmap.CLASSES["forest"])


def test_mapped_and_generated_trees_avoid_water_and_roads(ground):
    image, trees, report = ground
    assert report["generated_by_area"]["forest"] > 0
    assert len(trees) > 1
    assert np.any(image[:, :, 1] == landmap.ROADS["minor"])
    # Only the mapped shrub is on dry land away from the road.
    assert [tuple(row[:2]) for row in trees if row[2] == 2] == [(8, 12)]
    for east, north, _, _ in trees:
        surface, road, _ = image[image.shape[0] - 1 - int(north), int(east)]
        assert surface != landmap.CLASSES["water"]
        assert road == landmap.ROADS["none"]
