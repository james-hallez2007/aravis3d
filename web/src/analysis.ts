// Pure terrain maths, shared by the 3D terrain, the slope layer and the hillshade.
// No browser or Cesium code here, so it can be unit-tested with `npm test`.

export const EARTH_RADIUS_M = 6378137;

/** Terrarium encoding (Mapterhorn tiles): height = R*256 + G + B/256 - 32768 metres. */
export function decodeTerrarium(rgba: ArrayLike<number>, pixelCount: number): Float32Array {
  const out = new Float32Array(pixelCount);
  for (let i = 0, j = 0; i < pixelCount; i++, j += 4) {
    out[i] = rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] / 256 - 32768;
  }
  return out;
}

/** Latitude (degrees) of the centre of pixel row `row` in Web Mercator tile (z, y) of `size` pixels. */
export function rowLatitude(z: number, y: number, row: number, size: number): number {
  const n = Math.PI - (2 * Math.PI * (y + (row + 0.5) / size)) / 2 ** z;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
}

/** Ground size of one pixel (metres) at a latitude, for a Web Mercator tile of `size` pixels at zoom z. */
export function metresPerPixel(z: number, latDeg: number, size: number): number {
  return (2 * Math.PI * EARTH_RADIUS_M * Math.cos((latDeg * Math.PI) / 180)) / (size * 2 ** z);
}

export interface SlopeAspect {
  slopeDeg: Float32Array;
  /** Compass direction the slope faces (downhill), 0 = north, 90 = east. NaN on flat ground. */
  aspectDeg: Float32Array;
}

/**
 * Slope and aspect with Horn's 3x3 method.
 * `cellSize(row)` returns the pixel size in metres for that row (Web Mercator pixels shrink with latitude).
 * Edges reuse the nearest valid pixel.
 */
export function slopeAspect(h: Float32Array, size: number, cellSize: (row: number) => number): SlopeAspect {
  const slopeDeg = new Float32Array(size * size);
  const aspectDeg = new Float32Array(size * size);
  const at = (r: number, c: number) => h[r * size + c];
  for (let r = 0; r < size; r++) {
    const cs = cellSize(r);
    // At the tile edge the missing neighbour is replaced by the pixel itself, so the
    // difference spans one cell instead of two: divide by the real distance, not 2 cells.
    const rn = Math.max(0, r - 1), rs = Math.min(size - 1, r + 1);
    const dyCells = rs - rn;
    for (let c = 0; c < size; c++) {
      const cw = Math.max(0, c - 1), ce = Math.min(size - 1, c + 1);
      const dxCells = ce - cw;
      const a = at(rn, cw), b = at(rn, c), cc = at(rn, ce);
      const d = at(r, cw), f = at(r, ce);
      const g = at(rs, cw), hh = at(rs, c), i = at(rs, ce);
      // Rows run north to south, so +dzdy means "rises towards the south".
      const dzdx = dxCells ? (cc + 2 * f + i - (a + 2 * d + g)) / (4 * dxCells * cs) : 0;
      const dzdy = dyCells ? (g + 2 * hh + i - (a + 2 * b + cc)) / (4 * dyCells * cs) : 0;
      const k = r * size + c;
      slopeDeg[k] = (Math.atan(Math.hypot(dzdx, dzdy)) * 180) / Math.PI;
      const east = -dzdx; // downhill direction, east component
      const north = dzdy; // downhill direction, north component (= -(rise to the north))
      aspectDeg[k] = east === 0 && north === 0 ? NaN : ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
    }
  }
  return { slopeDeg, aspectDeg };
}

/** Steep3D-style slope bands. Colours follow the usual Alpine convention (yellow, orange, red, violet). */
export const SLOPE_BANDS: { min: number; max: number; rgba: [number, number, number, number]; label: string }[] = [
  { min: 30, max: 35, rgba: [245, 214, 0, 150], label: "30–35°" },
  { min: 35, max: 40, rgba: [242, 140, 0, 165], label: "35–40°" },
  { min: 40, max: 45, rgba: [222, 38, 28, 175], label: "40–45°" },
  { min: 45, max: 90, rgba: [120, 40, 150, 185], label: "> 45°" },
];

export function slopeBand(deg: number): [number, number, number, number] | null {
  for (const b of SLOPE_BANDS) if (deg >= b.min && deg < b.max) return b.rgba;
  return null;
}

/** Eight compass sectors for the aspect layer. */
export const ASPECT_SECTORS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
const ASPECT_RGB: [number, number, number][] = [
  [40, 70, 200], [60, 150, 220], [90, 190, 120], [230, 210, 60],
  [235, 130, 40], [220, 60, 60], [170, 60, 170], [90, 60, 190],
];

export function aspectSector(deg: number): number {
  return Math.floor(((deg + 22.5) % 360) / 45);
}

export function aspectColour(deg: number): [number, number, number] {
  return ASPECT_RGB[aspectSector(deg)];
}

/** Classic hillshade, 0..1. Light from `azimuthDeg` (compass) at `altitudeDeg` above the horizon. */
export function hillshade(slopeDeg: number, aspect: number, azimuthDeg = 315, altitudeDeg = 45): number {
  const rad = Math.PI / 180;
  const zen = (90 - altitudeDeg) * rad;
  const s = slopeDeg * rad;
  const a = Number.isNaN(aspect) ? 0 : aspect * rad;
  const v = Math.cos(zen) * Math.cos(s) + Math.sin(zen) * Math.sin(s) * Math.cos(azimuthDeg * rad - a);
  return Math.max(0, Math.min(1, v));
}
