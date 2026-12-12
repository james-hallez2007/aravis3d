// Loads Mapterhorn terrain tiles (Terrarium-encoded WebP, 512 px), decodes them to heights,
// and keeps a small in-memory cache. Runs inside the background workers (src/tile.worker.ts).
import { decodeTerrarium } from "./analysis.ts";
import { TERRAIN_URL, TERRAIN_MAX_ZOOM } from "./config.ts";

export const TILE_SIZE = 512;
const MAX_CACHED_TILES = 40; // about 1 MB each, per worker
const MAX_PARALLEL = 6; // downloads at once, per worker

const cache = new Map<string, Promise<Float32Array | null>>();
let inFlight = 0;
const queue: (() => void)[] = [];

function schedule<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      inFlight++;
      job()
        .then(resolve, reject)
        .finally(() => {
          inFlight--;
          queue.shift()?.();
        });
    };
    if (inFlight < MAX_PARALLEL) run();
    else queue.push(run);
  });
}

async function fetchAndDecode(z: number, x: number, y: number): Promise<Float32Array | null> {
  const url = TERRAIN_URL.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  const res = await fetch(url);
  if (!res.ok) return null; // 404 = no high-resolution data here; the caller falls back to the parent tile
  const blob = await res.blob();
  // Keep the raw RGB values: any colour conversion would corrupt the encoded heights.
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const { width, height } = bmp; // read before close(): a closed bitmap reports 0 x 0
  if (width !== TILE_SIZE || height !== TILE_SIZE) {
    bmp.close();
    return null;
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const { data } = ctx.getImageData(0, 0, width, height);
  return decodeTerrarium(data, width * height);
}

/** Heights of one Mapterhorn tile, or null where the tile does not exist. */
export function loadTile(z: number, x: number, y: number): Promise<Float32Array | null> {
  const key = `${z}/${x}/${y}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key); // move to the end = most recently used
    cache.set(key, hit);
    return hit;
  }
  const p = schedule(() => fetchAndDecode(z, x, y)).catch(() => null);
  cache.set(key, p);
  while (cache.size > MAX_CACHED_TILES) cache.delete(cache.keys().next().value!);
  return p;
}

/** A view of tile (z, x, y) inside the best available ancestor tile. */
export interface HeightWindow {
  tile: Float32Array;
  offX: number;
  offY: number;
  span: number; // pixels of the ancestor covered by the requested tile
}

export async function heightWindow(z: number, x: number, y: number): Promise<HeightWindow | null> {
  let zz = Math.min(z, TERRAIN_MAX_ZOOM);
  let xx = x >> (z - zz);
  let yy = y >> (z - zz);
  while (zz >= 0) {
    const tile = await loadTile(zz, xx, yy);
    if (tile) {
      const d = z - zz;
      const n = 2 ** d;
      return { tile, offX: ((x - xx * n) / n) * TILE_SIZE, offY: ((y - yy * n) / n) * TILE_SIZE, span: TILE_SIZE / n };
    }
    zz--;
    xx >>= 1;
    yy >>= 1;
  }
  return null;
}

/** Bilinear height at (u, v) in [0, 1] across the requested tile; (0, 0) is its north-west corner. */
export function sample(w: HeightWindow, u: number, v: number): number {
  const px = Math.min(TILE_SIZE - 1, Math.max(0, w.offX + u * w.span - 0.5));
  const py = Math.min(TILE_SIZE - 1, Math.max(0, w.offY + v * w.span - 0.5));
  const x0 = Math.floor(px), y0 = Math.floor(py);
  const x1 = Math.min(TILE_SIZE - 1, x0 + 1), y1 = Math.min(TILE_SIZE - 1, y0 + 1);
  const fx = px - x0, fy = py - y0;
  const t = w.tile;
  const top = t[y0 * TILE_SIZE + x0] * (1 - fx) + t[y0 * TILE_SIZE + x1] * fx;
  const bot = t[y1 * TILE_SIZE + x0] * (1 - fx) + t[y1 * TILE_SIZE + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

/** Resample the requested tile to a size x size grid (used when the data comes from an ancestor). */
export function resample(w: HeightWindow, size: number): Float32Array {
  if (w.span === TILE_SIZE && size === TILE_SIZE) return w.tile;
  const out = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) out[r * size + c] = sample(w, (c + 0.5) / size, (r + 0.5) / size);
  }
  return out;
}

/**
 * Heights at every (latitude row, longitude column) from the zoom-z tiles, bilinear between pixel
 * centres, across tile boundaries; where a tile is missing, its nearest ancestor is used.
 * Used for the terrain tiles made in the browser (src/geoterrain.ts).
 */
export async function gridHeights(z: number, lons: Float64Array, lats: Float64Array): Promise<Float64Array> {
  const n = 2 ** z;
  const MAX_LAT = 85.0511; // Web Mercator stops here: the poles of the coarsest tiles use the edge rows
  const gx = Array.from(lons, (lon) => ((Math.min(Math.max(lon, -180), 180) + 180) / 360) * n * TILE_SIZE - 0.5);
  const gy = Array.from(lats, (lat) => {
    const l = (Math.min(Math.max(lat, -MAX_LAT), MAX_LAT) * Math.PI) / 180;
    return ((1 - Math.asinh(Math.tan(l)) / Math.PI) / 2) * n * TILE_SIZE - 0.5;
  });
  const tx0 = Math.floor(Math.floor(Math.min(...gx)) / TILE_SIZE), tx1 = Math.floor((Math.floor(Math.max(...gx)) + 1) / TILE_SIZE);
  const ty0 = Math.floor(Math.floor(Math.min(...gy)) / TILE_SIZE), ty1 = Math.floor((Math.floor(Math.max(...gy)) + 1) / TILE_SIZE);
  const nx = tx1 - tx0 + 1;
  const wins = await Promise.all(
    Array.from({ length: (ty1 - ty0 + 1) * nx }, (_, i) =>
      heightWindow(z, (((tx0 + (i % nx)) % n) + n) % n, Math.min(n - 1, Math.max(0, ty0 + Math.floor(i / nx)))),
    ),
  );
  const pixel = (x: number, y: number): number => {
    const tx = Math.floor(x / TILE_SIZE), ty = Math.floor(y / TILE_SIZE);
    const w = ty < ty0 || ty > ty1 || tx < tx0 || tx > tx1 ? null : wins[(ty - ty0) * nx + (tx - tx0)];
    if (!w) return 0;
    const i = x - tx * TILE_SIZE, j = y - ty * TILE_SIZE;
    if (w.span === TILE_SIZE) return w.tile[Math.min(TILE_SIZE - 1, Math.max(0, j)) * TILE_SIZE + Math.min(TILE_SIZE - 1, Math.max(0, i))];
    return sample(w, (i + 0.5) / TILE_SIZE, (j + 0.5) / TILE_SIZE);
  };
  const out = new Float64Array(lats.length * lons.length);
  for (let r = 0; r < lats.length; r++) {
    const y0 = Math.floor(gy[r]), fy = gy[r] - y0;
    for (let c = 0; c < lons.length; c++) {
      const x0 = Math.floor(gx[c]), fx = gx[c] - x0;
      const top = pixel(x0, y0) * (1 - fx) + pixel(x0 + 1, y0) * fx;
      const bottom = pixel(x0, y0 + 1) * (1 - fx) + pixel(x0 + 1, y0 + 1) * fx;
      out[r * lons.length + c] = top * (1 - fy) + bottom * fy;
    }
  }
  return out;
}
