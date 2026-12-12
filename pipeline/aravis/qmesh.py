"""Cesium quantized-mesh-1.0 terrain tiles: encoder and decoder.

Format: https://github.com/CesiumGS/quantized-mesh (header, zig-zag delta encoded vertices,
high-water-mark encoded triangle indices, edge vertex lists, then extensions). We write the
'octvertexnormals' extension (id 1): one oct-encoded unit normal per vertex, in Earth-centred
coordinates, so Cesium can light the terrain from the sun. All numbers are little-endian.
"""
from __future__ import annotations

import struct
from dataclasses import dataclass

import numpy as np

WGS84_A = 6378137.0
WGS84_B = 6356752.3142451793
WGS84_E2 = 1 - (WGS84_B / WGS84_A) ** 2
RADII = np.array([WGS84_A, WGS84_A, WGS84_B])
EXT_OCT_NORMALS = 1


def ecef(lon_deg, lat_deg, h) -> np.ndarray:
    """Geodetic (degrees, metres above the WGS84 ellipsoid) -> Earth-centred XYZ, shape (..., 3)."""
    lon, lat = np.radians(lon_deg), np.radians(lat_deg)
    n = WGS84_A / np.sqrt(1 - WGS84_E2 * np.sin(lat) ** 2)
    x = (n + h) * np.cos(lat) * np.cos(lon)
    y = (n + h) * np.cos(lat) * np.sin(lon)
    z = (n * (1 - WGS84_E2) + h) * np.sin(lat)
    return np.stack([x, y, z], axis=-1)


def oct_encode(normals: np.ndarray) -> np.ndarray:
    """Unit vectors (n x 3) -> uint8 (n x 2), exactly like Cesium's AttributeCompression.octEncode."""
    v = np.asarray(normals, dtype=np.float64)
    s = np.abs(v).sum(axis=1)
    x, y = v[:, 0] / s, v[:, 1] / s
    neg = v[:, 2] < 0
    sx, sy = np.where(x >= 0, 1.0, -1.0), np.where(y >= 0, 1.0, -1.0)
    x2 = np.where(neg, (1 - np.abs(y)) * sx, x)
    y2 = np.where(neg, (1 - np.abs(x)) * sy, y)

    def snorm(a):  # Cesium toSNorm with Math.round (halves round up)
        return np.floor((np.clip(a, -1, 1) * 0.5 + 0.5) * 255 + 0.5).astype(np.uint8)
    return np.stack([snorm(x2), snorm(y2)], axis=1)


def oct_decode(enc: np.ndarray) -> np.ndarray:
    e = enc.astype(np.float64) / 255 * 2 - 1
    x, y = e[:, 0], e[:, 1]
    z = 1 - np.abs(x) - np.abs(y)
    neg = z < 0
    x0 = x.copy()
    x = np.where(neg, (1 - np.abs(y)) * np.where(x0 >= 0, 1, -1), x)
    y = np.where(neg, (1 - np.abs(x0)) * np.where(y >= 0, 1, -1), y)
    v = np.stack([x, y, z], axis=1)
    return v / np.linalg.norm(v, axis=1, keepdims=True)


def zigzag_delta(values: np.ndarray) -> np.ndarray:
    v = values.astype(np.int64)
    d = np.diff(v, prepend=0)
    return ((d << 1) ^ (d >> 63)).astype(np.uint16)


def unzigzag_delta(enc: np.ndarray) -> np.ndarray:
    e = enc.astype(np.int64)
    d = (e >> 1) ^ -(e & 1)
    return np.cumsum(d).astype(np.int64)


def horizon_occlusion_point(positions: np.ndarray, direction: np.ndarray) -> np.ndarray:
    """Cesium's EllipsoidalOccluder.computeHorizonCullingPointFromVertices, vectorised."""
    d = direction / RADII
    d = d / np.linalg.norm(d)
    p = positions / RADII
    mag2 = np.einsum("ij,ij->i", p, p)
    mag = np.sqrt(mag2)
    dirs = p / mag[:, None]
    mag2 = np.maximum(1.0, mag2)
    mag = np.maximum(1.0, mag)
    cos_a = dirs @ d
    sin_a = np.linalg.norm(np.cross(dirs, d), axis=1)
    cos_b = 1.0 / mag
    sin_b = np.sqrt(mag2 - 1.0) * cos_b
    m = 1.0 / (cos_a * cos_b - sin_a * sin_b)
    return d * float(np.max(m))


