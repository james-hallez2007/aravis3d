// Terrain tiles made in the browser where no pre-built tile exists (outside the built areas):
// a regular grid of Mapterhorn heights in Cesium's geographic tiling, turned into WGS84 ellipsoid
// heights with RAF20, with a lighting normal per vertex. Runs in the background workers.
// The pre-built tiles (python -m aravis terrain-tiles) use the same heights, datum and normals.
import { undulation } from "./geoid.ts";

export const FALLBACK_GRID = 65; // samples per tile edge

const A = 6378137.0;
const E2 = 1 - (6356752.3142451793 / A) ** 2;
const D2R = Math.PI / 180;

/** The Mapterhorn zoom whose pixels match the grid spacing of geographic level `level` (one pixel per step):
 *  level - 1 for a 129-sample grid (the pre-built tiles), level - 2 for 65 samples. */
export const sourceZoom = (level: number, n = FALLBACK_GRID) =>
  Math.max(0, Math.min(17, level - 1 + Math.round(Math.log2((n - 1) / 128))));

export interface GeoRect {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Degrees of tile (level, x, y) in Cesium's geographic scheme: 2 x 1 tiles at level 0, y counted from the north. */
export function geoRect(level: number, x: number, y: number): GeoRect {
  const w = 180 / 2 ** level;
  const west = -180 + x * w;
  const north = 90 - y * w;
  return { west, south: north - w, east: west + w, north };
}

export interface GeoTileData {
  quantized: Uint16Array<ArrayBuffer>; // u (n*n), then v, then height, as Cesium's QuantizedMeshTerrainData wants
  normals: Uint8Array<ArrayBuffer>; // oct-encoded, 2 bytes per vertex
  min: number;
  max: number;
}

/** Cesium's AttributeCompression.octEncode for one unit vector. */
function octEncode(x: number, y: number, z: number, out: Uint8Array, i: number) {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let ox = x / s;
  let oy = y / s;
  if (z < 0) {
    const tx = ox;
    ox = (1 - Math.abs(oy)) * (tx >= 0 ? 1 : -1);
    oy = (1 - Math.abs(tx)) * (oy >= 0 ? 1 : -1);
  }
  out[i] = Math.round((Math.min(Math.max(ox, -1), 1) * 0.5 + 0.5) * 255);
  out[i + 1] = Math.round((Math.min(Math.max(oy, -1), 1) * 0.5 + 0.5) * 255);
}

/**
 * Builds the tile from `heightAt(lon, lat)`, which returns IGN69 altitudes for arrays of positions
 * (the worker reads them from Mapterhorn tiles). Rows run north to south, columns west to east.
 */
export function buildGeoTile(rect: GeoRect, n: number, heights: (lons: Float64Array, lats: Float64Array) => Float64Array): GeoTileData {
  const m = n + 2; // one extra sample all round for the normals
  const lons = new Float64Array(m);
  const lats = new Float64Array(m);
  const dx = (rect.east - rect.west) / (n - 1);
  const dy = (rect.north - rect.south) / (n - 1);
  for (let i = 0; i < m; i++) {
    lons[i] = rect.west + (i - 1) * dx;
    lats[i] = rect.north - (i - 1) * dy;
  }
  const alt = heights(lons, lats); // m x m, row-major
  // ellipsoid heights and Earth-centred positions
  const h = new Float64Array(m * m);
  const pos = new Float64Array(m * m * 3);
  for (let r = 0; r < m; r++) {
    const lat = lats[r] * D2R;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const nu = A / Math.sqrt(1 - E2 * sinLat * sinLat);
    for (let c = 0; c < m; c++) {
      const k = r * m + c;
      const a = alt[k];
      const hk = (Number.isFinite(a) ? a : 0) + undulation(lons[c], lats[r]);
      h[k] = hk;
      const lon = lons[c] * D2R;
      pos[k * 3] = (nu + hk) * cosLat * Math.cos(lon);
      pos[k * 3 + 1] = (nu + hk) * cosLat * Math.sin(lon);
      pos[k * 3 + 2] = (nu * (1 - E2) + hk) * sinLat;
    }
  }
  let min = Infinity;
  let max = -Infinity;
  for (let r = 1; r <= n; r++) {
    for (let c = 1; c <= n; c++) {
      const v = h[r * m + c];
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  const span = max - min;
  const count = n * n;
  const quantized = new Uint16Array(count * 3);
  const normals = new Uint8Array(count * 2);
  for (let r = 0; r < n; r++) {
    const v = Math.round(((n - 1 - r) / (n - 1)) * 32767);
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      const k = (r + 1) * m + (c + 1);
      quantized[i] = Math.round((c / (n - 1)) * 32767);
      quantized[count + i] = v;
      quantized[2 * count + i] = span > 0 ? Math.round(((h[k] - min) / span) * 32767) : 0;
      // east tangent x north tangent = up, following the slope
      const e = k + 1, w = k - 1, no = k - m, s = k + m;
      const ex = pos[e * 3] - pos[w * 3], ey = pos[e * 3 + 1] - pos[w * 3 + 1], ez = pos[e * 3 + 2] - pos[w * 3 + 2];
      const nx = pos[no * 3] - pos[s * 3], ny = pos[no * 3 + 1] - pos[s * 3 + 1], nz = pos[no * 3 + 2] - pos[s * 3 + 2];
      let ux = ey * nz - ez * ny, uy = ez * nx - ex * nz, uz = ex * ny - ey * nx;
      const len = Math.hypot(ux, uy, uz) || 1;
      ux /= len; uy /= len; uz /= len;
      octEncode(ux, uy, uz, normals, i * 2);
    }
  }
  return { quantized, normals, min, max };
}
