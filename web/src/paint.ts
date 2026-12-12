// Paints the layers computed from the heights: hillshade, slope bands and aspect.
// Pure maths on arrays (no browser or Cesium code), so the background worker can use it and `npm test` can check it.
import { aspectColour, hillshade, metresPerPixel, rowLatitude, slopeAspect, slopeBand, type SlopeAspect } from "./analysis.ts";

export type LayerKind = "hillshade" | "slope" | "aspect";

/** Slope and aspect of a size x size Web Mercator tile (z, y = tile row). */
export function analyseTile(heights: Float32Array, size: number, z: number, y: number): SlopeAspect {
  return slopeAspect(heights, size, (row) => metresPerPixel(z, rowLatitude(z, y, row, size), size));
}

/** RGBA pixels for one layer, or null when the tile has nothing to show (fully transparent). */
export function paintLayer(kind: LayerKind, { slopeDeg, aspectDeg }: SlopeAspect): Uint8ClampedArray<ArrayBuffer> | null {
  const d = new Uint8ClampedArray(slopeDeg.length * 4);
  if (kind === "hillshade") {
    for (let i = 0, j = 0; i < slopeDeg.length; i++, j += 4) {
      // Soft light from the north-west plus a little from above: a pale, paper-like relief.
      const hs = 0.7 * hillshade(slopeDeg[i], aspectDeg[i], 315, 40) + 0.3 * hillshade(slopeDeg[i], aspectDeg[i], 0, 70);
      const g = 70 + 180 * hs;
      d[j] = g;
      d[j + 1] = g;
      d[j + 2] = g + 6;
      d[j + 3] = 255;
    }
    return d;
  }
  let any = false;
  for (let i = 0, j = 0; i < slopeDeg.length; i++, j += 4) {
    if (kind === "slope") {
      const c = slopeBand(slopeDeg[i]);
      if (!c) continue;
      d[j] = c[0];
      d[j + 1] = c[1];
      d[j + 2] = c[2];
      d[j + 3] = c[3];
    } else {
      if (slopeDeg[i] < 20 || Number.isNaN(aspectDeg[i])) continue; // aspect only matters on real slopes
      const c = aspectColour(aspectDeg[i]);
      d[j] = c[0];
      d[j + 1] = c[1];
      d[j + 2] = c[2];
      d[j + 3] = 140;
    }
    any = true;
  }
  return any ? d : null;
}
