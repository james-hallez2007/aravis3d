"""Pre-rendered map images draped on the 3D terrain: a winter relief and the slope-angle bands.

    python -m aravis imagery-tiles --area test      (then focus, aravis)

The browser used to compute these from raw heights for every tile it showed, which made zooming slow.
Rendered here once, they load like any web map. Same tiles as Mapterhorn's (Web Mercator, 512 px), so
each image is computed from the LiDAR HD heights of the same tile plus a one-pixel border.

Winter relief: snow white where the ground holds snow, grey rock where it is too steep (from about 40
degrees), shaded with light from the north-west, west and north, and bluish shadows as on snow.
The same palette is used in the browser outside the pre-rendered areas (web/src/paint.ts).
"""
from __future__ import annotations

import io
import json
import math
import os
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

from .terrain_tiles import CACHE, Source, area_config, available_ranges, download
from .mapterhorn import TILE_PX, tile_xy
from .settings import ROOT

OUT = ROOT / "web" / "public" / "imagery"
EARTH_RADIUS_M = 6378137.0
SLOPE_MAX_ZOOM = 15  # slope bands from 1.7 m pixels; closer views enlarge these (finer data only adds speckle)
SLOPE_MIN_ZOOM = 11
# Same bands and colours as web/src/analysis.ts SLOPE_BANDS
SLOPE_BANDS = [(30, 35, (245, 214, 0, 150)), (35, 40, (242, 140, 0, 165)), (40, 45, (222, 38, 28, 175)), (45, 91, (120, 40, 150, 185))]
# Winter relief palette, shared with web/src/paint.ts
SNOW_LIT, SNOW_SHADE = np.array([250, 251, 253.0]), np.array([150, 164, 188.0])
ROCK_LIT, ROCK_SHADE = np.array([178, 172, 163.0]), np.array([66, 64, 62.0])


def row_latitudes(z: int, y: int, size: int = TILE_PX) -> np.ndarray:
    n = math.pi - 2 * math.pi * (y + (np.arange(size) + 0.5) / size) / 2**z
    return np.degrees(np.arctan(np.sinh(n)))


