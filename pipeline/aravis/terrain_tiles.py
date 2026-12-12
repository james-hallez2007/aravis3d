"""Pre-built 3D terrain for the map: Cesium quantized-mesh tiles with vertex normals, from the LiDAR HD heights.

Why: the map used to build every terrain tile in the browser from raw height images, which made it lag.
These tiles are built once here and the browser only displays them.

Source: Mapterhorn Terrarium tiles. In France they carry IGN LiDAR HD (Phase 0: same heights as IGN's
0.5 m MNT within 0.01 m RMS over 36,673 points). Heights are IGN69 altitudes; each sample is converted
to a WGS84 ellipsoid height with IGN's RAF20 grid (aravis.geoid), which is what Cesium expects.

Format: quantized-mesh-1.0 with the 'octvertexnormals' extension, geographic tiling (EPSG:4326),
TMS rows, the layout Cesium's CesiumTerrainProvider reads:
    web/public/terrain/layer.json
    web/public/terrain/{level}/{x}/{y}.terrain

Each tile samples a 129 x 129 grid, keeps only the vertices needed to stay within half of Cesium's
error budget for its level (a right-triangulated irregular network), and stores a lighting normal per
vertex computed from the full-resolution grid. Edges shared by two tiles of the same level get exactly
the same vertices on both sides, so there is no crack between them.
"""
from __future__ import annotations

import json
import math
import os
import time
from collections import OrderedDict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import requests

from . import geoid, martini, qmesh
from .mapterhorn import ATTRIBUTION, TILE_PX, decode_terrarium, fetch, tile_xy
from .settings import DATA_RAW, ROOT, area, user_agent

OUT = ROOT / "web" / "public" / "terrain"
CACHE = DATA_RAW / "mapterhorn"
MAX_SOURCE_ZOOM = 17
# Cesium's error budget for a terrain level: its estimate for a 65-sample heightmap in the geographic scheme
# (TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap with 2 tiles at level 0).
LEVEL_ZERO_ERROR = 6378137.0 * 2 * math.pi * 0.25 / (65 * 2)
FORMAT_VERSION = 1


def level_error(level: int) -> float:
    return LEVEL_ZERO_ERROR / 2**level


@dataclass(frozen=True)
class Params:
    grid: int = 129
    max_error_ratio: float = 0.5
    source_zoom_offset: int = 0
    format_version: int = FORMAT_VERSION

    def source_zoom(self, level: int) -> int:
        # zoom level - 1 puts one Mapterhorn pixel per grid step across a 129-sample tile
        return max(0, min(MAX_SOURCE_ZOOM, level - 1 + self.source_zoom_offset))

    def threshold(self, level: int) -> float:
        return self.max_error_ratio * level_error(level)


def params_from_config() -> Params:
    c = area()["terrain_tiles"]
    return Params(int(c.get("grid", 129)), float(c.get("max_error_ratio", 0.5)), int(c.get("source_zoom_offset", 0)))


def area_config(name: str) -> dict:
    areas = area()["terrain_tiles"]["areas"]
    if name not in areas:
        raise SystemExit(f"Unknown area '{name}'. Choose one of: {', '.join(areas)}")
    return areas[name]


# ---------------------------------------------------------------- tile geometry

def tile_deg(level: int) -> float:
    return 180.0 / 2**level


def tile_rect(level: int, x: int, y: int) -> tuple[float, float, float, float]:
    """(west, south, east, north) in degrees of tile (level, x, y), y counted from the south (TMS)."""
    w = tile_deg(level)
    return -180.0 + x * w, -90.0 + y * w, -180.0 + (x + 1) * w, -90.0 + (y + 1) * w


def tiles_touching(level: int, b: dict) -> list[tuple[int, int]]:
    w = tile_deg(level)
    x0, x1 = math.floor((b["west"] + 180) / w), math.ceil((b["east"] + 180) / w) - 1
    y0, y1 = math.floor((b["south"] + 90) / w), math.ceil((b["north"] + 90) / w) - 1
    return [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]


