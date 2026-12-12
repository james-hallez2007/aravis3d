"""Checks the pre-built terrain tiles and writes a report (data/work/terrain_validation.txt).

    python -m aravis validate-terrain

1. Height reference: N from our RAF20 sampler vs PROJ with the same grid, at the villages and summits.
2. Tiles: every tile decodes, heights are plausible, triangles face up, normals are unit vectors facing up.
3. Seams: tiles of the same level share identical edge vertices; a tile's edges against its parent's surface.
4. Accuracy: terrain heights (back in IGN69) against the full-resolution LiDAR HD heights (Mapterhorn zoom 17).
5. Summits: highest terrain point within 15 m of each summit against LiDAR HD and published altitudes.
"""
from __future__ import annotations

import json
import math
import time
import unicodedata
from pathlib import Path

import numpy as np

from . import geoid, qmesh, terrain_tiles as tt
from .settings import DATA_WORK, ROOT, WEB_DATA

REPORT = DATA_WORK / "terrain_validation.txt"
RADIUS_M = 15.0

# Published altitudes in metres (sources differ by 1-3 m on some summits; all values are kept). Same list as Phase 0.
SUMMITS = [
    ("Pointe Percée", ["pointe percee"], [2750, 2753]),
    ("La Grande Balmaz", ["la grande balmaz", "grande balmaz"], [2616]),
    ("La Roualle", ["la roualle", "roualle"], [2589]),
    ("Mont Charvet", ["mont charvet"], [2538]),
    ("Tête Pelouse", ["tete pelouse"], [2537]),
    ("Mont Fleuri", ["mont fleuri"], [2511]),
    ("Pointe de Tardevant", ["pointe de tardevant", "tardevant"], [2501]),
    ("Roche Perfia", ["roche perfia"], [2499]),
    ("L'Étale", ["l'etale", "etale", "l etale"], [2483, 2484]),
    ("Mont Charvin", ["mont charvin"], [2407, 2409]),
    ("Pointe de Merdassier", ["pointe de merdassier"], [2313]),
    ("Pointe de Mandallaz", ["pointe de mandallaz", "pointe de la mandallaz", "les trois aiguilles"], [2277]),
    ("Montagne de Sulens", ["montagne de sulens", "sulens", "le sulens"], [1839]),
]
VILLAGES = [("La Clusaz (village)", 6.4237, 45.9046), ("Manigod (village)", 6.3703, 45.8617)]

LINES: list[str] = []


def say(line: str = "") -> None:
    print(line, flush=True)
    LINES.append(line)


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return " ".join(s.replace("’", "'").replace("-", " ").split())


def find_summits() -> list[dict]:
    """The summits of the list, located from osm.geojson (with config/place_fixes.json applied)."""
    path = WEB_DATA / "osm.geojson"
    if not path.exists():
        say(f"  {path} is missing: summits skipped (run python -m aravis osm)")
        return []
    peaks = [f for f in json.loads(path.read_text(encoding="utf-8"))["features"]
             if f["geometry"]["type"] == "Point" and f["properties"].get("natural") == "peak" and f["properties"].get("name")]
    out = []
    for name, aliases, published in SUMMITS:
        hits = [f for f in peaks if norm(f["properties"]["name"]) in aliases]
        if not hits:
            say(f"  not found in osm.geojson: {name}")
            continue
        lon, lat = hits[0]["geometry"]["coordinates"][:2]
        out.append({"name": name, "lon": lon, "lat": lat, "published": published, "fixed": bool(hits[0]["properties"].get("position_fixed"))})
    return out


# ---------------------------------------------------------------- tile access

