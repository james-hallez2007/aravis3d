"""Terrain analysis on the downloaded LiDAR tiles: one mosaic, then slope and aspect rasters.

Works block by block so a laptop with 8 GB of RAM can process the whole area.
The slope maths matches web/src/analysis.ts (Horn's method, edge-aware).
"""
from __future__ import annotations

from pathlib import Path
from xml.sax.saxutils import escape

import numpy as np
import rasterio
import rasterio.coords
import rasterio.crs
from rasterio.windows import Window

from .settings import DATA_RAW, DATA_WORK, ensure_dirs

NODATA = -9999.0
LOWEST_VALID_M = -500.0  # anything lower is a "no data" marker (IGN uses -99999), not a real height


def horn(z: np.ndarray, cell: float) -> tuple[np.ndarray, np.ndarray]:
    """Slope (degrees) and aspect (compass degrees the slope faces; NaN on flat ground) of a 2-D height array.

    Rows run north to south, columns west to east. Edge pixels use one-sided differences.
    """
    p = np.pad(z, 1, mode="edge")
    a, b, c = p[:-2, :-2], p[:-2, 1:-1], p[:-2, 2:]
    d, f = p[1:-1, :-2], p[1:-1, 2:]
    g, h, i = p[2:, :-2], p[2:, 1:-1], p[2:, 2:]
    dx_cells = np.full(z.shape[1], 2.0)
    dy_cells = np.full(z.shape[0], 2.0)
    if z.shape[1] > 1:
        dx_cells[[0, -1]] = 1.0
    if z.shape[0] > 1:
        dy_cells[[0, -1]] = 1.0
    with np.errstate(invalid="ignore", divide="ignore"):
        dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) / (4 * dx_cells[None, :] * cell)
        dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) / (4 * dy_cells[:, None] * cell)
    slope = np.degrees(np.arctan(np.hypot(dzdx, dzdy)))
    aspect = (np.degrees(np.arctan2(-dzdx, dzdy)) + 360.0) % 360.0
    aspect[(dzdx == 0) & (dzdy == 0)] = np.nan
    return slope.astype("float32"), aspect.astype("float32")


def build_vrt(tile_dir: Path, out: Path) -> Path:
    """Writes a GDAL virtual mosaic (VRT) of all tiles: no copy of the data, any GIS tool can open it."""
    tiles = sorted(tile_dir.glob("*.tif"))
    if not tiles:
        raise SystemExit(f"No tiles in {tile_dir}. Run `python -m aravis lidar-download` first.")
    metas = []
    for t in tiles:
        with rasterio.open(t) as src:
            bounds, res, crs = src.bounds, src.res, src.crs
            if crs is None or src.transform.is_identity:
                # No location inside the file: rebuild it from the name mnt_XXXX_YYYY.tif (km, Lambert-93)
                x_km, y_km = (int(v) for v in t.stem.split("_")[1:3])
                res = (1000 / src.width, 1000 / src.height)
                bounds = rasterio.coords.BoundingBox(x_km * 1000, y_km * 1000, x_km * 1000 + 1000, y_km * 1000 + 1000)
                crs = rasterio.crs.CRS.from_epsg(2154)
            metas.append((t, bounds, res, src.width, src.height, crs, src.nodata))
    res = metas[0][2]
    left = min(m[1].left for m in metas)
    top = max(m[1].top for m in metas)
    right = max(m[1].right for m in metas)
    bottom = min(m[1].bottom for m in metas)
    width = int(round((right - left) / res[0]))
    height = int(round((top - bottom) / res[1]))
    sources = []
    for path, bnd, _, w, h, _, nodata in metas:
        xoff = int(round((bnd.left - left) / res[0]))
        yoff = int(round((top - bnd.top) / res[1]))
        nd = f"<NODATA>{nodata}</NODATA>" if nodata is not None else ""
        sources.append(
            f'<ComplexSource><SourceFilename relativeToVRT="0">{escape(str(path.resolve()))}</SourceFilename><SourceBand>1</SourceBand>'
            f'<SrcRect xOff="0" yOff="0" xSize="{w}" ySize="{h}"/><DstRect xOff="{xoff}" yOff="{yoff}" xSize="{w}" ySize="{h}"/>{nd}</ComplexSource>'
        )
    xml = (
        f'<VRTDataset rasterXSize="{width}" rasterYSize="{height}"><SRS>{escape(metas[0][5].to_wkt())}</SRS>'
        f"<GeoTransform>{left}, {res[0]}, 0, {top}, 0, {-res[1]}</GeoTransform>"
        f'<VRTRasterBand dataType="Float32" band="1"><NoDataValue>{NODATA}</NoDataValue>{"".join(sources)}</VRTRasterBand></VRTDataset>'
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(xml, encoding="utf-8")
    print(f"Mosaic of {len(tiles)} tiles: {width} x {height} px at {res[0]:g} m -> {out}")
    return out


def slope_aspect_rasters(dem: Path, slope_out: Path, aspect_out: Path, block: int = 2048) -> None:
    """Block-wise slope and aspect with a 1-pixel overlap so block edges match exactly."""
    with rasterio.open(dem) as src:
        cell = src.res[0]
        profile = {
            "driver": "GTiff", "dtype": "float32", "count": 1, "width": src.width, "height": src.height,
            "crs": src.crs, "transform": src.transform, "nodata": np.nan, "tiled": True, "compress": "deflate",
            "blockxsize": 512, "blockysize": 512, "BIGTIFF": "IF_SAFER",
        }
        with rasterio.open(slope_out, "w", **profile) as s_dst, rasterio.open(aspect_out, "w", **profile) as a_dst:
            for row in range(0, src.height, block):
                for col in range(0, src.width, block):
                    r0, c0 = max(0, row - 1), max(0, col - 1)
                    r1, c1 = min(src.height, row + block + 1), min(src.width, col + block + 1)
                    z = src.read(1, window=Window(c0, r0, c1 - c0, r1 - r0), masked=True).astype("float64")
                    z = z.filled(np.nan)
                    z[z < LOWEST_VALID_M] = np.nan
                    s, a = horn(z, cell)
                    tr, tc = row - r0, col - c0
                    h, w = min(block, src.height - row), min(block, src.width - col)
                    win = Window(col, row, w, h)
                    s_dst.write(s[tr : tr + h, tc : tc + w], 1, window=win)
                    a_dst.write(a[tr : tr + h, tc : tc + w], 1, window=win)
                print(f"  rows {row}-{min(row + block, src.height)} of {src.height}")
    print(f"Wrote {slope_out} and {aspect_out}")


def run(resolution: float = 1.0) -> None:
    ensure_dirs()
    tile_dir = DATA_RAW / "mnt" / f"{resolution:g}m"
    vrt = build_vrt(tile_dir, DATA_WORK / f"mnt_{resolution:g}m.vrt")
    slope_aspect_rasters(vrt, DATA_WORK / f"slope_{resolution:g}m.tif", DATA_WORK / f"aspect_{resolution:g}m.tif")