def plan(cfg: dict) -> dict[int, list[tuple[int, int]]]:
    """Every tile of min_level touching the box, then all their descendants down to max_level."""
    lo, hi = int(cfg["min_level"]), int(cfg["max_level"])
    levels = {lo: sorted(tiles_touching(lo, cfg["bbox"]))}
    for level in range(lo + 1, hi + 1):
        levels[level] = sorted((2 * x + dx, 2 * y + dy) for x, y in levels[level - 1] for dx in (0, 1) for dy in (0, 1))
    return levels


def tile_path(level: int, x: int, y: int, out: Path = OUT) -> Path:
    return out / str(level) / str(x) / f"{y}.terrain"


# ---------------------------------------------------------------- heights from Mapterhorn

class Source:
    """Mapterhorn heights at any (lon, lat) grid, from the on-disk tile cache (downloading what is missing)."""

    def __init__(self, cache: Path = CACHE, keep: int = 48, offline: bool = False):
        self.cache = cache
        self.keep = keep
        self.offline = offline
        self.tiles: OrderedDict[tuple[int, int, int], np.ndarray] = OrderedDict()
        self.session: requests.Session | None = None

    def raw(self, z: int, x: int, y: int) -> bytes | None:
        path = self.cache / str(z) / str(x) / f"{y}.webp"
        if path.exists():
            return path.read_bytes() or None
        if self.offline:
            raise FileNotFoundError(path)
        if self.session is None:
            self.session = requests.Session()
            self.session.headers["User-Agent"] = user_agent()
        return fetch(self.session, z, x, y, self.cache)

    def tile(self, z: int, x: int, y: int) -> np.ndarray:
        """512 x 512 heights of tile (z, x, y); where it does not exist, the matching part of the nearest parent."""
        key = (z, x, y)
        hit = self.tiles.get(key)
        if hit is not None:
            self.tiles.move_to_end(key)
            return hit
        h = None
        for up in range(0, z + 1):
            data = self.raw(z - up, x >> up, y >> up)
            if data is None:
                continue
            h = decode_terrarium(data)
            if up:
                n = 2**up
                size = TILE_PX // n
                ox, oy = (x - ((x >> up) << up)) * size, (y - ((y >> up) << up)) * size
                h = np.repeat(np.repeat(h[oy:oy + size, ox:ox + size], n, axis=0), n, axis=1)
            break
        if h is None:
            h = np.zeros((TILE_PX, TILE_PX), dtype=np.float32)
        self.tiles[key] = h
        while len(self.tiles) > self.keep:
            self.tiles.popitem(last=False)
        return h

    def grid(self, z: int, lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
        """Heights (IGN69 metres) at every (lat row, lon column), bilinear between pixel centres."""
        n = 2**z
        gx = (lons + 180.0) / 360.0 * n * TILE_PX - 0.5
        lat_r = np.radians(lats)
        gy = (1.0 - np.arcsinh(np.tan(lat_r)) / math.pi) / 2.0 * n * TILE_PX - 0.5
        x0, y0 = np.floor(gx).astype(np.int64), np.floor(gy).astype(np.int64)
        tx0, tx1 = int(x0.min()) // TILE_PX, int(x0.max() + 1) // TILE_PX
        ty0, ty1 = int(y0.min()) // TILE_PX, int(y0.max() + 1) // TILE_PX
        mosaic = np.empty(((ty1 - ty0 + 1) * TILE_PX, (tx1 - tx0 + 1) * TILE_PX), dtype=np.float32)
        for ty in range(ty0, ty1 + 1):
            for tx in range(tx0, tx1 + 1):
                mosaic[(ty - ty0) * TILE_PX:(ty - ty0 + 1) * TILE_PX, (tx - tx0) * TILE_PX:(tx - tx0 + 1) * TILE_PX] = self.tile(z, tx % n, ty)
        cx, cy = x0 - tx0 * TILE_PX, y0 - ty0 * TILE_PX
        fx, fy = (gx - x0)[None, :], (gy - y0)[:, None]
        m = mosaic.astype(np.float64)
        top = m[np.ix_(cy, cx)] * (1 - fx) + m[np.ix_(cy, cx + 1)] * fx
        bottom = m[np.ix_(cy + 1, cx)] * (1 - fx) + m[np.ix_(cy + 1, cx + 1)] * fx
        return top * (1 - fy) + bottom * fy


    def points(self, z: int, lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
        """Heights (IGN69 metres) at scattered positions, bilinear between pixel centres."""
        lons, lats = np.asarray(lons, dtype=np.float64), np.asarray(lats, dtype=np.float64)
        n = 2**z
        gx = (lons + 180.0) / 360.0 * n * TILE_PX - 0.5
        gy = (1.0 - np.arcsinh(np.tan(np.radians(lats))) / math.pi) / 2.0 * n * TILE_PX - 0.5
        x0, y0 = np.floor(gx).astype(np.int64), np.floor(gy).astype(np.int64)
        fx, fy = gx - x0, gy - y0

        def pixel(px: np.ndarray, py: np.ndarray) -> np.ndarray:
            tx, ty = px // TILE_PX, py // TILE_PX
            out = np.empty(px.shape)
            keys = tx * (n + 1) + ty
            for k in np.unique(keys):
                sel = keys == k
                t = self.tile(z, int(tx[sel][0]) % n, int(ty[sel][0]))
                out[sel] = t[py[sel] - ty[sel][0] * TILE_PX, px[sel] - tx[sel][0] * TILE_PX]
            return out

        top = pixel(x0, y0) * (1 - fx) + pixel(x0 + 1, y0) * fx
        bottom = pixel(x0, y0 + 1) * (1 - fx) + pixel(x0 + 1, y0 + 1) * fx
        return top * (1 - fy) + bottom * fy


def tiles_needed(level: int, tiles: list[tuple[int, int]], p: Params) -> set[tuple[int, int, int]]:
    """The Mapterhorn tiles that cover these terrain tiles (with their neighbours and a one-sample margin)."""
    if not tiles:
        return set()
    z = p.source_zoom(level)
    xs = [t[0] for t in tiles]
    ys = [t[1] for t in tiles]
    w = tile_deg(level)
    west, east = -180 + (min(xs) - 1.1) * w, -180 + (max(xs) + 2.1) * w
    south, north = -90 + (min(ys) - 1.1) * w, -90 + (max(ys) + 2.1) * w
    mx0, my0 = tile_xy(west, north, z)
    mx1, my1 = tile_xy(east, south, z)
    return {(z, x, y) for x in range(int(mx0), int(mx1) + 1) for y in range(int(my0), int(my1) + 1)}


def download(needed: set[tuple[int, int, int]], threads: int = 8, cache: Path = CACHE) -> None:
    missing = sorted(t for t in needed if not (cache / str(t[0]) / str(t[1]) / f"{t[2]}.webp").exists())
    if not missing:
        print(f"  all {len(needed)} Mapterhorn tiles already downloaded")
        return
    print(f"  downloading {len(missing)} Mapterhorn tiles ({len(needed) - len(missing)} already here)...")
    session = requests.Session()
    session.headers["User-Agent"] = user_agent()
    done = 0
    t0 = time.time()
    with ThreadPoolExecutor(threads) as pool:
        for _ in pool.map(lambda t: fetch(session, *t, cache), missing):
            done += 1
            if done % 100 == 0 or done == len(missing):
                print(f"    {done}/{len(missing)} ({time.time() - t0:.0f} s)")


# ---------------------------------------------------------------- one tile

def sample_tile(src: Source, level: int, x: int, y: int, p: Params) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Ellipsoid heights on the tile grid plus a one-sample margin: (G+2) x (G+2), rows north to south."""
    g = p.grid
    step = tile_deg(level) / (g - 1)
    # integer global sample numbers: a shared edge gets bit-identical coordinates in both tiles
    gi = x * (g - 1) + np.arange(-1, g + 1)
    gj = y * (g - 1) + np.arange(g, -2, -1)
    lons = -180.0 + gi * step
    lats = -90.0 + gj * step
    alt = src.grid(p.source_zoom(level), lons, lats)
    if not np.all(np.isfinite(alt)):
        alt = np.where(np.isfinite(alt), alt, np.nanmedian(alt) if np.isfinite(alt).any() else 0.0)
    lon2, lat2 = np.meshgrid(lons, lats)
    return alt + geoid.undulation(lon2, lat2), lon2, lat2


def natural_edges(core: np.ndarray, threshold: float, err: np.ndarray | None = None) -> np.ndarray:
    """Which vertices on each edge the tile would keep by itself: bool (4, G) in the order west, south, east, north.

    West and east run north to south (grid rows); south and north run west to east (grid columns)."""
    e = martini.errors(core) if err is None else err
    keep = e > threshold
    return np.stack([keep[:, 0], keep[-1, :], keep[:, -1], keep[0, :]])


def forced_init(g: int, forced: dict[str, np.ndarray]) -> np.ndarray | None:
    if not forced:
        return None
    init = np.zeros((g, g))
    inner = slice(1, g - 1)  # corners are always in the mesh
    if "west" in forced:
        init[inner, 0][forced["west"][inner]] = np.inf
    if "east" in forced:
        init[inner, -1][forced["east"][inner]] = np.inf
    if "north" in forced:
        init[0, inner][forced["north"][inner]] = np.inf
    if "south" in forced:
        init[-1, inner][forced["south"][inner]] = np.inf
    return init


def build_tile(src: Source, level: int, x: int, y: int, p: Params, forced: dict[str, np.ndarray] | None = None) -> tuple[bytes, dict]:
    g = p.grid
    h, lon2, lat2 = sample_tile(src, level, x, y, p)
    core = h[1:-1, 1:-1]
    threshold = p.threshold(level)
    err = martini.errors(core, forced_init(g, forced or {}))
    verts, tris = martini.mesh(core, threshold, err)
    # lighting normals from the full grid: east tangent x north tangent, in Earth-centred coordinates
    pos = qmesh.ecef(lon2, lat2, h)
    east = pos[1:-1, 2:] - pos[1:-1, :-2]
    north = pos[:-2, 1:-1] - pos[2:, 1:-1]
    normal = np.cross(east, north)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    col, row = verts[:, 0], verts[:, 1]
    u = np.round(col / (g - 1) * 32767).astype(np.int64)
    v = np.round((g - 1 - row) / (g - 1) * 32767).astype(np.int64)
    data = qmesh.encode(*tile_rect(level, x, y), u, v, core[row, col], tris, normal[row, col])
    return data, {"vertices": int(len(verts)), "triangles": int(len(tris)), "bytes": len(data)}


# ---------------------------------------------------------------- whole areas (worker processes)

_SRC: Source | None = None


def _init_worker(cache: str, offline: bool) -> None:
    global _SRC
    _SRC = Source(Path(cache), offline=offline)


def _edges_job(args: tuple[int, list[tuple[int, int]], Params]) -> dict[tuple[int, int], np.ndarray]:
    level, tiles, p = args
    out = {}
    for x, y in tiles:
        h, _, _ = sample_tile(_SRC, level, x, y, p)
        out[(x, y)] = natural_edges(h[1:-1, 1:-1], p.threshold(level))
    return out


def _build_job(args: tuple[int, list[tuple[int, int, dict]], Params, str]) -> list[dict]:
    level, tiles, p, out_dir = args
    stats = []
    for x, y, forced in tiles:
        data, s = build_tile(_SRC, level, x, y, p, forced)
        path = tile_path(level, x, y, Path(out_dir))
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".part")
        tmp.write_bytes(data)
        os.replace(tmp, path)
        stats.append(s)
    return stats


def chunks(tiles: list[tuple[int, int]], block: int = 8, size: int = 48) -> list[list[tuple[int, int]]]:
    """Neighbouring tiles together, so each worker reuses the same few source tiles."""
    ordered = sorted(tiles, key=lambda t: (t[0] // block, t[1] // block, t[0], t[1]))
    return [ordered[i:i + size] for i in range(0, len(ordered), size)]


def forced_for(x: int, y: int, nat: dict[tuple[int, int], np.ndarray]) -> dict[str, np.ndarray]:
    """The vertices each neighbour keeps on the shared edge (order: west, south, east, north)."""
    f = {}
    if (x - 1, y) in nat:
        f["west"] = nat[(x - 1, y)][2]
    if (x + 1, y) in nat:
        f["east"] = nat[(x + 1, y)][0]
    if (x, y - 1) in nat:
        f["south"] = nat[(x, y - 1)][3]
    if (x, y + 1) in nat:
        f["north"] = nat[(x, y + 1)][1]
    return f


def check_params(p: Params, out: Path, force: bool) -> None:
    info = out / "build.json"
    if not info.exists():
        return
    old = json.loads(info.read_text(encoding="utf-8")).get("params")
    if old and old != asdict(p) and not force:
        raise SystemExit(
            f"The tiles in {out} were built with different settings ({old}).\n"
            "Rebuild everything with --force, or delete that folder first."
        )


def run(area_name: str, workers: int | None = None, force: bool = False, out: Path = OUT, cache: Path = CACHE,
        offline: bool = False, cfg: dict | None = None, p: Params | None = None) -> dict:
    p = p or params_from_config()
    cfg = cfg or area_config(area_name)
    levels = plan(cfg)
    check_params(p, out, force)
    total = sum(len(t) for t in levels.values())
    print(f"Area '{area_name}': {cfg.get('label', '')}")
    print(f"  levels {min(levels)}-{max(levels)}, {total} tiles, grid {p.grid}, error budget {p.max_error_ratio:g} x Cesium's")
    workers = workers or max(1, min(8, (os.cpu_count() or 2) - 1))

    needed: set[tuple[int, int, int]] = set()
    for level, tiles in levels.items():
        needed |= tiles_needed(level, tiles, p)
    if not offline:
        download(needed, cache=cache)

    t0 = time.time()
    summary = {}
    with ProcessPoolExecutor(workers, initializer=_init_worker, initargs=(str(cache), offline)) as pool:
        for level in sorted(levels):
            tiles = levels[level]
            todo = tiles if force else [t for t in tiles if not tile_path(level, *t, out).exists()]
            if not todo:
                print(f"  level {level}: all {len(tiles)} tiles already built")
                continue
            # pass 1: which edge vertices each tile (and each neighbour) keeps by itself
            ring = {(x + dx, y + dy) for x, y in todo for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))}
            first = sorted(set(todo) | ring)
            nat: dict[tuple[int, int], np.ndarray] = {}
            for part in pool.map(_edges_job, [(level, c, p) for c in chunks(first)]):
                nat.update(part)
            # pass 2: build, keeping on each edge the union of both sides' vertices
            jobs = [(level, [(x, y, forced_for(x, y, nat)) for x, y in c], p, str(out)) for c in chunks(todo)]
            stats = [s for part in pool.map(_build_job, jobs) for s in part]
            v = np.array([s["vertices"] for s in stats])
            b = np.array([s["bytes"] for s in stats])
            summary[level] = {"tiles": len(stats), "vertices_mean": int(v.mean()), "vertices_max": int(v.max()),
                              "kb_mean": round(float(b.mean()) / 1024, 1), "mb_total": round(float(b.sum()) / 1e6, 1)}
            print(f"  level {level}: {len(stats)} tiles, {v.mean():.0f} vertices on average (max {v.max()}), "
                  f"{b.mean() / 1024:.1f} KB each, {b.sum() / 1e6:.1f} MB ({time.time() - t0:.0f} s)")

    write_layer_json(out)
    info = out / "build.json"
    doc = json.loads(info.read_text(encoding="utf-8")) if info.exists() else {}
    doc.update({
        "params": asdict(p),
        "source": "Mapterhorn Terrarium tiles = IGN LiDAR HD in France (verified in Phase 0)",
        "heights": "WGS84 ellipsoid = IGN69 altitude + N (IGN RAF20 grid)",
        "format": "quantized-mesh-1.0 + octvertexnormals, geographic tiling, TMS rows",
    })
    doc.setdefault("areas", {})[area_name] = {"label": cfg.get("label"), "bbox": cfg["bbox"], "levels": [min(levels), max(levels)],
                                              "built": time.strftime("%Y-%m-%d %H:%M"), "levels_summary": summary}
    info.write_text(json.dumps(doc, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Done in {time.time() - t0:.0f} s. Tiles in {out}")
    print("Next: python -m aravis validate-terrain   then open the map with ?terrain=new")
    return summary


# ---------------------------------------------------------------- layer.json

def available_ranges(tiles: list[tuple[int, int]]) -> list[dict]:
    """Compact rectangles covering exactly these tiles (runs of x per row, then identical runs merged across rows)."""
    rows: dict[int, list[tuple[int, int]]] = {}
    for y in sorted({t[1] for t in tiles}):
        xs = sorted(t[0] for t in tiles if t[1] == y)
        runs, start = [], xs[0]
        for a, b in zip(xs, xs[1:] + [None]):
            if b != a + 1:
                runs.append((start, a))
                start = b
        rows[y] = runs
    out, open_runs = [], {}
    for y in sorted(rows):
        nxt = {}
        for run in rows[y]:
            if run in open_runs and open_runs[run]["endY"] == y - 1:
                open_runs[run]["endY"] = y
                nxt[run] = open_runs[run]
            else:
                r = {"startX": run[0], "endX": run[1], "startY": y, "endY": y}
                out.append(r)
                nxt[run] = r
        open_runs = nxt
    return out


def scan(out: Path = OUT) -> dict[int, list[tuple[int, int]]]:
    found: dict[int, list[tuple[int, int]]] = {}
    if not out.exists():
        return found
    for ldir in out.iterdir():
        if not (ldir.is_dir() and ldir.name.isdigit()):
            continue
        tiles = [(int(xdir.name), int(f.stem)) for xdir in ldir.iterdir() if xdir.is_dir() and xdir.name.isdigit()
                 for f in xdir.glob("*.terrain")]
        if tiles:
            found[int(ldir.name)] = tiles
    return found


def with_ancestors(found: dict[int, list[tuple[int, int]]]) -> dict[int, list[tuple[int, int]]]:
    """The tiles plus all their ancestors down to level 0. Cesium's availability index (TileAvailability)
    only works from level 0 down, so layer.json lists the ancestors too; built.json says which tiles really exist."""
    if not found:
        return {}
    levels: dict[int, set[tuple[int, int]]] = {level: set(t) for level, t in found.items()}
    for level in range(max(found), 0, -1):
        levels.setdefault(level - 1, set()).update((x // 2, y // 2) for x, y in levels.get(level, ()))
    return {level: sorted(t) for level, t in levels.items()}


def write_layer_json(out: Path = OUT) -> Path:
    found = scan(out)
    top = max(found) if found else 0
    closed = with_ancestors(found)
    built = {
        "description": "Tiles that exist (TMS rows). layer.json also lists their ancestors, which do not exist: "
                       "the map makes those in the browser.",
        "available": [available_ranges(found[level]) if level in found else [] for level in range(top + 1)],
    }
    (out / "built.json").parent.mkdir(parents=True, exist_ok=True)
    (out / "built.json").write_text(json.dumps(built, indent=1), encoding="utf-8")
    doc = {
        "tilejson": "2.1.0",
        "name": "Aravis LiDAR HD terrain",
        "description": "IGN LiDAR HD heights (via Mapterhorn), WGS84 ellipsoid heights (IGN69 + RAF20)",
        "version": "1.0.0",
        "format": "quantized-mesh-1.0",
        "scheme": "tms",
        "tiles": ["{z}/{x}/{y}.terrain?v={version}"],
        "projection": "EPSG:4326",
        "bounds": [-180, -90, 180, 90],
        "minzoom": 0,
        "maxzoom": top,
        "extensions": ["octvertexnormals"],
        "attribution": ATTRIBUTION + ". Heights converted with IGN RAF20 (Licence Ouverte 2.0).",
        "available": [available_ranges(closed[level]) if level in closed else [] for level in range(top + 1)],
    }
    path = out / "layer.json"
    out.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc, indent=1), encoding="utf-8")
    return path
