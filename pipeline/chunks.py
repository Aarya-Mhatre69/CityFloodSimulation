"""CTB2 building chunk codec. Spec: docs/chunk-format.md."""
from __future__ import annotations

import struct

import brotli
import numpy as np

MAGIC = b"CTB2"
HEADER = struct.Struct("<4sIIIiiII")  # 32 bytes
SOURCE_ENUM = {"osm_height": 0, "osm_levels": 1, "overture": 2, "estimated": 3, "satellite_ml": 4}
I16 = (-32768, 32767)


def _pad4(b: bytes) -> bytes:
    return b + b"\0" * (-len(b) % 4)


def _i16(a, what):
    a = np.asarray(a, dtype=np.int64)
    if a.size and (a.min() < I16[0] or a.max() > I16[1]):
        raise OverflowError(f"{what} outside int16 range ({a.min()}..{a.max()})")
    return a.astype("<i2")


def quantize_rings(rings_m, origin_m):
    """rings_m: list of (k,2) float arrays in local metres (unclosed). Returns int64 dm relative to origin, consecutive duplicates removed."""
    out = []
    for r in rings_m:
        q = np.rint((np.asarray(r, float) - np.asarray(origin_m)) * 10).astype(np.int64)
        keep = np.ones(len(q), bool)
        keep[1:] = np.any(q[1:] != q[:-1], axis=1)
        q = q[keep]
        if len(q) > 1 and np.all(q[0] == q[-1]):
            q = q[:-1]
        out.append(q)
    return out


def encode_buildings(cx, cy, chunk_m, height_dm, ground_dm, source, buildings):
    """buildings: list (len nB) of list of rings; each ring an int (k,2) array of absolute dm (rel. chunk origin). ring0 exterior."""
    nB = len(buildings)
    if not (len(height_dm) == len(ground_dm) == len(source) == nB):
        raise ValueError("height/ground/source/buildings length mismatch")
    if nB and (min(len(b) for b in buildings) < 1):
        raise ValueError("every building needs ring_count >= 1")
    if len(source) and (np.min(source) < 0 or np.max(source) > 4):
        raise ValueError("source code must be 0..4")
    ring_count = np.array([len(b) for b in buildings], "<u2")
    ring_verts = np.array([len(r) for b in buildings for r in b], dtype=np.int64)
    if ring_verts.size and (ring_verts.min() < 3 or ring_verts.max() > 65535):
        raise ValueError("ring vertex count out of range 3..65535")
    nR, nV = int(ring_verts.size), int(ring_verts.sum())
    deltas = []
    for b in buildings:
        for r in b:
            d = np.diff(r, axis=0, prepend=np.zeros((1, 2), np.int64))
            d[0] = r[0]
            deltas.append(d)
    coords = _i16(np.concatenate(deltas) if deltas else np.zeros((0, 2)), "coords")
    hd = np.asarray(height_dm, dtype=np.int64)
    if hd.size and (hd.min() < 0 or hd.max() > 65535):
        raise OverflowError("height exceeds uint16 decimetres (6553.5 m); not capping silently")
    parts = [
        HEADER.pack(MAGIC, nB, nR, nV, cx, cy, chunk_m, 0),
        _pad4(hd.astype("<u2").tobytes()),
        _pad4(_i16(ground_dm, "groundDm").tobytes()),
        _pad4(np.asarray(source, "u1").tobytes()),
        _pad4(ring_count.tobytes()),
        _pad4(ring_verts.astype("<u2").tobytes()),
        _pad4(coords.tobytes()),
    ]
    return b"".join(parts)


def decode_buildings(buf: bytes) -> dict:
    """Reference decoder (what web/ must do). Returns dict with arrays and per-building lists of rings in dm relative to chunk origin."""
    if len(buf) < HEADER.size:
        raise ValueError("chunk shorter than its 32-byte header")
    magic, nB, nR, nV, cx, cy, chunk_m, _ = HEADER.unpack_from(buf, 0)
    if magic != MAGIC:
        raise ValueError("bad magic")
    if nR < nB or nV < 3 * nR:
        raise ValueError(f"inconsistent header counts nB={nB} nR={nR} nV={nV}")
    off = HEADER.size

    def take(dtype, count):
        nonlocal off
        itemsize = np.dtype(dtype).itemsize
        if off + count * itemsize > len(buf):
            raise ValueError("truncated chunk")
        a = np.frombuffer(buf, dtype=dtype, count=count, offset=off)
        off += (count * itemsize + 3) & ~3
        return a

    height = take("<u2", nB)
    ground = take("<i2", nB)
    src = take("u1", nB)
    rcount = take("<u2", nB)
    rverts = take("<u2", nR)
    coords = take("<i2", 2 * nV).reshape(nV, 2).astype(np.int64)
    if off != len(buf):
        raise ValueError(f"trailing bytes: parsed {off} of {len(buf)}")
    if nB and (rcount.min() < 1 or int(rcount.astype(np.int64).sum()) != nR):
        raise ValueError("ringCount must be >= 1 and sum to nR")
    if nR and (rverts.min() < 3 or int(rverts.astype(np.int64).sum()) != nV):
        raise ValueError("ringVerts must be >= 3 and sum to nV")
    if src.size and src.max() > 3:
        raise ValueError("source code > 4")
    rings, v, r = [], 0, 0
    for i in range(nB):
        bl = []
        for _ in range(int(rcount[i])):
            k = int(rverts[r]); r += 1
            bl.append(np.cumsum(coords[v:v + k], axis=0)); v += k
        rings.append(bl)
    return dict(cx=cx, cy=cy, chunk_m=chunk_m, height_dm=height.copy(), ground_dm=ground.copy(), source=src.copy(), rings=rings)


def compress(b: bytes) -> bytes:
    return brotli.compress(b, quality=11)
