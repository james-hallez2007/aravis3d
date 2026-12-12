"""Route heights and steepness recomputed from full-resolution LiDAR HD, checked before they replace anything.

    python -m aravis metrics-v2            # writes data/work/routes.next.geojson + a comparison report
    python -m aravis metrics-v2 --apply    # after checking the report: replaces web/public/data/routes.geojson (backup kept)

The first metrics came from a 2 m raster made from Mapterhorn zoom 15 (about 1.7 m pixels, smoothed).
This version samples Mapterhorn zoom 16 (0.83 m pixels, the same LiDAR HD) straight along each line:
heights every 5 m, slope and aspect by Horn's method on a 1 m stencil in Lambert-93 (the same maths
as the slope raster). Route heights stay IGN69 altitudes (what maps, signs and GPS units show);
the viewer adds RAF20 itself where it needs ellipsoid heights.
"""
from __future__ import annotations

import json
import shutil
import time

import numpy as np
from pyproj import Transformer

from . import geoid
from .metrics import DRAPE_STEP_M, LAMBERT93_CONE, LAMBERT93_MERIDIAN, STEP_M, densify, summarise
from .settings import DATA_WORK, ROOT, WEB_DATA

NEXT = DATA_WORK / "routes.next.geojson"
REPORT = DATA_WORK / "route_metrics_comparison.txt"
TO_L93 = Transformer.from_crs("EPSG:4326", "EPSG:2154", always_xy=True)
TO_WGS = Transformer.from_crs("EPSG:2154", "EPSG:4326", always_xy=True)
OFFSETS = [(-1, 1), (0, 1), (1, 1), (-1, 0), (0, 0), (1, 0), (-1, -1), (0, -1), (1, -1)]  # a b c / d e f / g h i


