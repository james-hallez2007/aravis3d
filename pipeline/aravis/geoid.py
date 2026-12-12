"""Height reference: IGN69 altitudes (sea level) to WGS84 ellipsoid heights, with IGN's RAF20 grid.

    h_ellipsoid = H_IGN69 + N_RAF20(longitude, latitude)

IGN states the relation as he_RGF93 = H + N, where N is the height of the IGN69 reference surface above
the IAG-GRS80 ellipsoid. RAF20 (2021, RGF93 v2b) is the current grid for mainland France. PROJ uses the
same grid and direction: its operation "RGF93 v2b to NGF-IGN69 height (5)" is `inv vgridshift
grids=fr_ign_RAF20.tif multiplier=1`. N is about 51.0 m at La Clusaz and varies from 50.0 to 51.8 m
across the Aravis, so one fixed offset would be wrong by up to 1.8 m.

The grid (fr_ign_RAF20.tif, 343 KB, IGN / Licence Ouverte 2.0, converted by the PROJ project) is
bundled in aravis/data, so nothing needs downloading. RGF93 and WGS84 ellipsoid heights differ by
centimetres here, far below what the terrain can show.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import numpy as np
import rasterio

GRID = Path(__file__).with_name("data") / "fr_ign_RAF20.tif"


@lru_cache(maxsize=1)
def _grid() -> tuple[np.ndarray, float, float, float, float]:
    """Grid values and node geometry: (values[row, col], lon of col 0, lat of row 0, dlon, dlat). Rows go north to south."""
    with rasterio.open(GRID) as ds:
        values = ds.read(1).astype(np.float64)
        t = ds.transform
        # The file stores nodes as pixel centres (AREA_OR_POINT=Point, written as pixel-is-area by GDAL).
        lon0 = t.c + t.a / 2
        lat0 = t.f + t.e / 2
        return values, lon0, lat0, t.a, -t.e


def undulation(lon, lat) -> np.ndarray:
    """N in metres (bilinear between grid nodes). Outside the grid the nearest edge value is used."""
    values, lon0, lat0, dlon, dlat = _grid()
    lon = np.asarray(lon, dtype=np.float64)
    lat = np.asarray(lat, dtype=np.float64)
    rows, cols = values.shape
    fc = np.clip((lon - lon0) / dlon, 0, cols - 1.000001)
    fr = np.clip((lat0 - lat) / dlat, 0, rows - 1.000001)
    c0, r0 = np.floor(fc).astype(int), np.floor(fr).astype(int)
    tc, tr = fc - c0, fr - r0
    top = values[r0, c0] * (1 - tc) + values[r0, c0 + 1] * tc
    bottom = values[r0 + 1, c0] * (1 - tc) + values[r0 + 1, c0 + 1] * tc
    return top * (1 - tr) + bottom * tr


def to_ellipsoid(lon, lat, altitude) -> np.ndarray:
    """IGN69 altitude (m) -> WGS84 ellipsoid height (m)."""
    return np.asarray(altitude, dtype=np.float64) + undulation(lon, lat)


def to_altitude(lon, lat, height) -> np.ndarray:
    """WGS84 ellipsoid height (m) -> IGN69 altitude (m)."""
    return np.asarray(height, dtype=np.float64) - undulation(lon, lat)


def proj_to_ellipsoid(lon: float, lat: float, altitude: float) -> float:
    """The same conversion done by PROJ with the RAF20 grid, as an independent check."""
    import pyproj
    from pyproj import Transformer

    pyproj.datadir.append_data_dir(str(GRID.parent))
    t = Transformer.from_pipeline(f"+proj=vgridshift +grids={GRID.name} +multiplier=1")
    return float(t.transform(lon, lat, altitude)[2])


def export_for_web(out: Path, west: float = 5.0, south: float = 45.0, east: float = 8.5, north: float = 47.0) -> Path:
    """Writes the part of the grid the viewer needs (the Alps around the Aravis) as compact JSON."""
    values, lon0, lat0, dlon, dlat = _grid()
    c0 = int(np.floor((west - lon0) / dlon))
    c1 = int(np.ceil((east - lon0) / dlon))
    r0 = int(np.floor((lat0 - north) / dlat))
    r1 = int(np.ceil((lat0 - south) / dlat))
    sub = values[r0:r1 + 1, c0:c1 + 1]
    doc = {
        "source": "IGN RAF20 (NGF-IGN69 to RGF93 v2b), Licence Ouverte 2.0, via PROJ-data fr_ign_RAF20.tif",
        "relation": "ellipsoid height = IGN69 altitude + N",
        "lon0": round(lon0 + c0 * dlon, 6), "lat0": round(lat0 - r0 * dlat, 6),  # north-west node
        "dlon": round(dlon, 10), "dlat": round(dlat, 10), "cols": int(sub.shape[1]), "rows": int(sub.shape[0]),
        "n": [round(float(v), 3) for v in sub.ravel()],
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    return out


PLACES = [("La Clusaz", 6.4237, 45.9046), ("Manigod", 6.3703, 45.8617), ("Pointe Percée", 6.5561, 45.9556),
          ("L'Étale", 6.4475, 45.8500), ("Annecy", 6.1294, 45.8992)]


def report(export: bool = False) -> None:
    """Prints N at a few places, ours against PROJ with the same grid, and optionally rewrites the viewer's copy."""
    print("ellipsoid height = IGN69 altitude + N   (N from IGN RAF20)")
    for name, lon, lat in PLACES:
        n = float(undulation(lon, lat))
        try:
            p = f"{proj_to_ellipsoid(lon, lat, 0.0):.4f}"
        except Exception as e:  # noqa: BLE001
            p = f"(PROJ check unavailable: {e})"
        print(f"  {name:14} N = {n:.4f} m   PROJ: {p}")
    if export:
        out = Path(__file__).resolve().parents[2] / "web" / "src" / "geoid-raf20.json"
        export_for_web(out)
        print(f"Wrote {out}")
