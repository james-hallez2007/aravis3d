// Terrain and image layers for Cesium:
//  - 3D terrain from Mapterhorn tiles
//  - layers computed from the same heights: hillshade (the black-and-white look),
//    slope bands (30-35, 35-40, 40-45, >45 degrees) and aspect
//  - IGN aerial photos and Plan IGN
// The downloading and the maths run in background workers (src/tiles.ts), so the page stays smooth.
import * as Cesium from "cesium";
import type { LayerKind } from "./paint.ts";
import { runTile, tileBusy } from "./tiles.ts";
import { CREDITS, IGN_WMTS_URL, IMAGERY_URL } from "./config.ts";

const TILE_SIZE = 512;

// ---------- 3D terrain ----------

const HEIGHTMAP_SIZE = 65; // samples per terrain tile edge

export function createTerrainProvider(): Cesium.TerrainProvider {
  const n = HEIGHTMAP_SIZE;
  return new Cesium.CustomHeightmapTerrainProvider({
    width: n,
    height: n,
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    credit: CREDITS.terrain,
    callback: (x, y, level) => {
      if (tileBusy("heights")) return undefined; // "busy": Cesium asks again on a later frame
      return runTile({ kind: "heights", z: level, x, y, n }).then((r) => r.heights ?? new Float32Array(n * n));
    },
  });
}

// ---------- Map images on the terrain ----------
// Pre-rendered tiles (python -m aravis imagery-tiles) where they exist; beyond their deepest zoom the
// deepest one is enlarged; elsewhere the background workers paint the same look from the heights.

interface Range {
  startX: number;
  endX: number;
  startY: number;
  endY: number;
}
interface ImageryIndex {
  relief: Record<string, Range[]>;
  slope: Record<string, Range[]>;
  slope_zooms: [number, number];
}

class Coverage {
  constructor(private readonly byZoom: Record<string, Range[]>) {}
  has(z: number, x: number, y: number): boolean {
    for (const r of this.byZoom[String(z)] ?? []) if (x >= r.startX && x <= r.endX && y >= r.startY && y <= r.endY) return true;
    return false;
  }
  /** The deepest covered ancestor of (z, x, y) within `depth` zoom levels: [z, x, y], or null. */
  ancestor(z: number, x: number, y: number, depth = 6): [number, number, number] | null {
    for (let d = 1; d <= depth && z - d >= 0; d++) if (this.has(z - d, x >> d, y >> d)) return [z - d, x >> d, y >> d];
    return null;
  }
}

let indexPromise: Promise<{ relief: Coverage; slope: Coverage; slopeZooms: [number, number] } | null> | null = null;
function imageryIndex() {
  indexPromise ??= fetch(`${IMAGERY_URL}built.json`, { cache: "no-cache" })
    .then((r) => (r.ok ? (r.json() as Promise<ImageryIndex>) : null))
    .then((d) => (d ? { relief: new Coverage(d.relief), slope: new Coverage(d.slope), slopeZooms: d.slope_zooms } : null))
    .catch(() => null);
  return indexPromise;
}

const blobs = new Map<string, Promise<Blob | null>>(); // a few recent tiles, for enlarging
function tileBlob(url: string): Promise<Blob | null> {
  let p = blobs.get(url);
  if (!p) {
    p = fetch(url).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    blobs.set(url, p);
    while (blobs.size > 24) blobs.delete(blobs.keys().next().value!);
  }
  return p;
}

/** One-pixel stand-in for a tile with nothing to draw (cheaper than an empty 512 px image). */
const blank = (rgba: [number, number, number, number]) => new ImageData(new Uint8ClampedArray(rgba), 1, 1);

class MapImageryProvider {
  readonly tilingScheme = new Cesium.WebMercatorTilingScheme();
  readonly rectangle = this.tilingScheme.rectangle;
  readonly tileWidth = TILE_SIZE;
  readonly tileHeight = TILE_SIZE;
  readonly minimumLevel = 0;
  readonly maximumLevel: number;
  readonly tileDiscardPolicy = undefined;
  readonly errorEvent = new Cesium.Event();
  readonly credit: Cesium.Credit;
  readonly proxy = undefined;
  readonly hasAlphaChannel: boolean;
  private readonly kind: LayerKind;
  private readonly prebuilt: "relief" | "slope" | null;
  private readonly minDataLevel: number;
  private readonly empty: ImageData;

  constructor(opts: { kind: LayerKind; prebuilt: "relief" | "slope" | null; maximumLevel: number; minDataLevel: number; transparent: boolean; credit: string }) {
    this.kind = opts.kind;
    this.prebuilt = opts.prebuilt;
    this.maximumLevel = opts.maximumLevel;
    this.minDataLevel = opts.minDataLevel;
    this.hasAlphaChannel = opts.transparent;
    this.credit = new Cesium.Credit(opts.credit);
    this.empty = blank(opts.transparent ? [0, 0, 0, 0] : [236, 238, 243, 255]);
  }