def first_use_order(triangles: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Renumbers vertices in order of first use in the triangle list (required by the index encoding).

    Returns the renumbered triangles and `order` such that new vertex k = old vertex order[k].
    Vertices used by no triangle are dropped."""
    flat = triangles.ravel()
    uniq, first = np.unique(flat, return_index=True)
    order = uniq[np.argsort(first)]
    new_id = np.empty(int(flat.max()) + 1, dtype=np.int64)
    new_id[order] = np.arange(len(order))
    return new_id[triangles], order


@dataclass
class Tile:
    """A decoded tile: u, v in 0..32767 (west->east, south->north), heights in metres, triangles, edges, normals."""
    center: np.ndarray
    min_height: float
    max_height: float
    sphere_center: np.ndarray
    sphere_radius: float
    horizon: np.ndarray
    u: np.ndarray
    v: np.ndarray
    heights: np.ndarray
    triangles: np.ndarray
    west: np.ndarray
    south: np.ndarray
    east: np.ndarray
    north: np.ndarray
    normals: np.ndarray | None


def encode(west: float, south: float, east: float, north: float, u: np.ndarray, v: np.ndarray, heights: np.ndarray,
           triangles: np.ndarray, normals: np.ndarray | None = None) -> bytes:
    """u, v: 0..32767 integers (west->east, south->north); heights: ellipsoid metres; triangles: counter-clockwise
    seen from above. Vertices are renumbered in order of first use; edge lists are taken from u, v."""
    tri, order = first_use_order(np.asarray(triangles, dtype=np.int64))
    u, v, heights = np.asarray(u)[order], np.asarray(v)[order], np.asarray(heights, dtype=np.float64)[order]
    normals = None if normals is None else np.asarray(normals)[order]
    n = len(u)
    if n > 65536:
        raise ValueError("more than 65536 vertices: use a coarser grid")
    hmin, hmax = float(np.min(heights)), float(np.max(heights))
    span = hmax - hmin
    hq = np.zeros(n, dtype=np.int64) if span <= 0 else np.round((heights - hmin) / span * 32767).astype(np.int64)
    lon = west + (east - west) * u / 32767.0
    lat = south + (north - south) * v / 32767.0
    pos = ecef(lon, lat, np.asarray(heights, dtype=np.float64))
    lo, hi = pos.min(axis=0), pos.max(axis=0)
    sphere_c = (lo + hi) / 2
    sphere_r = float(np.max(np.linalg.norm(pos - sphere_c, axis=1)))
    center = ecef((west + east) / 2, (south + north) / 2, (hmin + hmax) / 2)
    horizon = horizon_occlusion_point(pos, sphere_c)

    out = bytearray()
    out += struct.pack("<3d", *center)
    out += struct.pack("<2f", hmin, hmax)
    out += struct.pack("<4d", *sphere_c, sphere_r)
    out += struct.pack("<3d", *horizon)
    out += struct.pack("<I", n)
    out += zigzag_delta(np.asarray(u)).tobytes() + zigzag_delta(np.asarray(v)).tobytes() + zigzag_delta(hq).tobytes()
    if len(out) % 2:
        out += b"\x00"
    tri = tri.ravel()
    # high-water-mark encoding: each index as (highest index so far + 1) - index
    seen = np.concatenate([[0], np.maximum.accumulate(tri)[:-1] + 1])
    codes = seen - tri
    out += struct.pack("<I", len(tri) // 3) + codes.astype(np.uint16).tobytes()
    for edge in (np.flatnonzero(u == 0), np.flatnonzero(v == 0), np.flatnonzero(u == 32767), np.flatnonzero(v == 32767)):
        out += struct.pack("<I", len(edge)) + edge.astype(np.uint16).tobytes()
    if normals is not None:
        enc = oct_encode(normals)
        out += struct.pack("<BI", EXT_OCT_NORMALS, enc.size) + enc.tobytes()
    return bytes(out)


def decode(buf: bytes) -> Tile:
    """Reads a tile back (used by the tests and the validation command)."""
    mv = memoryview(buf)
    pos = 0
    center = np.array(struct.unpack_from("<3d", mv, pos)); pos += 24
    hmin, hmax = struct.unpack_from("<2f", mv, pos); pos += 8
    *sc, sr = struct.unpack_from("<4d", mv, pos); pos += 32
    horizon = np.array(struct.unpack_from("<3d", mv, pos)); pos += 24
    (n,) = struct.unpack_from("<I", mv, pos); pos += 4
    raw = np.frombuffer(buf, dtype="<u2", count=3 * n, offset=pos); pos += 6 * n
    u, v, hq = unzigzag_delta(raw[:n]), unzigzag_delta(raw[n:2 * n]), unzigzag_delta(raw[2 * n:])
    if pos % 2:
        pos += 1
    (tcount,) = struct.unpack_from("<I", mv, pos); pos += 4
    codes = np.frombuffer(buf, dtype="<u2", count=3 * tcount, offset=pos).astype(np.int64); pos += 6 * tcount
    highest = np.concatenate([[0], np.cumsum(codes == 0)[:-1]])
    tri = highest - codes
    edges = []
    for _ in range(4):
        (k,) = struct.unpack_from("<I", mv, pos); pos += 4
        edges.append(np.frombuffer(buf, dtype="<u2", count=k, offset=pos).astype(np.int64)); pos += 2 * k
    normals = None
    while pos < len(buf):
        ext_id, ext_len = struct.unpack_from("<BI", mv, pos); pos += 5
        if ext_id == EXT_OCT_NORMALS:
            normals = oct_decode(np.frombuffer(buf, dtype=np.uint8, count=ext_len, offset=pos).reshape(-1, 2))
        pos += ext_len
    heights = hmin + (hmax - hmin) * hq / 32767.0
    return Tile(center, hmin, hmax, np.array(sc), sr, horizon, u, v, heights, tri.reshape(-1, 3), *edges, normals)


def interpolate(tile: Tile, fu: np.ndarray, fv: np.ndarray) -> np.ndarray:
    """Mesh height at fractional positions (0..1 west->east, south->north): barycentric in the containing triangle."""
    pu, pv = np.asarray(fu, dtype=np.float64) * 32767, np.asarray(fv, dtype=np.float64) * 32767
    out = np.full(pu.shape, np.nan)
    a, b, c = tile.triangles[:, 0], tile.triangles[:, 1], tile.triangles[:, 2]
    ax, ay, bx, by, cx, cy = tile.u[a], tile.v[a], tile.u[b], tile.v[b], tile.u[c], tile.v[c]
    det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    for k in range(pu.size):
        x, y = pu.flat[k], pv.flat[k]
        l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det
        l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det
        l3 = 1 - l1 - l2
        inside = np.flatnonzero((l1 >= -1e-9) & (l2 >= -1e-9) & (l3 >= -1e-9))
        if inside.size:
            t = inside[0]
            out.flat[k] = l1[t] * tile.heights[a[t]] + l2[t] * tile.heights[b[t]] + l3[t] * tile.heights[c[t]]
    return out