def slope_aspect(h: np.ndarray, cell: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Horn's method on a (size+2) x (size+2) window -> slope and aspect (degrees) of the inner size x size pixels.
    `cell` = pixel size in metres for each inner row. Same maths as web/src/analysis.ts slopeAspect."""
    a, b, c = h[:-2, :-2], h[:-2, 1:-1], h[:-2, 2:]
    d, f = h[1:-1, :-2], h[1:-1, 2:]
    g, hh, i = h[2:, :-2], h[2:, 1:-1], h[2:, 2:]
    cs = cell[:, None]
    dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (8 * cs)
    dzdy = ((g + 2 * hh + i) - (a + 2 * b + c)) / (8 * cs)  # rows run north to south
    slope = np.degrees(np.arctan(np.hypot(dzdx, dzdy)))
    aspect = (np.degrees(np.arctan2(-dzdx, dzdy)) + 360) % 360
    aspect[(dzdx == 0) & (dzdy == 0)] = np.nan
    return slope, aspect


def hillshade(slope: np.ndarray, aspect: np.ndarray, azimuth: float, altitude: float) -> np.ndarray:
    zen = math.radians(90 - altitude)
    s = np.radians(slope)
    a = np.radians(np.nan_to_num(aspect, nan=0.0))
    return np.clip(math.cos(zen) * np.cos(s) + math.sin(zen) * np.sin(s) * np.cos(math.radians(azimuth) - a), 0, 1)


def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def relief_rgb(slope: np.ndarray, aspect: np.ndarray) -> np.ndarray:
    """Winter relief colours (uint8 RGB). Must match reliefColour() in web/src/paint.ts."""
    light = 0.55 * hillshade(slope, aspect, 315, 45) + 0.2 * hillshade(slope, aspect, 270, 55) + 0.25 * hillshade(slope, aspect, 0, 55)
    shade = np.clip(0.22 + 0.88 * light, 0, 1)[..., None]
    rock = smoothstep(38, 54, slope)[..., None]
    snow = SNOW_SHADE + (SNOW_LIT - SNOW_SHADE) * shade**1.25
    stone = ROCK_SHADE + (ROCK_LIT - ROCK_SHADE) * shade
    return np.clip(snow + (stone - snow) * rock, 0, 255).astype(np.uint8)


def slope_rgba(slope: np.ndarray) -> np.ndarray:
    out = np.zeros(slope.shape + (4,), dtype=np.uint8)
    for lo, hi, rgba in SLOPE_BANDS:
        out[(slope >= lo) & (slope < hi)] = rgba
    return out


def window(src: Source, z: int, x: int, y: int) -> np.ndarray:
    """Heights of tile (z, x, y) with a one-pixel border from its neighbours: (514, 514)."""
    n = 2**z
    w = np.empty((TILE_PX + 2, TILE_PX + 2), dtype=np.float64)
    w[1:-1, 1:-1] = src.tile(z, x, y)
    for dy, rows_dst, rows_src in ((-1, slice(0, 1), slice(-1, None)), (1, slice(-1, None), slice(0, 1))):
        yy = min(max(y + dy, 0), n - 1)
        w[rows_dst, 1:-1] = src.tile(z, x, yy)[rows_src, :]
    for dx, col_dst, col_src in ((-1, 0, -1), (1, -1, 0)):
        xx = (x + dx) % n
        w[1:-1, col_dst] = src.tile(z, xx, y)[:, col_src]
        for dy, row_dst, row_src in ((-1, 0, -1), (1, -1, 0)):
            yy = min(max(y + dy, 0), n - 1)
            w[row_dst, col_dst] = src.tile(z, xx, yy)[row_src, col_src]
    return w


def render(src: Source, z: int, x: int, y: int, slope_layer: bool) -> tuple[bytes, bytes | None]:
    lat = row_latitudes(z, y)
    cell = 2 * math.pi * EARTH_RADIUS_M * np.cos(np.radians(lat)) / (TILE_PX * 2**z)
    slope, aspect = slope_aspect(window(src, z, x, y), cell)
    buf = io.BytesIO()
    Image.fromarray(relief_rgb(slope, aspect), "RGB").save(buf, "WEBP", quality=92, method=4)  # high quality: no banding on snow
    relief = buf.getvalue()
    if not slope_layer:
        return relief, None
    rgba = slope_rgba(slope)
    if not rgba[..., 3].any():
        return relief, b""  # nothing steep enough: no file, the map shows nothing there
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, "WEBP", lossless=True, method=4)
    return relief, buf.getvalue()


# ---------------------------------------------------------------- areas

def plan(cfg: dict) -> dict[int, list[tuple[int, int]]]:
    lo, hi = cfg.get("imagery_zoom", [cfg["min_level"] - 2, cfg["max_level"]])
    b = cfg["bbox"]
    out = {}
    for z in range(int(lo), int(hi) + 1):
        x0, y0 = tile_xy(b["west"], b["north"], z)
        x1, y1 = tile_xy(b["east"], b["south"], z)
        out[z] = [(x, y) for x in range(int(x0), int(x1) + 1) for y in range(int(y0), int(y1) + 1)]
    return out


_SRC: Source | None = None


def _init(cache: str, offline: bool) -> None:
    global _SRC
    _SRC = Source(Path(cache), offline=offline)


def _job(args: tuple[int, list[tuple[int, int]], str]) -> int:
    z, tiles, out = args
    done = 0
    for x, y in tiles:
        relief, slope = render(_SRC, z, x, y, SLOPE_MIN_ZOOM <= z <= SLOPE_MAX_ZOOM)
        for layer, data in (("relief", relief), ("slope", slope)):
            if not data:
                continue
            path = Path(out) / layer / str(z) / str(x) / f"{y}.webp"
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(path.name + ".part")
            tmp.write_bytes(data)
            os.replace(tmp, path)
        done += 1
    return done


def run(area_name: str, workers: int | None = None, force: bool = False, out: Path = OUT, cache: Path = CACHE,
        offline: bool = False, cfg: dict | None = None) -> None:
    cfg = cfg or area_config(area_name)
    zooms = plan(cfg)
    total = sum(len(t) for t in zooms.values())
    print(f"Map images for '{area_name}': zoom {min(zooms)}-{max(zooms)}, {total} tiles (winter relief + slope bands)")
    needed = set()
    for z, tiles in zooms.items():
        for x, y in tiles:
            needed |= {(z, (x + dx) % 2**z, min(max(y + dy, 0), 2**z - 1)) for dx in (-1, 0, 1) for dy in (-1, 0, 1)}
    if not offline:
        download(needed, cache=cache)
    workers = workers or max(1, min(8, (os.cpu_count() or 2) - 1))
    t0 = time.time()
    with ProcessPoolExecutor(workers, initializer=_init, initargs=(str(cache), offline)) as pool:
        for z in sorted(zooms):
            todo = [t for t in zooms[z] if force or not (out / "relief" / str(z) / str(t[0]) / f"{t[1]}.webp").exists()]
            if not todo:
                print(f"  zoom {z}: all {len(zooms[z])} tiles already made")
                continue
            todo.sort(key=lambda t: (t[0] // 8, t[1] // 8, t[0], t[1]))
            jobs = [(z, todo[i:i + 32], str(out)) for i in range(0, len(todo), 32)]
            n = sum(pool.map(_job, jobs))
            print(f"  zoom {z}: {n} tiles ({time.time() - t0:.0f} s)")
    write_index(out)
    print(f"Done in {time.time() - t0:.0f} s. Images in {out}")


def scan(out: Path, layer: str) -> dict[int, list[tuple[int, int]]]:
    found: dict[int, list[tuple[int, int]]] = {}
    root = out / layer
    if not root.exists():
        return found
    for zdir in root.iterdir():
        if zdir.is_dir() and zdir.name.isdigit():
            tiles = [(int(xd.name), int(f.stem)) for xd in zdir.iterdir() if xd.is_dir() for f in xd.glob("*.webp")]
            if tiles:
                found[int(zdir.name)] = tiles
    return found


def write_index(out: Path = OUT) -> Path:
    """imagery/built.json: which tiles exist, per layer and zoom (x, y as in web maps: y from the north)."""
    doc = {"tile_size": TILE_PX, "format": "webp"}
    for layer in ("relief", "slope"):
        found = scan(out, layer)
        doc[layer] = {str(z): available_ranges(t) for z, t in sorted(found.items())}
    # where slope tiles are missing inside the covered zooms the ground is not steep: nothing to draw
    doc["slope_zooms"] = [SLOPE_MIN_ZOOM, SLOPE_MAX_ZOOM]
    path = out / "built.json"
    out.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc), encoding="utf-8")
    return path
