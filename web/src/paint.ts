// Paints the layers computed from the heights: hillshade, slope bands and aspect.
// Pure maths on arrays (no browser or Cesium code), so the background worker can use it and `npm test` can check it.
import { aspectColour, hillshade, metresPerPixel, rowLatitude, slopeAspect, slopeBand, type SlopeAspect } from "./analysis.ts";

export type LayerKind = "hillshade" | "slope" | "aspect";

// Winter relief: snow white, grey rock where it is too steep for snow, light from the north-west,
// west and north, bluish shadows. Same palette as the pre-rendered images (pipeline/aravis/imagery_tiles.py).
const SNOW_LIT = [250, 251, 253], SNOW_SHADE = [150, 164, 188];
const ROCK_LIT = [178, 172, 163], ROCK_SHADE = [66, 64, 62];

/** Writes the relief colour of one pixel (RGB) into `out` at `j`. */
export function reliefColour(slopeDeg: number, aspectDeg: number, out: Uint8ClampedArray, j: number) {
  const light = 0.55 * hillshade(slopeDeg, aspectDeg, 315, 45) + 0.2 * hillshade(slopeDeg, aspectDeg, 270, 55) + 0.25 * hillshade(slopeDeg, aspectDeg, 0, 55);
  const shade = Math.min(1, Math.max(0, 0.22 + 0.88 * light));
  const t = Math.min(1, Math.max(0, (slopeDeg - 38) / 16));
  const rock = t * t * (3 - 2 * t);
  const sk = shade ** 1.25;
  for (let k = 0; k < 3; k++) {
    const snow = SNOW_SHADE[k] + (SNOW_LIT[k] - SNOW_SHADE[k]) * sk;
    const stone = ROCK_SHADE[k] + (ROCK_LIT[k] - ROCK_SHADE[k]) * shade;
    out[j + k] = Math.floor(snow + (stone - snow) * rock); // floor: same rounding as the pipeline's astype(uint8)
  }
}

/** Slope and aspect of a size x size Web Mercator tile (z, y = tile row). */
export function analyseTile(heights: Float32Array, size: number, z: number, y: number): SlopeAspect {
  return slopeAspect(heights, size, (row) => metresPerPixel(z, rowLatitude(z, y, row, size), size));
}

/** RGBA pixels for one layer, or null when the tile has nothing to show (fully transparent). */
export function paintLayer(kind: LayerKind, { slopeDeg, aspectDeg }: SlopeAspect): Uint8ClampedArray<ArrayBuffer> | null {
  const d = new Uint8ClampedArray(slopeDeg.length * 4);
  if (kind === "hillshade") {
    for (let i = 0, j = 0; i < slopeDeg.length; i++, j += 4) {
      reliefColour(slopeDeg[i], aspectDeg[i], d, j);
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
