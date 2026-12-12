"""Adds LiDAR HD altitudes to the OpenStreetMap features the map draws (summits, huts, pistes, lifts).

    python -m aravis drape-osm

With a height on every point, the map draws lines and dots directly in 3D instead of asking the
browser to fit hundreds of them onto the terrain while it loads (which made moving the map jerky).
Heights are IGN69 altitudes from Mapterhorn zoom 16 (0.8 m LiDAR HD); the viewer adds RAF20 itself.
Lines get a point at least every 15 m so they follow the ground. A copy of the old file is kept.
"""
from __future__ import annotations

import json
import math
import shutil
import time

import numpy as np

from .settings import ROOT, WEB_DATA

STEP_M = 15.0
ZOOM = 16
LIFTS = {"cable_car", "gondola", "mixed_lift", "chair_lift", "drag_lift", "t-bar", "j-bar", "platter", "rope_tow", "magic_carpet"}


def densify(coords: list[list[float]], step: float = STEP_M) -> list[list[float]]:
    """Inserts points so no two are more than `step` metres apart (lon/lat in degrees)."""
    out = [list(coords[0][:2])]
    for (lo0, la0, *_), (lo1, la1, *_) in zip(coords, coords[1:]):
        kx = 111_320 * math.cos(math.radians((la0 + la1) / 2))
        d = math.hypot((lo1 - lo0) * kx, (la1 - la0) * 111_320)
        n = max(1, math.ceil(d / step))
        for i in range(1, n + 1):
            out.append([lo0 + (lo1 - lo0) * i / n, la0 + (la1 - la0) * i / n])
    return out


def wanted(f: dict) -> str | None:
    p, g = f["properties"], f["geometry"]["type"]
    if g == "Point" and p.get("name"):
        return "point"
    if g == "LineString" and p.get("piste:type") == "downhill":
        return "line"
    if g == "LineString" and p.get("aerialway") in LIFTS:
        return "lift"  # a cable runs straight between its stations: heights at the stations only
    return None


def run() -> None:
    from .terrain_tiles import Source

    path = WEB_DATA / "osm.geojson"
    if not path.exists():
        raise SystemExit(f"{path} is missing: run python -m aravis osm first")
    fc = json.loads(path.read_text(encoding="utf-8"))
    src = Source(keep=128)
    t0 = time.time()
    jobs = []
    for f in fc["features"]:
        kind = wanted(f)
        if kind == "point":
            jobs.append((f, [f["geometry"]["coordinates"][:2]]))
        elif kind == "line":
            jobs.append((f, densify(f["geometry"]["coordinates"])))
        elif kind == "lift":
            jobs.append((f, [c[:2] for c in f["geometry"]["coordinates"]]))
    # sample everything at once, sorted by position so each source tile is read once
    flat = [(i, j, c) for i, (_, coords) in enumerate(jobs) for j, c in enumerate(coords)]
    flat.sort(key=lambda t: (round(t[2][0], 2), round(t[2][1], 2)))
    lons = np.array([c[0] for _, _, c in flat])
    lats = np.array([c[1] for _, _, c in flat])
    print(f"{len(jobs)} features, {len(flat)} points: reading LiDAR HD heights (Mapterhorn zoom {ZOOM})...")
    heights = np.empty(len(flat))
    for k in range(0, len(flat), 20_000):
        heights[k:k + 20_000] = src.points(ZOOM, lons[k:k + 20_000], lats[k:k + 20_000])
        print(f"  {min(k + 20_000, len(flat))}/{len(flat)} ({time.time() - t0:.0f} s)")
    result = [[None] * len(coords) for _, coords in jobs]
    for (i, j, c), h in zip(flat, heights):
        result[i][j] = [round(c[0], 6), round(c[1], 6), round(float(h), 1)]
    for (f, _), coords in zip(jobs, result):
        f["geometry"]["coordinates"] = coords[0] if f["geometry"]["type"] == "Point" else coords
    fc["heights"] = f"IGN69 altitudes from IGN LiDAR HD (Mapterhorn zoom {ZOOM}), python -m aravis drape-osm"
    backup = path.with_name(f"osm.backup-{time.strftime('%Y%m%d-%H%M')}.geojson")
    shutil.copy2(path, backup)
    path.write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {path.relative_to(ROOT)} ({time.time() - t0:.0f} s); old file kept as {backup.name}")
