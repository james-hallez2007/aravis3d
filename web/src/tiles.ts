// Sends terrain and layer jobs to a few background workers (src/tile.worker.ts).
// The jobs for one tile always go to the same worker, so its downloaded heights are reused
// by the 3D terrain, the hillshade, the slope and the aspect layers.
import type { TileJob, TileReply } from "./tile.worker.ts";
import { TERRAIN_MAX_ZOOM } from "./config.ts";

type Kind = TileJob["kind"];
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never; // keeps "heights" jobs needing n
type JobInput = WithoutId<TileJob>;

const WORKERS = Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
// Jobs waiting per kind before we tell Cesium "busy, ask again later". Cesium asks again for the
// tiles it still needs, nearest first, so a fast camera move does not leave a long queue of stale tiles.
const LIMIT: Record<Kind, number> = { heights: 16, geo: 16, hillshade: 12, slope: 8, aspect: 8 };

let pool: Worker[] | null = null;
const waiting = new Map<number, { resolve: (r: TileReply) => void; worker: number }>();
const busy: Record<Kind, number> = { heights: 0, geo: 0, hillshade: 0, slope: 0, aspect: 0 };
let nextId = 1;

function workers(): Worker[] {
  if (pool) return pool;
  pool = Array.from({ length: WORKERS }, (_, i) => {
    const w = new Worker(new URL("./tile.worker.ts", import.meta.url), { type: "module", name: `tiles-${i}` });
    w.onmessage = (e: MessageEvent<TileReply>) => {
      const job = waiting.get(e.data.id);
      if (!job) return;
      waiting.delete(e.data.id);
      job.resolve(e.data);
    };
    w.onerror = (e) => {
      console.error(`Tile worker ${i} failed: ${e.message}`);
      for (const [id, job] of waiting) {
        if (job.worker !== i) continue;
        waiting.delete(id);
        job.resolve({ id, error: e.message });
      }
    };
    return w;
  });
  return pool;
}

/** Which worker handles a tile: tiles deeper than the terrain data share their ancestor's worker. */
function workerFor(z: number, x: number, y: number): number {
  const zz = Math.min(z, TERRAIN_MAX_ZOOM);
  const xx = x >> (z - zz);
  const yy = y >> (z - zz);
  const h = (Math.imul(xx, 73856093) ^ Math.imul(yy, 19349663) ^ Math.imul(zz, 83492791)) >>> 0;
  return h % WORKERS;
}

/** For a geographic terrain tile: the worker of the Mapterhorn tile under its centre (so its heights are reused). */
function workerForGeo(level: number, x: number, y: number): number {
  const w = 180 / 2 ** level;
  const lon = -180 + (x + 0.5) * w;
  const lat = 90 - (y + 0.5) * w;
  const z = Math.max(0, Math.min(TERRAIN_MAX_ZOOM, level - 2));
  const n = 2 ** z;
  const mx = Math.floor(((lon + 180) / 360) * n);
  const my = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
  return workerFor(z, mx, my);
}

export const tileBusy = (kind: Kind) => busy[kind] >= LIMIT[kind];

export function runTile(job: JobInput): Promise<TileReply> {
  const list = workers();
  const id = nextId++;
  const worker = job.kind === "geo" ? workerForGeo(job.z, job.x, job.y) : workerFor(job.z, job.x, job.y);
  busy[job.kind]++;
  return new Promise<TileReply>((resolve) => {
    waiting.set(id, { resolve, worker });
    list[worker].postMessage({ ...job, id } as TileJob);
  }).finally(() => busy[job.kind]--);
}

