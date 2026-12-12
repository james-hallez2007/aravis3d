"""Per-route numbers computed from the terrain: length, height gain, steepness, aspect mix.

These feed the route panel, the search filters and the topo writer. They describe terrain only:
they never say whether a slope is safe.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer

from .settings import DATA_WORK, WEB_DATA

STEP_M = 5.0
SECTORS = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")
# Lambert-93 grid north is rotated from true north by n * (longitude - 3 deg): about 2.5 deg in the Aravis.
LAMBERT93_CONE = 0.7256077650
LAMBERT93_MERIDIAN = 3.0


def densify(xy: np.ndarray, step: float = STEP_M) -> np.ndarray:
    """Points every `step` metres along a polyline given in metres (n x 2)."""
    seg = np.diff(xy, axis=0)
    lengths = np.hypot(seg[:, 0], seg[:, 1])
    cum = np.concatenate([[0.0], np.cumsum(lengths)])
    if cum[-1] == 0:
        return xy[:1]
    d = np.arange(0.0, cum[-1], step)
    d = np.append(d, cum[-1])
    return np.column_stack([np.interp(d, cum, xy[:, 0]), np.interp(d, cum, xy[:, 1])])


def sample_raster(src: rasterio.io.DatasetReader, xy: np.ndarray) -> np.ndarray:
    """Bilinear sampling of band 1 at map coordinates; NaN outside or on nodata."""
    inv = ~src.transform
    cols = inv.a * xy[:, 0] + inv.b * xy[:, 1] + inv.c - 0.5  # fractional pixel coordinates,
    rows = inv.d * xy[:, 0] + inv.e * xy[:, 1] + inv.f - 0.5  # measured from pixel centres
    c0 = max(0, int(np.floor(cols.min())) - 1)
    r0 = max(0, int(np.floor(rows.min())) - 1)
    c1 = min(src.width, int(np.ceil(cols.max())) + 2)
    r1 = min(src.height, int(np.ceil(rows.max())) + 2)
    if c1 <= c0 or r1 <= r0:
        return np.full(len(xy), np.nan)
    win = rasterio.windows.Window(c0, r0, c1 - c0, r1 - r0)
    data = src.read(1, window=win, masked=True).astype("float64").filled(np.nan)
    data[data < -500] = np.nan  # "no data" markers such as -99999
    lc, lr = cols - c0, rows - r0
    x0 = np.clip(np.floor(lc).astype(int), 0, data.shape[1] - 1)
    y0 = np.clip(np.floor(lr).astype(int), 0, data.shape[0] - 1)
    x1 = np.clip(x0 + 1, 0, data.shape[1] - 1)
    y1 = np.clip(y0 + 1, 0, data.shape[0] - 1)
    fx, fy = np.clip(lc - x0, 0, 1), np.clip(lr - y0, 0, 1)
    top = data[y0, x0] * (1 - fx) + data[y0, x1] * fx
    bot = data[y1, x0] * (1 - fx) + data[y1, x1] * fx
    return top * (1 - fy) + bot * fy


def rolling_max_mean(values: np.ndarray, window_m: float, step: float = STEP_M) -> float:
    n = max(1, int(round(window_m / step)))
    v = values[~np.isnan(values)]
    if len(v) == 0:
        return float("nan")
    if len(v) < n:
        return float(v.mean())
    kernel = np.ones(n) / n
    return float(np.convolve(v, kernel, mode="valid").max())


def route_metrics(coords_lonlat: list[list[float]], dem: Path, slope: Path, aspect: Path) -> dict:
    with rasterio.open(dem) as d, rasterio.open(slope) as s, rasterio.open(aspect) as a:
        to_map = Transformer.from_crs("EPSG:4326", d.crs, always_xy=True)
        x, y = to_map.transform([c[0] for c in coords_lonlat], [c[1] for c in coords_lonlat])
        pts = densify(np.column_stack([x, y]))
        z = sample_raster(d, pts)
        sl = sample_raster(s, pts)
        asp = sample_raster(a, pts)
        if d.crs and d.crs.to_epsg() == 2154:  # turn grid aspect into true (compass) aspect
            mean_lon = float(np.mean([c[0] for c in coords_lonlat]))
            asp = (asp + LAMBERT93_CONE * (mean_lon - LAMBERT93_MERIDIAN)) % 360
    return summarise(pts, z, sl, asp)


def summarise(pts: np.ndarray, z: np.ndarray, sl: np.ndarray, asp: np.ndarray) -> dict:
    """The route numbers from samples every STEP_M metres: positions (m), heights, slopes and true aspects."""
    seg = np.hypot(*np.diff(pts, axis=0).T)
    dz = np.diff(z)
    valid_slope = sl[~np.isnan(sl)]
    sectors = {k: 0 for k in SECTORS}
    steep = (~np.isnan(asp)) & (sl >= 20)
    for v in asp[steep]:
        sectors[SECTORS[int(((v + 22.5) % 360) // 45)]] += 1
    total = sum(sectors.values()) or 1

    def r(v, nd=0):
        return None if v is None or (isinstance(v, float) and math.isnan(v)) else round(float(v), nd) if nd else int(round(float(v)))

    return {
        "length_m": r(seg.sum()),
        "gain_up_m": r(np.nansum(np.where(dz > 0, dz, 0))),
        "gain_down_m": r(np.nansum(np.where(dz < 0, -dz, 0))),
        "alt_min_m": r(np.nanmin(z)) if np.isfinite(z).any() else None,
        "alt_max_m": r(np.nanmax(z)) if np.isfinite(z).any() else None,
        "max_slope_30m_deg": r(rolling_max_mean(sl, 30), 1),
        "max_slope_100m_deg": r(rolling_max_mean(sl, 100), 1),
        "share_over_35_deg": r((valid_slope >= 35).mean(), 3) if len(valid_slope) else None,
        "share_over_40_deg": r((valid_slope >= 40).mean(), 3) if len(valid_slope) else None,
        "aspect_mix": {k: round(v / total, 3) for k, v in sectors.items() if v},
    }


DRAPE_STEP_M = 15.0


def drape(coords_lonlat: list[list[float]], dem: Path, step: float = DRAPE_STEP_M) -> list[list[float]]:
    """The line resampled every `step` metres with terrain heights: [lon, lat, height_m].

    The viewer uses the heights to draw a faint copy of the parts hidden behind a ridge.
    """
    with rasterio.open(dem) as d:
        to_map = Transformer.from_crs("EPSG:4326", d.crs, always_xy=True)
        to_ll = Transformer.from_crs(d.crs, "EPSG:4326", always_xy=True)
        x, y = to_map.transform([c[0] for c in coords_lonlat], [c[1] for c in coords_lonlat])
        pts = densify(np.column_stack([x, y]), step)
        z = sample_raster(d, pts)
    lon, lat = to_ll.transform(pts[:, 0], pts[:, 1])
    out = []
    for lo, la, h in zip(lon, lat, z):
        out.append([round(float(lo), 6), round(float(la), 6)] + ([round(float(h), 1)] if np.isfinite(h) else []))
    if any(len(c) == 2 for c in out):  # some points off the terrain: keep the line flat rather than half-draped
        out = [c[:2] for c in out]
    return out


def run(resolution: float = 1.0) -> None:
    dem = DATA_WORK / f"mnt_{resolution:g}m.vrt"
    slope = DATA_WORK / f"slope_{resolution:g}m.tif"
    aspect = DATA_WORK / f"aspect_{resolution:g}m.tif"
    for p in (dem, slope, aspect):
        if not p.exists():
            raise SystemExit(f"Missing {p}. Run `python -m aravis terrain` first.")
    path = WEB_DATA / "routes.geojson"
    fc = json.loads(path.read_text(encoding="utf-8"))
    for f in fc["features"]:
        coords = f["geometry"]["coordinates"]
        f["properties"]["metrics"] = route_metrics(coords, dem, slope, aspect)
        f["geometry"]["coordinates"] = drape(coords, dem)
    path.write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
    print(f"Added terrain metrics and heights to {len(fc['features'])} route lines in {path}")
