// Terrain and image layers for Cesium:
//  - 3D terrain from Mapterhorn tiles
//  - layers computed in the browser from the same heights: hillshade (the black-and-white look),
//    slope bands (30-35, 35-40, 40-45, >45 degrees) and aspect
//  - IGN aerial photos and Plan IGN
import * as Cesium from "cesium";
import {
  aspectColour, hillshade, metresPerPixel, rowLatitude, slopeAspect, slopeBand,
} from "./analysis.ts";
import { heightWindow, resample, sample, TILE_SIZE, type HeightWindow } from "./terrarium.ts";
import { CREDITS, IGN_WMTS_URL } from "./config.ts";

// ---------- 3D terrain ----------

const HEIGHTMAP_SIZE = 65; // samples per terrain tile edge
let terrainPending = 0;

export function createTerrainProvider(): Cesium.TerrainProvider {
  const n = HEIGHTMAP_SIZE;
  return new Cesium.CustomHeightmapTerrainProvider({
    width: n,
    height: n,
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    credit: CREDITS.terrain,
    callback: (x, y, level) => {
      if (terrainPending >= 12) return undefined; // "busy": Cesium asks again on a later frame
      terrainPending++;
      return heightWindow(level, x, y)
        .then((w) => {
          const out = new Float32Array(n * n); // rows run north to south, like the image tiles
          if (!w) return out;
          for (let r = 0; r < n; r++) {
            for (let c = 0; c < n; c++) out[r * n + c] = sample(w, c / (n - 1), r / (n - 1));
          }
          return out;
        })
        .finally(() => terrainPending--);
    },
  });
}

// ---------- Layers computed from the heights ----------

type Painter = (w: HeightWindow, z: number, y: number, img: ImageData) => boolean;

/**
 * A minimal Cesium imagery provider whose tiles are drawn in the browser.
 * Each 512 px tile is computed from the Mapterhorn tile with the same z/x/y.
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
  private readonly paint: Painter;
  private readonly minDataLevel: number;

  constructor(opts: { paint: Painter; maximumLevel: number; minDataLevel: number; transparent: boolean; credit: string }) {
    this.paint = opts.paint;
    this.maximumLevel = opts.maximumLevel;
    this.minDataLevel = opts.minDataLevel;
    this.hasAlphaChannel = opts.transparent;
    this.credit = new Cesium.Credit(opts.credit);
  }

  getTileCredits(): Cesium.Credit[] {
    return [];
  }

  pickFeatures(): undefined {
    return undefined;
  }

  requestImage(x: number, y: number, level: number): Promise<HTMLCanvasElement> {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = TILE_SIZE;
    if (level < this.minDataLevel) return Promise.resolve(canvas); // too coarse to be meaningful: leave empty
    return heightWindow(level, x, y).then((w) => {
      if (!w) return canvas;
      const ctx = canvas.getContext("2d")!;
      const img = ctx.createImageData(TILE_SIZE, TILE_SIZE);
      if (this.paint(w, level, y, img)) ctx.putImageData(img, 0, 0);
      return canvas;
    });
  }
}

function terrainAnalysis(w: HeightWindow, z: number, y: number) {
  const heights = resample(w, TILE_SIZE);
  return slopeAspect(heights, TILE_SIZE, (row) => metresPerPixel(z, rowLatitude(z, y, row, TILE_SIZE), TILE_SIZE));
}

const paintHillshade: Painter = (w, z, y, img) => {
  const { slopeDeg, aspectDeg } = terrainAnalysis(w, z, y);
  const d = img.data;
  for (let i = 0, j = 0; i < slopeDeg.length; i++, j += 4) {
    // Soft light from the north-west plus a little from above: a pale, paper-like relief.
    const hs = 0.7 * hillshade(slopeDeg[i], aspectDeg[i], 315, 40) + 0.3 * hillshade(slopeDeg[i], aspectDeg[i], 0, 70);
    const g = 70 + 180 * hs;
    d[j] = g;
    d[j + 1] = g;
    d[j + 2] = Math.min(255, g + 6);
    d[j + 3] = 255;
  }
  return true;
};

const paintSlope: Painter = (w, z, y, img) => {
  const { slopeDeg } = terrainAnalysis(w, z, y);
  const d = img.data;
  let any = false;
  for (let i = 0, j = 0; i < slopeDeg.length; i++, j += 4) {
    const c = slopeBand(slopeDeg[i]);
    if (!c) continue;
    d[j] = c[0];
    d[j + 1] = c[1];
    d[j + 2] = c[2];
    d[j + 3] = c[3];
    any = true;
  }
  return any;
};

const paintAspect: Painter = (w, z, y, img) => {
  const { slopeDeg, aspectDeg } = terrainAnalysis(w, z, y);
  const d = img.data;
  for (let i = 0, j = 0; i < slopeDeg.length; i++, j += 4) {
    if (slopeDeg[i] < 20 || Number.isNaN(aspectDeg[i])) continue; // aspect only matters on real slopes
    const c = aspectColour(aspectDeg[i]);
    d[j] = c[0];
    d[j + 1] = c[1];
    d[j + 2] = c[2];
    d[j + 3] = 140;
  }
  return true;
};

const asProvider = (p: ComputedImageryProvider) => p as unknown as Cesium.ImageryProvider;

export const createHillshadeLayer = () =>
  new Cesium.ImageryLayer(
    asProvider(new ComputedImageryProvider({ paint: paintHillshade, maximumLevel: 17, minDataLevel: 0, transparent: false, credit: CREDITS.terrain })),
  );

export const createSlopeLayer = () =>
  new Cesium.ImageryLayer(
    asProvider(new ComputedImageryProvider({ paint: paintSlope, maximumLevel: 17, minDataLevel: 9, transparent: true, credit: CREDITS.terrain })),
  );

export const createAspectLayer = () =>
  new Cesium.ImageryLayer(
    asProvider(new ComputedImageryProvider({ paint: paintAspect, maximumLevel: 16, minDataLevel: 9, transparent: true, credit: CREDITS.terrain })),
  );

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
