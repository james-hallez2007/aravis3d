/// <reference lib="webworker" />
// Background thread: downloads Mapterhorn tiles, decodes the heights and paints the computed layers.
// Doing this here keeps the page smooth while the map loads (src/tiles.ts sends the jobs).
import { analyseTile, paintLayer, type LayerKind } from "./paint.ts";
import { gridHeights, heightWindow, resample, sample, TILE_SIZE } from "./terrarium.ts";
import type { SlopeAspect } from "./analysis.ts";
import { buildGeoTile, geoRect, sourceZoom, type GeoTileData } from "./geoterrain.ts";

export type TileJob =
  | { id: number; kind: "heights"; z: number; x: number; y: number; n: number }
  | { id: number; kind: "geo"; z: number; x: number; y: number; n: number } // z = geographic level, y from the north
  | { id: number; kind: LayerKind; z: number; x: number; y: number };

export interface TileReply {
  id: number;
  heights?: Float32Array<ArrayBuffer>; // n x n samples, rows north to south
  geo?: GeoTileData; // a ready-to-use terrain tile (new terrain, outside the pre-built areas)
  rgba?: Uint8ClampedArray<ArrayBuffer> | null; // 512 x 512 pixels; null = nothing to draw
  error?: string;
}

// The three layers of one tile share the same slope/aspect calculation: keep the last few.
const MAX_ANALYSES = 8;
const analyses = new Map<string, Promise<SlopeAspect | null>>();

function analysisFor(z: number, x: number, y: number): Promise<SlopeAspect | null> {
  const key = `${z}/${x}/${y}`;
  const hit = analyses.get(key);
  if (hit) {
    analyses.delete(key);
    analyses.set(key, hit);
    return hit;
  }
  const p = heightWindow(z, x, y).then((w) => (w ? analyseTile(resample(w, TILE_SIZE), TILE_SIZE, z, y) : null));
  analyses.set(key, p);
  while (analyses.size > MAX_ANALYSES) analyses.delete(analyses.keys().next().value!);
  return p;
}

async function run(job: TileJob): Promise<[TileReply, Transferable[]]> {
  if (job.kind === "heights") {
    const n = job.n;
    const heights = new Float32Array(n * n);
    const w = await heightWindow(job.z, job.x, job.y);
    if (w) {
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) heights[r * n + c] = sample(w, c / (n - 1), r / (n - 1));
      }
    }
    return [{ id: job.id, heights }, [heights.buffer]];
  }
  if (job.kind === "geo") {
    // fetch the source tiles first (async), then build the tile from the cached heights
    const rect = geoRect(job.z, job.x, job.y);
    const m = job.n + 2;
    const dx = (rect.east - rect.west) / (job.n - 1), dy = (rect.north - rect.south) / (job.n - 1);
    const lons = Float64Array.from({ length: m }, (_, i) => rect.west + (i - 1) * dx);
    const lats = Float64Array.from({ length: m }, (_, i) => rect.north - (i - 1) * dy);
    const alt = await gridHeights(sourceZoom(job.z, job.n), lons, lats);
    const geo = buildGeoTile(rect, job.n, () => alt);
    return [{ id: job.id, geo }, [geo.quantized.buffer, geo.normals.buffer]];
  }
  const a = await analysisFor(job.z, job.x, job.y);
  const rgba = a ? paintLayer(job.kind, a) : null;
  return [{ id: job.id, rgba }, rgba ? [rgba.buffer] : []];
}

self.onmessage = (e: MessageEvent<TileJob>) => {
  run(e.data).then(
    ([reply, transfer]) => self.postMessage(reply, transfer),
    (err) => self.postMessage({ id: e.data.id, error: String(err) } satisfies TileReply),
  );
};
