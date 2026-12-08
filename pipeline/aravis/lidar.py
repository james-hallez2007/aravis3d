"""IGN LiDAR HD terrain model (MNT): list the 1 km tiles of our area and download them.

Source: IGN, Licence Ouverte / Etalab 2.0. Tiles come from the Géoplateforme WMS-R service
as GeoTIFF float32 in Lambert-93 (EPSG:2154), heights in metres above sea level (IGN69).
"""
from __future__ import annotations

import math
import time

import requests
from pyproj import Transformer

from .settings import DATA_RAW, BBox, bbox, ensure_dirs, user_agent

WMS_URL = "https://data.geopf.fr/wms-r"
MNT_LAYER = "IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93"
TILE_M = 1000
TO_L93 = Transformer.from_crs("EPSG:4326", "EPSG:2154", always_xy=True)
TIFF_MAGIC = (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+")


def tile_grid(b: BBox) -> list[tuple[int, int]]:
    """Lower-left corners (metres, Lambert-93) of every 1 km tile touching the box."""
    xs, ys = [], []
    for lon in (b.west, b.east):
        for lat in (b.south, b.north):
            x, y = TO_L93.transform(lon, lat)
            xs.append(x)
            ys.append(y)
    x0, x1 = math.floor(min(xs) / TILE_M), math.ceil(max(xs) / TILE_M)
    y0, y1 = math.floor(min(ys) / TILE_M), math.ceil(max(ys) / TILE_M)
    return [(x * TILE_M, y * TILE_M) for x in range(x0, x1) for y in range(y0, y1)]


def tile_path(x: int, y: int, resolution: float):
    return DATA_RAW / "mnt" / f"{resolution:g}m" / f"mnt_{x // 1000:04d}_{y // 1000:04d}.tif"


def getmap_params(x: int, y: int, resolution: float) -> dict:
    px = int(round(TILE_M / resolution))
    return {
        "SERVICE": "WMS", "VERSION": "1.3.0", "REQUEST": "GetMap", "LAYERS": MNT_LAYER, "STYLES": "",
        "FORMAT": "image/geotiff", "CRS": "EPSG:2154", "BBOX": f"{x},{y},{x + TILE_M},{y + TILE_M}",
        "WIDTH": px, "HEIGHT": px,
    }


def list_tiles() -> None:
    tiles = tile_grid(bbox())
    print(f"{len(tiles)} tiles of 1 km x 1 km cover the area (Lambert-93).")
    print(f"First: {tiles[0]}, last: {tiles[-1]}")
    print("Check coverage first: https://macarte.ign.fr/carte/mThSup/diffusionMNxLiDARHD")


def download(resolution: float = 1.0, limit: int | None = None) -> None:
    """Downloads missing tiles; safe to stop and run again. resolution: 1.0 (lighter) or 0.5 m (native)."""
    ensure_dirs()
    tiles = tile_grid(bbox())[: limit or None]
    session = requests.Session()
    session.headers["User-Agent"] = user_agent()
    done = failed = 0
    for i, (x, y) in enumerate(tiles, 1):
        out = tile_path(x, y, resolution)
        if out.exists():
            done += 1
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(3):
            try:
                res = session.get(WMS_URL, params=getmap_params(x, y, resolution), timeout=120)
                if res.ok and res.content[:4] in TIFF_MAGIC:
                    out.write_bytes(res.content)
                    done += 1
                    break
                print(f"  tile {x},{y}: unexpected answer ({res.status_code}): {res.text[:200]!r}")
            except requests.RequestException as e:
                print(f"  tile {x},{y}: {e}")
            time.sleep(2 * (attempt + 1))
        else:
            failed += 1
        if i % 25 == 0:
            print(f"  {i}/{len(tiles)} tiles checked")
    print(f"Done: {done} tiles on disk, {failed} failed (run again to retry). Folder: {tile_path(0, 0, resolution).parent}")
