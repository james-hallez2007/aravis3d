// Terrain and image layers for Cesium:
//  - 3D terrain from Mapterhorn tiles
//  - layers computed from the same heights: hillshade (the black-and-white look),
//    slope bands (30-35, 35-40, 40-45, >45 degrees) and aspect
//  - IGN aerial photos and Plan IGN
// The downloading and the maths run in background workers (src/tiles.ts), so the page stays smooth.
import * as Cesium from "cesium";
import type { LayerKind } from "./paint.ts";
import { runTile, tileBusy } from "./tiles.ts";
import { CREDITS, IGN_WMTS_URL } from "./config.ts";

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

// ---------- Layers computed from the heights ----------

/** One-pixel stand-in for a tile with nothing to draw (cheaper than an empty 512 px image). */
const blank = (rgba: [number, number, number, number]) => new ImageData(new Uint8ClampedArray(rgba), 1, 1);

/**
 * A minimal Cesium imagery provider whose 512 px tiles are painted by the background workers
 * from the Mapterhorn tile with the same z/x/y.
 */
class ComputedImageryProvider {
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
  private readonly minDataLevel: number;
  private readonly empty: ImageData;

  constructor(opts: { kind: LayerKind; maximumLevel: number; minDataLevel: number; transparent: boolean; credit: string }) {
    this.kind = opts.kind;
    this.maximumLevel = opts.maximumLevel;
    this.minDataLevel = opts.minDataLevel;
    this.hasAlphaChannel = opts.transparent;
    this.credit = new Cesium.Credit(opts.credit);
    this.empty = blank(opts.transparent ? [0, 0, 0, 0] : [214, 217, 222, 255]);
  }

  getTileCredits(): Cesium.Credit[] {
    return [];
  }

  pickFeatures(): undefined {
    return undefined;
  }

  // Cesium accepts ImageData as a tile image: no canvas needed on the page.
  requestImage(x: number, y: number, level: number): Promise<ImageData> | undefined {
    if (level < this.minDataLevel) return Promise.resolve(this.empty); // too coarse to be meaningful
    if (tileBusy(this.kind)) return undefined; // "busy": Cesium asks again on a later frame
    return runTile({ kind: this.kind, z: level, x, y }).then((r) =>
      r.rgba ? new ImageData(r.rgba, TILE_SIZE, TILE_SIZE) : this.empty,
    );
  }
}

const computedLayer = (kind: LayerKind, maximumLevel: number, minDataLevel: number, transparent: boolean) =>
  new Cesium.ImageryLayer(
    new ComputedImageryProvider({ kind, maximumLevel, minDataLevel, transparent, credit: CREDITS.terrain }) as unknown as Cesium.ImageryProvider,
  );

export const createHillshadeLayer = () => computedLayer("hillshade", 17, 0, false);
export const createSlopeLayer = () => computedLayer("slope", 17, 9, true);
export const createAspectLayer = () => computedLayer("aspect", 16, 9, true);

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
