"""Local equirectangular frame (metres) around a city bbox. Good to well under 1% over a few km."""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Frame:
    west: float
    south: float
    east: float
    north: float
    mx: float  # metres per degree lon at mid latitude
    my: float  # metres per degree lat

    @classmethod
    def from_bbox(cls, bbox):
        w, s, e, n = (float(v) for v in bbox)
        if not (w < e and s < n):
            raise ValueError(f"bad bbox {bbox}")
        if not (-85 < s < n < 85 and -180 <= w < e <= 180):
            raise ValueError(f"bbox {bbox} outside +-85 deg latitude / +-180 deg longitude")
        lat0 = math.radians((s + n) / 2)
        # WGS84 length of one degree (standard series), instead of the equatorial constants
        my = 111132.92 - 559.82 * math.cos(2 * lat0) + 1.175 * math.cos(4 * lat0) - 0.0023 * math.cos(6 * lat0)
        mx = 111412.84 * math.cos(lat0) - 93.5 * math.cos(3 * lat0) + 0.118 * math.cos(5 * lat0)
        return cls(w, s, e, n, mx, my)

    def to_local(self, lon, lat):
        return (np.asarray(lon) - self.west) * self.mx, (np.asarray(lat) - self.south) * self.my

    def to_lonlat(self, x, y):
        return self.west + np.asarray(x) / self.mx, self.south + np.asarray(y) / self.my

    @property
    def size_m(self):
        return (self.east - self.west) * self.mx, (self.north - self.south) * self.my

    def grid(self, chunk_m):
        w, h = self.size_m
        return int(math.ceil(w / chunk_m)), int(math.ceil(h / chunk_m))
