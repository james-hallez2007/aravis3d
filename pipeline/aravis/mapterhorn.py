"""Terrain for analysis from Mapterhorn tiles: the same data the 3D map shows (IGN LiDAR HD in France).

Much faster than IGN's on-demand WMS-R service: tiles come from a CDN, several at a time.
Steps: download Terrarium WebP tiles at one zoom -> decode to heights -> one mosaic in Web Mercator
-> reproject block by block to Lambert-93 (true metres) so slopes are measured correctly.
Output: data/raw/mnt/<res>m/mnt_mapterhorn_z<zoom>.tif, then run `terrain --res <res>` and `metrics --res <res>`.
"""
from __future__ import annotations

import io
import math
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
import requests
from PIL import Image
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from rasterio.warp import calculate_default_transform
from rasterio.windows import Window

from .settings import DATA_RAW, DATA_WORK, BBox, bbox, ensure_dirs, user_agent

URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"
TILE_PX = 512
WORLD_M = 20037508.342789244  # half the width of the Web Mercator world, metres
ATTRIBUTION = "Mapterhorn (Copernicus, IGN LiDAR HD and others), see https://mapterhorn.com/attribution"


def tile_xy(lon: float, lat: float, z: int) -> tuple[float, float]:
    n = 2**z
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def tiles_for_bbox(b: BBox, z: int) -> tuple[range, range]:
    x0, y0 = tile_xy(b.west, b.north, z)
    x1, y1 = tile_xy(b.east, b.south, z)
    return range(int(x0), int(x1) + 1), range(int(y0), int(y1) + 1)


def decode_terrarium(data: bytes) -> np.ndarray:
    rgb = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"), dtype=np.float32)
    return rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0


def fetch(session: requests.Session, z: int, x: int, y: int, cache: Path) -> bytes | None:
    """One tile, cached on disk so a second run downloads nothing. None where the tile does not exist."""
    path = cache / str(z) / str(x) / f"{y}.webp"
    if path.exists():
        return path.read_bytes() or None
    res = session.get(URL.format(z=z, x=x, y=y), timeout=60)
    if res.status_code == 404:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"")  # remember "no tile here"
        return None
    res.raise_for_status()
    path.parent.mkdir(parents=True, exist_ok=True)
    # Write then rename, so two downloads of the same tile at once never leave a half-written file.
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.part")
    tmp.write_bytes(res.content)
    os.replace(tmp, path)
    return res.content


def heights_for(get, z: int, x: int, y: int) -> np.ndarray:
    """Heights of tile (z, x, y); where it is missing, the matching part of the nearest parent, enlarged."""
    for up in range(0, z + 1):
        data = get(z - up, x >> up, y >> up)
        if data is None:
            continue
        h = decode_terrarium(data)
        if up == 0:
            return h
        n = 2**up
        size = TILE_PX // n
        ox, oy = (x - ((x >> up) << up)) * size, (y - ((y >> up) << up)) * size
        part = h[oy:oy + size, ox:ox + size]
        return np.repeat(np.repeat(part, n, axis=0), n, axis=1)
    return np.full((TILE_PX, TILE_PX), np.nan, dtype=np.float32)


def build_mosaic(get, b: BBox, z: int, out: Path, workers: int = 8) -> Path:
    xs, ys = tiles_for_bbox(b, z)
    tile_m = 2 * WORLD_M / 2**z
    res = tile_m / TILE_PX
    transform = from_origin(-WORLD_M + xs.start * tile_m, WORLD_M - ys.start * tile_m, res, res)
    profile = {
        "driver": "GTiff", "dtype": "float32", "count": 1, "width": len(xs) * TILE_PX, "height": len(ys) * TILE_PX,
        "crs": "EPSG:3857", "transform": transform, "nodata": np.nan, "tiled": True, "blockxsize": 512, "blockysize": 512,
        "compress": "deflate", "BIGTIFF": "IF_SAFER",
    }
    jobs = [(x, y) for y in ys for x in xs]
    print(f"{len(jobs)} tiles at zoom {z} ({res * math.cos(math.radians((b.south + b.north) / 2)):.2f} m per pixel on the ground)")
    out.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(out, "w", **profile) as dst, ThreadPoolExecutor(workers) as pool:
        for i, ((x, y), h) in enumerate(zip(jobs, pool.map(lambda j: heights_for(get, z, *j), jobs)), 1):
            dst.write(h.astype("float32"), 1, window=Window((x - xs.start) * TILE_PX, (y - ys.start) * TILE_PX, TILE_PX, TILE_PX))
            if i % 100 == 0 or i == len(jobs):
                print(f"  {i}/{len(jobs)} tiles")
    return out


def to_lambert93(src_path: Path, out: Path, res_m: float, block: int = 2048) -> Path:
    """Reprojects to Lambert-93 at res_m metres, block by block (low memory)."""
    with rasterio.open(src_path) as src:
        transform, width, height = calculate_default_transform(src.crs, "EPSG:2154", src.width, src.height, *src.bounds, resolution=res_m)
        profile = {
            "driver": "GTiff", "dtype": "float32", "count": 1, "width": width, "height": height, "crs": "EPSG:2154",
            "transform": transform, "nodata": np.nan, "tiled": True, "blockxsize": 512, "blockysize": 512,
            "compress": "deflate", "BIGTIFF": "IF_SAFER",
        }
        out.parent.mkdir(parents=True, exist_ok=True)
        with WarpedVRT(src, crs="EPSG:2154", transform=transform, width=width, height=height, resampling=Resampling.bilinear, src_nodata=np.nan, nodata=np.nan) as vrt, rasterio.open(out, "w", **profile) as dst:
            for row in range(0, height, block):
                for col in range(0, width, block):
                    win = Window(col, row, min(block, width - col), min(block, height - row))
                    dst.write(vrt.read(1, window=win), 1, window=win)
    print(f"Wrote {out} ({width} x {height} px at {res_m:g} m, Lambert-93)")
    return out


def run(zoom: int = 15, res_m: float = 2.0) -> None:
    ensure_dirs()
    session = requests.Session()
    session.headers["User-Agent"] = user_agent()
    cache = DATA_RAW / "mapterhorn"
    mosaic = build_mosaic(lambda z, x, y: fetch(session, z, x, y, cache), bbox(), zoom, DATA_WORK / f"mapterhorn_z{zoom}_3857.tif")
    out = to_lambert93(mosaic, DATA_RAW / "mnt" / f"{res_m:g}m" / f"mnt_mapterhorn_z{zoom}.tif", res_m)
    print(f"Next: python -m aravis terrain --res {res_m:g}   then   python -m aravis metrics --res {res_m:g}")
    print(f"Credit: {ATTRIBUTION}")
