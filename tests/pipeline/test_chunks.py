import numpy as np
import pytest

from pipeline import chunks as ch


def sq(x, y, s):
    return np.array([[x, y], [x + s, y], [x + s, y + s], [x, y + s]])


def test_roundtrip_with_hole_and_alignment():
    ext, hole = sq(10, 20, 100), sq(30, 40, 20)[::-1]
    b = [[ext, hole], [sq(300, 300, 50)]]
    raw = ch.encode_buildings(2, 3, 1000, [123, 65535], [-25, 4000], [3, 0], b)
    assert len(raw) % 4 == 0
    d = ch.decode_buildings(raw)
    assert (d["cx"], d["cy"], d["chunk_m"]) == (2, 3, 1000)
    assert d["height_dm"].tolist() == [123, 65535]  # 6553.5 m survives: no cap
    assert d["ground_dm"].tolist() == [-25, 4000]
    assert d["source"].tolist() == [3, 0]
    assert len(d["rings"][0]) == 2 and len(d["rings"][1]) == 1  # hole kept
    np.testing.assert_array_equal(d["rings"][0][0], ext)
    np.testing.assert_array_equal(d["rings"][0][1], hole)


def test_brotli_roundtrip():
    import brotli
    raw = ch.encode_buildings(0, 0, 1000, [10], [0], [2], [[sq(0, 0, 10)]])
    assert brotli.decompress(ch.compress(raw)) == raw


def test_height_overflow_not_silently_capped():
    with pytest.raises(OverflowError):
        ch.encode_buildings(0, 0, 1000, [65536], [0], [3], [[sq(0, 0, 10)]])


def test_coordinate_overflow_raises():
    with pytest.raises(OverflowError):
        ch.encode_buildings(0, 0, 1000, [10], [0], [3], [[sq(0, 0, 40000)]])


def test_quantize_drops_duplicates_and_closing_vertex():
    r = np.array([[0, 0], [0.01, 0.01], [10, 0], [10, 10], [0, 10], [0, 0]])
    q = ch.quantize_rings([r], (0, 0))[0]
    assert len(q) == 4 and q.tolist()[1] == [100, 0]


def test_bad_magic():
    with pytest.raises(ValueError):
        ch.decode_buildings(b"XXXX" + b"\0" * 28)