class Tiles:
    def __init__(self, out: Path = tt.OUT):
        self.out = out
        self.found = tt.scan(out)
        self.sets = {level: set(tiles) for level, tiles in self.found.items()}
        self.cache: dict[tuple[int, int, int], qmesh.Tile] = {}

    def get(self, level: int, x: int, y: int) -> qmesh.Tile | None:
        key = (level, x, y)
        if key not in self.cache:
            if (x, y) not in self.sets.get(level, ()):
                return None
            if len(self.cache) > 4000:
                self.cache.clear()
            self.cache[key] = qmesh.decode(tt.tile_path(level, x, y, self.out).read_bytes())
        return self.cache[key]

    def deepest(self, lon: float, lat: float) -> tuple[int, int, int] | None:
        for level in sorted(self.found, reverse=True):
            w = tt.tile_deg(level)
            x, y = math.floor((lon + 180) / w), math.floor((lat + 90) / w)
            if (x, y) in self.sets[level]:
                return level, x, y
        return None

    def height(self, level: int, x: int, y: int, lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
        """Ellipsoid height of the tile's surface at these positions (inside the tile)."""
        t = self.get(level, x, y)
        w, s, e, n = tt.tile_rect(level, x, y)
        return qmesh.interpolate(t, (np.asarray(lons) - w) / (e - w), (np.asarray(lats) - s) / (n - s))


def disc(lon: float, lat: float, radius: float, step: float) -> tuple[np.ndarray, np.ndarray]:
    """Points every `step` metres within `radius` metres of (lon, lat)."""
    k = np.arange(-radius, radius + step / 2, step)
    dx, dy = np.meshgrid(k, k)
    inside = dx**2 + dy**2 <= radius**2
    return (lon + dx[inside] / (111_320 * math.cos(math.radians(lat))), lat + dy[inside] / 111_320)


# ---------------------------------------------------------------- the checks

def check_datum(summits: list[dict]) -> None:
    say("1. Height reference: ellipsoid height = IGN69 altitude + N (RAF20)")
    pts = VILLAGES + [(s["name"], s["lon"], s["lat"]) for s in summits]
    worst, ns = 0.0, []
    try:
        for name, lon, lat in pts:
            n = float(geoid.undulation(lon, lat))
            p = geoid.proj_to_ellipsoid(lon, lat, 0.0)
            worst = max(worst, abs(n - p))
            ns.append(n)
            say(f"   {name:24} N = {n:7.3f} m   PROJ (RAF20) {p:7.3f} m")
        say(f"   largest difference from PROJ: {worst * 1000:.3f} mm")
    except Exception as e:  # noqa: BLE001
        say(f"   PROJ check not possible here ({e}); N values: " + ", ".join(f"{geoid.undulation(lo, la):.3f}" for _, lo, la in pts))
        ns = [float(geoid.undulation(lo, la)) for _, lo, la in pts]
    box = np.array([[6.25, 45.77], [6.58, 46.02], [6.25, 46.02], [6.58, 45.77]])
    nb = geoid.undulation(box[:, 0], box[:, 1])
    say(f"   N over the Aravis box: {nb.min():.2f} to {nb.max():.2f} m (one fixed 51 m offset would be off by up to {max(abs(nb - 51)):.2f} m)")
    say()


def check_tiles(t: Tiles) -> dict:
    say("2. Tiles")
    if not t.found:
        say(f"   no tiles in {t.out}: run python -m aravis terrain-tiles --area test")
        return {}
    bad = 0
    stats = {}
    for level in sorted(t.found):
        tiles = t.found[level]
        verts, sizes, steep, cw = [], [], 0, 0
        for x, y in tiles:
            path = tt.tile_path(level, x, y, t.out)
            try:
                q = t.get(level, x, y)
            except Exception as e:  # noqa: BLE001
                bad += 1
                say(f"   cannot read {path}: {e}")
                continue
            sizes.append(path.stat().st_size)
            verts.append(len(q.u))
            if not (300 < q.min_height < 5000 and q.min_height <= q.max_height < 5200) or q.normals is None:
                bad += 1
                say(f"   suspicious tile {level}/{x}/{y}: heights {q.min_height:.1f}-{q.max_height:.1f}, normals {'yes' if q.normals is not None else 'no'}")
                continue
            a, b, c = q.triangles[:, 0], q.triangles[:, 1], q.triangles[:, 2]
            cross = (q.u[b] - q.u[a]) * (q.v[c] - q.v[a]) - (q.v[b] - q.v[a]) * (q.u[c] - q.u[a])
            cw += int((cross <= 0).sum())
            w, s, e, n = tt.tile_rect(level, x, y)
            lon = np.radians(w + q.u / 32767 * (e - w))
            lat = np.radians(s + q.v / 32767 * (n - s))
            up = np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], axis=1)
            steep += int((np.einsum("ij,ij->i", q.normals, up) < math.cos(math.radians(80))).sum())
        if verts:
            v, sz = np.array(verts), np.array(sizes)
            stats[level] = {"tiles": len(tiles), "vertices": float(v.mean()), "kb": float(sz.mean() / 1024)}
            say(f"   level {level:2}: {len(tiles):6} tiles, {v.mean():6.0f} vertices on average (max {v.max()}), "
                f"{sz.mean() / 1024:5.1f} KB each, {sz.sum() / 1e6:7.1f} MB; triangles facing down: {cw}; "
                f"vertices steeper than 80 degrees: {steep}")
    say(f"   unreadable or suspicious tiles: {bad}")
    say()
    return stats