def heights_l93(src, zoom: int, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    lon, lat = TO_WGS.transform(x, y)
    return src.points(zoom, np.asarray(lon), np.asarray(lat))


def horn_at(src, zoom: int, x: np.ndarray, y: np.ndarray, step: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Height, slope (degrees) and true aspect (degrees) at Lambert-93 points, from a 3 x 3 stencil `step` metres apart."""
    xs = np.concatenate([x + dx * step for dx, _ in OFFSETS])
    ys = np.concatenate([y + dy * step for _, dy in OFFSETS])
    a, b, c, d, e, f, g, h, i = heights_l93(src, zoom, xs, ys).reshape(9, -1)
    dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * step)
    dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) / (8 * step)  # same sign convention as terrain.horn (rows north to south)
    slope = np.degrees(np.arctan(np.hypot(dzdx, dzdy)))
    aspect = (np.degrees(np.arctan2(-dzdx, dzdy)) + 360.0) % 360.0
    aspect[(dzdx == 0) & (dzdy == 0)] = np.nan
    lon, _ = TO_WGS.transform(x, y)
    aspect = (aspect + LAMBERT93_CONE * (np.asarray(lon) - LAMBERT93_MERIDIAN)) % 360  # grid north -> true north
    return e, slope, aspect


def route_metrics_v2(src, coords: list[list[float]], zoom: int, step: float) -> dict:
    x, y = TO_L93.transform([c[0] for c in coords], [c[1] for c in coords])
    pts = densify(np.column_stack([x, y]), STEP_M)
    z, sl, asp = horn_at(src, zoom, pts[:, 0], pts[:, 1], step)
    return summarise(pts, z, sl, asp)


def drape_v2(src, coords: list[list[float]], zoom: int) -> list[list[float]]:
    """[lon, lat, IGN69 altitude] along the line. An already draped line keeps its points; a flat one gets a point every 15 m."""
    if all(len(c) > 2 for c in coords):
        lon = np.array([c[0] for c in coords])
        lat = np.array([c[1] for c in coords])
    else:
        x, y = TO_L93.transform([c[0] for c in coords], [c[1] for c in coords])
        pts = densify(np.column_stack([x, y]), DRAPE_STEP_M)
        lon, lat = (np.asarray(v) for v in TO_WGS.transform(pts[:, 0], pts[:, 1]))
    h = src.points(zoom, lon, lat)
    return [[round(float(a), 6), round(float(b), 6), round(float(c), 1)] for a, b, c in zip(lon, lat, h)]


def alignment(tiles, coords: list[list[float]]) -> tuple[np.ndarray, list[int]]:
    """Route height + RAF20 minus the pre-built terrain surface, where the line crosses built tiles."""
    diffs, levels = [], []
    for lon, lat, h in coords:
        where = tiles.deepest(lon, lat)
        if where is None:
            continue
        level, x, y = where
        t = tiles.height(level, x, y, np.array([lon]), np.array([lat]))[0]
        diffs.append(h + float(geoid.undulation(lon, lat)) - t)
        levels.append(level)
    return np.array(diffs), levels


KEYS = [("length_m", "length", "m"), ("gain_up_m", "gain up", "m"), ("alt_max_m", "highest point", "m"),
        ("alt_min_m", "lowest point", "m"), ("max_slope_30m_deg", "steepest 30 m", "deg"),
        ("max_slope_100m_deg", "steepest 100 m", "deg"), ("share_over_35_deg", "share over 35 deg", "")]


def run(zoom: int = 16, step: float = 1.0, apply: bool = False) -> None:
    current = WEB_DATA / "routes.geojson"
    if apply:
        return apply_next(current)
    from .terrain_tiles import Source
    from .validate_terrain import Tiles

    fc = json.loads(current.read_text(encoding="utf-8"))
    feats = [f for f in fc["features"] if f["geometry"]["type"] == "LineString"]
    print(f"{len(feats)} route lines in {current.relative_to(ROOT)}; LiDAR HD from Mapterhorn zoom {zoom}, slope stencil {step:g} m")
    src = Source(keep=96)
    tiles = Tiles()
    new_fc = json.loads(json.dumps(fc))
    rows, align, align_levels = [], [], []
    t0 = time.time()
    lines = [f for f in new_fc["features"] if f["geometry"]["type"] == "LineString"]
    for i, f in enumerate(lines, 1):
        coords = f["geometry"]["coordinates"]
        old = f["properties"].get("metrics") or {}
        m = route_metrics_v2(src, coords, zoom, step)
        m["source"] = f"IGN LiDAR HD via Mapterhorn zoom {zoom}, Horn {step:g} m stencil, samples every {STEP_M:g} m"
        f["properties"]["metrics"] = m
        f["geometry"]["coordinates"] = drape_v2(src, coords, zoom)
        if tiles.found:
            d, lv = alignment(tiles, f["geometry"]["coordinates"])
            align.append(d)
            align_levels += lv
        rows.append((f["properties"].get("id"), f["properties"].get("title", ""), old, m))
        if i % 10 == 0 or i == len(lines):
            print(f"  {i}/{len(lines)} lines ({time.time() - t0:.0f} s)")
    new_fc["metrics_source"] = lines[0]["properties"]["metrics"]["source"] if lines else ""
    NEXT.parent.mkdir(parents=True, exist_ok=True)
    NEXT.write_text(json.dumps(new_fc, ensure_ascii=False), encoding="utf-8")
    write_report(rows, align, align_levels, len(feats))
    print(f"\nWrote {NEXT.relative_to(ROOT)} and {REPORT.relative_to(ROOT)}. Nothing in the map has changed yet.")
    print("Read the report; if it looks right: python -m aravis metrics-v2 --apply")


def write_report(rows, align, align_levels, n_lines: int) -> None:
    out = [f"Route metrics: new (LiDAR HD, full resolution) against current, {time.strftime('%Y-%m-%d %H:%M')}",
           f"Route lines: {n_lines} before, {len(rows)} after (all kept)", ""]
    with_old = [r for r in rows if r[2]]
    out.append(f"Changes over {len(with_old)} lines that had metrics (new - current):")
    for key, label, unit in KEYS:
        d = np.array([r[3][key] - r[2][key] for r in with_old if r[2].get(key) is not None and r[3].get(key) is not None], dtype=float)
        if not len(d):
            continue
        scale = 100 if key.startswith("share") else 1
        u = "%" if key.startswith("share") else unit
        out.append(f"  {label:18} median {np.median(d) * scale:+7.1f} {u:3}  95% within {np.percentile(np.abs(d), 95) * scale:6.1f} {u:3}  "
                   f"largest {d[np.argmax(np.abs(d))] * scale:+7.1f} {u}")
    out.append("")
    flagged = []
    for rid, title, old, new in with_old:
        why = []
        if old.get("max_slope_30m_deg") is not None and new.get("max_slope_30m_deg") is not None and abs(new["max_slope_30m_deg"] - old["max_slope_30m_deg"]) > 3:
            why.append(f"steepest 30 m {old['max_slope_30m_deg']:.1f} -> {new['max_slope_30m_deg']:.1f} deg")
        if old.get("alt_max_m") is not None and new.get("alt_max_m") is not None and abs(new["alt_max_m"] - old["alt_max_m"]) > 10:
            why.append(f"highest point {old['alt_max_m']} -> {new['alt_max_m']} m")
        if old.get("gain_up_m") and new.get("gain_up_m") is not None and abs(new["gain_up_m"] - old["gain_up_m"]) > 0.15 * old["gain_up_m"] + 20:
            why.append(f"gain {old['gain_up_m']} -> {new['gain_up_m']} m")
        if why:
            flagged.append(f"  {title[:60]} ({rid}): " + "; ".join(why))
    out.append(f"Lines with a large change ({len(flagged)}): steepest 30 m by more than 3 deg, highest point by more than 10 m, or gain by more than 15 %")
    out += flagged or ["  none"]
    out.append("")
    if align:
        d = np.concatenate(align)
        out.append("Alignment with the pre-built terrain (route altitude + RAF20 - terrain surface), where lines cross built tiles:")
        out.append(f"  {len(d)} points; median {np.median(d):+.2f} m, 95% within {np.percentile(np.abs(d), 95):.2f} m, largest {d[np.argmax(np.abs(d))]:+.2f} m")
        levels = np.array(align_levels)
        for lv in sorted(set(align_levels)):
            dl = d[levels == lv]
            out.append(f"  on level {lv} tiles: {len(dl)} points, 95% within {np.percentile(np.abs(dl), 95):.2f} m")
        out.append("  (without the RAF20 correction every point would be about 51 m under the terrain)")
    else:
        out.append("Alignment: no pre-built terrain tiles yet (run python -m aravis terrain-tiles).")
    text = "\n".join(out) + "\n"
    REPORT.write_text(text, encoding="utf-8")
    print("\n" + text)


def apply_next(current) -> None:
    if not NEXT.exists():
        raise SystemExit("Run python -m aravis metrics-v2 first (without --apply).")
    old = json.loads(current.read_text(encoding="utf-8"))
    new = json.loads(NEXT.read_text(encoding="utf-8"))
    ids_old = [f["properties"].get("id") for f in old["features"]]
    ids_new = [f["properties"].get("id") for f in new["features"]]
    if ids_old != ids_new:
        raise SystemExit(f"{NEXT.name} does not hold the same {len(ids_old)} routes as {current.name}: run metrics-v2 again.")
    backup = current.with_name(f"routes.backup-{time.strftime('%Y%m%d-%H%M')}.geojson")
    shutil.copy2(current, backup)
    shutil.copy2(NEXT, current)
    print(f"Replaced {current.relative_to(ROOT)} ({len(ids_new)} route lines). Previous version kept as {backup.name}")