  getTileCredits(): Cesium.Credit[] {
    return [];
  }

  pickFeatures(): undefined {
    return undefined;
  }

  requestImage(x: number, y: number, level: number): Promise<ImageBitmap | ImageData> | undefined {
    if (!this.prebuilt) return this.computed(x, y, level);
    return imageryIndex().then((idx) => {
      if (!idx) return this.computed(x, y, level) ?? this.empty;
      const own = this.prebuilt === "relief" ? idx.relief : idx.slope;
      const url = (z: number, tx: number, ty: number) => `${IMAGERY_URL}${this.prebuilt}/${z}/${tx}/${ty}.webp`;
      if (own.has(level, x, y)) return this.load(url(level, x, y));
      if (this.prebuilt === "slope") {
        // inside the rendered area a missing slope tile means "nothing steep here"
        const [lo, hi] = idx.slopeZooms;
        if (level >= lo && level <= hi && idx.relief.has(level, x, y)) return this.empty;
        if (level > hi) {
          const a = idx.relief.ancestor(level, x, y);
          if (a && a[0] >= lo) {
            const z = Math.min(a[0], hi), d = level - z;
            const ax = x >> d, ay = y >> d;
            return own.has(z, ax, ay) ? this.enlarge(url(z, ax, ay), level - z, x, y) : this.empty;
          }
        }
      } else {
        const a = own.ancestor(level, x, y);
        if (a) return this.enlarge(url(...a), level - a[0], x, y);
      }
      return this.computed(x, y, level) ?? this.empty;
    });
  }

  private async load(url: string): Promise<ImageBitmap | ImageData> {
    const b = await tileBlob(url);
    return b ? createImageBitmap(b) : this.empty;
  }

  /** The part of an ancestor tile covering (level, x, y), enlarged to a full tile. */
  private async enlarge(url: string, d: number, x: number, y: number): Promise<ImageBitmap | ImageData> {
    const b = await tileBlob(url);
    if (!b) return this.empty;
    const n = 2 ** d, size = TILE_SIZE / n;
    const sx = (x % n) * size, sy = (y % n) * size;
    return createImageBitmap(b, sx, sy, size, size, { resizeWidth: TILE_SIZE, resizeHeight: TILE_SIZE, resizeQuality: "high" });
  }

  /** Painted in the background workers from the Mapterhorn heights. */
  private computed(x: number, y: number, level: number): Promise<ImageData> | undefined {
    if (level < this.minDataLevel) return Promise.resolve(this.empty); // too coarse to be meaningful
    if (tileBusy(this.kind)) return undefined; // "busy": Cesium asks again on a later frame
    return runTile({ kind: this.kind, z: level, x, y }).then((r) =>
      r.rgba ? new ImageData(r.rgba, TILE_SIZE, TILE_SIZE) : this.empty,
    );
  }
}

const imageryLayer = (opts: ConstructorParameters<typeof MapImageryProvider>[0]) =>
  new Cesium.ImageryLayer(new MapImageryProvider(opts) as unknown as Cesium.ImageryProvider);

/** Winter relief (snow and rock, shaded): the base map. */
export const createHillshadeLayer = () =>
  imageryLayer({ kind: "hillshade", prebuilt: "relief", maximumLevel: 17, minDataLevel: 0, transparent: false, credit: CREDITS.terrain });
export const createSlopeLayer = () =>
  imageryLayer({ kind: "slope", prebuilt: "slope", maximumLevel: 16, minDataLevel: 9, transparent: true, credit: CREDITS.terrain });
export const createAspectLayer = () =>
  imageryLayer({ kind: "aspect", prebuilt: null, maximumLevel: 16, minDataLevel: 9, transparent: true, credit: CREDITS.terrain });

// ---------- IGN layers ----------

function ignLayer(layer: string, format: "image/jpeg" | "image/png", maximumLevel: number) {
  return new Cesium.ImageryLayer(
    new Cesium.WebMapTileServiceImageryProvider({
      url: IGN_WMTS_URL,
      layer,
      style: "normal",
      format,
      tileMatrixSetID: "PM",
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      maximumLevel,
      credit: new Cesium.Credit(CREDITS.ign),
    }),
  );
}

export const createOrthoLayer = () => ignLayer("ORTHOIMAGERY.ORTHOPHOTOS", "image/jpeg", 19);
export const createPlanIgnLayer = () => ignLayer("GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2", "image/png", 18);