def check_seams(t: Tiles, max_pairs: int = 3000) -> None:
    say("3. Seams")
    rng = np.random.default_rng(1)
    for level in sorted(t.found):
        have = t.sets[level]
        pairs = [((x, y), (x + 1, y)) for x, y in have if (x + 1, y) in have] + \
                [((x, y), (x, y + 1)) for x, y in have if (x, y + 1) in have]
        if not pairs:
            continue
        if len(pairs) > max_pairs:
            pairs = [pairs[i] for i in rng.choice(len(pairs), max_pairs, replace=False)]
        mismatch, worst = 0, 0.0
        for (x0, y0), (x1, y1) in pairs:
            a, b = t.get(level, x0, y0), t.get(level, x1, y1)
            if x1 != x0:  # a's east edge against b's west edge, along v
                ka = dict(zip(a.v[a.east].tolist(), a.heights[a.east].tolist()))
                kb = dict(zip(b.v[b.west].tolist(), b.heights[b.west].tolist()))
            else:  # a's north edge against b's south edge, along u
                ka = dict(zip(a.u[a.north].tolist(), a.heights[a.north].tolist()))
                kb = dict(zip(b.u[b.south].tolist(), b.heights[b.south].tolist()))
            if ka.keys() != kb.keys():
                mismatch += 1
                if mismatch <= 2:  # details for the report, to understand any mismatch
                    only_a = sorted(set(ka) - set(kb))[:4]
                    only_b = sorted(set(kb) - set(ka))[:4]
                    say(f"     e.g. {level}/{x0}/{y0} | {level}/{x1}/{y1}: positions only in the first {only_a}, only in the second {only_b} "
                        f"(of {len(ka)} and {len(kb)} edge vertices)")
                continue
            worst = max(worst, max(abs(ka[k] - kb[k]) for k in ka))
        say(f"   level {level:2}, same level: {len(pairs)} shared edges checked, {mismatch} with different vertices, "
            f"largest height step {worst * 100:.1f} cm")
    # across levels: a tile's edge vertices against its parent's surface (Cesium hides the rest with skirts)
    for level in sorted(t.found):
        if level - 1 not in t.found:
            continue
        tiles = list(t.sets[level])
        sample = [tiles[i] for i in rng.choice(len(tiles), min(300, len(tiles)), replace=False)]
        diffs = []
        for x, y in sample:
            if (x // 2, y // 2) not in t.sets[level - 1]:
                continue
            c = t.get(level, x, y)
            edge = np.unique(np.concatenate([c.west, c.south, c.east, c.north]))
            w, s, e, n = tt.tile_rect(level, x, y)
            lons = w + c.u[edge] / 32767 * (e - w)
            lats = s + c.v[edge] / 32767 * (n - s)
            ph = t.height(level - 1, x // 2, y // 2, lons, lats)
            diffs.append(np.abs(c.heights[edge] - ph))
        if diffs:
            d = np.concatenate(diffs)
            d = d[np.isfinite(d)]
            say(f"   level {level:2} against level {level - 1}: edge steps median {np.median(d):.2f} m, 95% under {np.percentile(d, 95):.2f} m, "
                f"max {d.max():.2f} m (level {level - 1} error budget {tt.params_from_config().threshold(level - 1):.2f} m, "
                f"Cesium hides steps with skirts {tt.level_error(level) * 5:.1f} m deep)")
    say()


def check_accuracy(t: Tiles, tiles_per_level: int = 12, points: int = 80) -> None:
    say("4. Accuracy against LiDAR HD (Mapterhorn zoom 17, 0.5 m), terrain heights converted back to IGN69")
    src = tt.Source()
    rng = np.random.default_rng(2)
    for level in sorted(t.found):
        tiles = t.found[level]
        pick = [tiles[i] for i in rng.choice(len(tiles), min(tiles_per_level, len(tiles)), replace=False)]
        errs = []
        for x, y in pick:
            w, s, e, n = tt.tile_rect(level, x, y)
            lons = w + rng.uniform(0.01, 0.99, points) * (e - w)
            lats = s + rng.uniform(0.01, 0.99, points) * (n - s)
            mesh = t.height(level, x, y, lons, lats) - geoid.undulation(lons, lats)
            ref = src.points(17, lons, lats)
            errs.append(mesh - ref)
        d = np.concatenate(errs)
        d = d[np.isfinite(d)]
        say(f"   level {level:2}: {len(d)} points, mean {d.mean():+.2f} m, RMS {np.sqrt((d ** 2).mean()):.2f} m, "
            f"95% within {np.percentile(np.abs(d), 95):.2f} m, max {np.abs(d).max():.2f} m")
    say("   (a terrain level is shown only from far enough that its error stays under 2 screen pixels)")
    say()


def check_summits(t: Tiles, summits: list[dict]) -> list[dict]:
    say(f"5. Summits: highest point within {RADIUS_M:.0f} m of the summit, IGN69 metres")
    src = tt.Source()
    rows = []
    say(f"   {'summit':22} {'published':>10} {'LiDAR HD':>9} {'new terrain':>12} {'level':>6} {'new-LiDAR':>10} {'new-published':>14}")
    for s in summits:
        lons, lats = disc(s["lon"], s["lat"], RADIUS_M, 1.0)
        lidar = float(np.max(src.points(17, lons, lats)))
        where = t.deepest(s["lon"], s["lat"])
        pub = s["published"]
        pub_txt = "/".join(str(p) for p in pub)
        if where is None:
            say(f"   {s['name']:22} {pub_txt:>10} {lidar:9.1f} {'not built':>12}")
            rows.append({**s, "lidar": lidar, "terrain": None})
            continue
        level, x, y = where
        w, so, e, n = tt.tile_rect(level, x, y)
        inside = (lons >= w) & (lons <= e) & (lats >= so) & (lats <= n)
        mesh = t.height(level, x, y, lons[inside], lats[inside]) - geoid.undulation(lons[inside], lats[inside])
        top = float(np.nanmax(mesh))
        d_pub = min((top - p for p in pub), key=abs)
        say(f"   {s['name']:22} {pub_txt:>10} {lidar:9.1f} {top:12.1f} {level:6} {top - lidar:+10.1f} {d_pub:+14.1f}"
            + ("   (position corrected)" if s.get("fixed") else ""))
        rows.append({**s, "lidar": lidar, "terrain": top, "level": level})
    done = [r for r in rows if r["terrain"] is not None]
    if done:
        d = np.array([r["terrain"] - r["lidar"] for r in done])
        say(f"   {len(done)} summits on built tiles: terrain - LiDAR mean {d.mean():+.2f} m, largest {d[np.argmax(np.abs(d))]:+.2f} m")
    say()
    return rows


def run(out: Path = tt.OUT, report: Path = REPORT) -> None:
    LINES.clear()
    t0 = time.time()
    say(f"Terrain validation, {time.strftime('%Y-%m-%d %H:%M')}")
    info = out / "build.json"
    if info.exists():
        doc = json.loads(info.read_text(encoding="utf-8"))
        say(f"Built areas: {', '.join(f'{k} (levels {v['levels'][0]}-{v['levels'][1]})' for k, v in doc.get('areas', {}).items())}")
        say(f"Settings: {doc.get('params')}")
    say()
    tiles = Tiles(out)
    summits = find_summits()
    check_datum(summits)
    check_tiles(tiles)
    if tiles.found:
        check_seams(tiles)
        check_accuracy(tiles)
        check_summits(tiles, summits)
    say(f"Finished in {time.time() - t0:.0f} s.")
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_text("\n".join(LINES) + "\n", encoding="utf-8")
    print(f"\nReport saved to {report.relative_to(ROOT) if report.is_relative_to(ROOT) else report}")
