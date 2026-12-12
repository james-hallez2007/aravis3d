// Height reference. Map altitudes (IGN69, "above sea level") and Cesium heights (above the WGS84
// ellipsoid) differ by N, the height of IGN69's zero above the ellipsoid:
//     ellipsoid height = IGN69 altitude + N
// N comes from IGN's RAF20 grid (Licence Ouverte 2.0), cut to the Alps around the Aravis by
// `python -m aravis geoid --export`. It is about 51.0 m at La Clusaz and 50.0 to 51.8 m across the Aravis.
// Same numbers as the pipeline (pipeline/aravis/geoid.py) and as PROJ with fr_ign_RAF20.tif.
import grid from "./geoid-raf20.json" with { type: "json" };

const N = Float32Array.from(grid.n);
const { lon0, lat0, dlon, dlat, cols, rows } = grid;

/** N in metres at a longitude/latitude in degrees (bilinear between grid nodes, edge value outside). */
export function undulation(lon: number, lat: number): number {
  const fc = Math.min(Math.max((lon - lon0) / dlon, 0), cols - 1.000001);
  const fr = Math.min(Math.max((lat0 - lat) / dlat, 0), rows - 1.000001);
  const c = Math.floor(fc);
  const r = Math.floor(fr);
  const tc = fc - c;
  const tr = fr - r;
  const i = r * cols + c;
  const top = N[i] * (1 - tc) + N[i + 1] * tc;
  const bottom = N[i + cols] * (1 - tc) + N[i + cols + 1] * tc;
  return top * (1 - tr) + bottom * tr;
}

/** IGN69 altitude -> WGS84 ellipsoid height (what Cesium positions use). */
export const toEllipsoid = (lon: number, lat: number, altitude: number) => altitude + undulation(lon, lat);
