"""Corrections to summit positions taken from OpenStreetMap, checked against the LiDAR HD terrain.

    python -m aravis place-fix            # show what would change
    python -m aravis place-fix --apply    # save it (config/place_fixes.json) and update osm.geojson

Phase 0 found the OpenStreetMap point for Roche Perfia in the wrong place: the highest LiDAR point
within 15 m of it is 2478 m, against 2499 m published. The fix moves the point to the summit; the
terrain itself is never changed. `python -m aravis osm` applies the saved fixes on every rebuild.
"""
from __future__ import annotations

import json
import math
import shutil
import time

import numpy as np

from .settings import ROOT, WEB_DATA

FIXES = ROOT / "config" / "place_fixes.json"

# Summits to check: published altitude and an independent reference position.
CANDIDATES = {
    "Roche Perfia": {
        "published_m": 2499,
        "reference": [6.51361, 45.91444],
        "reference_source": "Wikipedia (45°54′52″N, 06°30′49″E)",
    },
}
SEARCH_M = 400.0  # how far from the reference (and from the OpenStreetMap point) to look for the summit
TOLERANCE_M = 5.0  # the LiDAR top must be this close to the published altitude


def metres_to_deg(lat: float) -> tuple[float, float]:
    return 1 / (111_320 * math.cos(math.radians(lat))), 1 / 111_320


def highest(src, lon: float, lat: float, radius: float, step: float) -> tuple[float, float, float, float]:
    """(lon, lat, height, distance from the centre in m) of the highest LiDAR point within `radius` metres."""
    kx, ky = metres_to_deg(lat)
    k = np.arange(-radius, radius + step / 2, step)
    lons, lats = lon + k * kx, lat + k * ky
    h = src.grid(17, lons, lats)  # rows follow `lats` (south to north), columns follow `lons`
    dx, dy = np.meshgrid(k, k)
    h = np.where(dx**2 + dy**2 <= radius**2, h, -np.inf)
    r, c = np.unravel_index(np.argmax(h), h.shape)
    return float(lons[c]), float(lats[r]), float(h[r, c]), float(math.hypot(k[c], k[r]))


def summit_near(src, lon: float, lat: float) -> tuple[float, float, float, bool]:
    """Coarse search (2 m) then fine (0.5 m). The last value says whether it is a real top, not the edge of the search."""
    lo, la, _, dist = highest(src, lon, lat, SEARCH_M, 2.0)
    lo, la, h, _ = highest(src, lo, la, 6.0, 0.5)
    return lo, la, h, dist < SEARCH_M - 20


def load_fixes() -> dict:
    return json.loads(FIXES.read_text(encoding="utf-8")) if FIXES.exists() else {}


def apply_fixes(fc: dict, fixes: dict | None = None) -> int:
    """Moves the points listed in config/place_fixes.json. Returns how many were moved."""
    fixes = load_fixes() if fixes is None else fixes
    moved = 0
    for f in fc.get("features", []):
        p = f["properties"]
        fix = fixes.get(p.get("name") or "")
        if not fix or f["geometry"]["type"] != "Point" or p.get("natural") != "peak":
            continue
        f["geometry"]["coordinates"] = list(fix["new"]) + [fix["lidar_m"]]  # with its LiDAR altitude, like drape-osm
        p["position_fixed"] = True
        p["position_source"] = fix["method"]
        moved += 1
    return moved


def run(apply: bool = False) -> None:
    from .terrain_tiles import Source

    path = WEB_DATA / "osm.geojson"
    if not path.exists():
        raise SystemExit(f"{path} is missing: run python -m aravis osm first")
    fc = json.loads(path.read_text(encoding="utf-8"))
    src = Source()
    fixes = load_fixes()
    for name, c in CANDIDATES.items():
        hits = [f for f in fc["features"] if f["properties"].get("name") == name and f["geometry"]["type"] == "Point"]
        if not hits:
            print(f"{name}: not in osm.geojson")
            continue
        f = hits[0]
        old = f["geometry"]["coordinates"][:2]
        if f["properties"].get("position_fixed"):
            old = fixes.get(name, {}).get("old", old)
        _, _, at_old, _ = highest(src, old[0], old[1], 15.0, 0.5)
        print(f"{name}: published {c['published_m']} m")
        print(f"  OpenStreetMap point {old[1]:.5f}, {old[0]:.5f}: highest LiDAR point within 15 m = {at_old:.1f} m")
        options = []
        for label, (lon, lat) in (("reference", c["reference"]), ("OpenStreetMap", old)):
            lo, la, h, real = summit_near(src, lon, lat)
            kx, ky = metres_to_deg(la)
            moved = math.hypot((lo - old[0]) / kx, (la - old[1]) / ky)
            print(f"  top near the {label} position: {la:.5f}, {lo:.5f} at {h:.1f} m, {moved:.0f} m from the OpenStreetMap point"
                  + ("" if real else " (edge of the search: not a summit)"))
            if real:
                options.append((abs(h - c["published_m"]), lo, la, h, label))
        if not options or min(options)[0] > TOLERANCE_M:
            print(f"  no LiDAR top within {TOLERANCE_M:g} m of {c['published_m']} m: nothing changed")
            continue
        _, lo, la, h, label = min(options)
        fixes[name] = {
            "osm_id": f["properties"].get("id") or f["properties"].get("osm_id"),
            "old": [round(old[0], 6), round(old[1], 6)],
            "new": [round(lo, 6), round(la, 6)],
            "lidar_m": round(h, 1),
            "published_m": c["published_m"],
            "method": f"Highest LiDAR HD point within {SEARCH_M:g} m of the {label} position ({c['reference_source']}); "
                      f"{h:.1f} m against {c['published_m']} m published",
            "checked": time.strftime("%Y-%m-%d"),
        }
        print(f"  -> new position {la:.5f}, {lo:.5f} ({h:.1f} m)")
    if not apply:
        print("\nNothing saved. Run again with --apply to save the fix and update osm.geojson.")
        return
    FIXES.write_text(json.dumps(fixes, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    backup = path.with_name(f"osm.backup-{time.strftime('%Y%m%d-%H%M')}.geojson")
    shutil.copy2(path, backup)
    n = apply_fixes(fc, fixes)
    path.write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
    print(f"\nSaved {FIXES.relative_to(ROOT)}; moved {n} point(s) in {path.relative_to(ROOT)} (copy of the old file: {backup.name})")
