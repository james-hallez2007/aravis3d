import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseTile, paintLayer } from "../src/paint.ts";

// A 16 x 16 tile with an even slope facing east (heights drop towards the east).
const size = 16;
const z = 14;
const y = 5836; // the zoom-14 tile row at 45.9 N
function eastSlope(deg: number) {
  const h = new Float32Array(size * size);
  // metres per pixel for 16 px tiles: 2 pi R cos(lat) / (16 x 2^z)
  const lat = 45.9;
  const mpp = (2 * Math.PI * 6378137 * Math.cos((lat * Math.PI) / 180)) / (size * 2 ** z);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) h[r * size + c] = 2000 - c * mpp * Math.tan((deg * Math.PI) / 180);
  return analyseTile(h, size, z, y);
}

test("slope layer paints the right band, and nothing on gentle ground", () => {
  const steep = paintLayer("slope", eastSlope(42))!;
  assert.ok(steep);
  assert.deepEqual([...steep.slice(4 * 40, 4 * 40 + 3)], [222, 38, 28]); // 40-45 degrees = red
  assert.equal(paintLayer("slope", eastSlope(20)), null); // below 30 degrees: transparent tile
});

test("aspect and hillshade layers", () => {
  const a = eastSlope(35);
  const mid = 8 * size + 8;
  assert.ok(Math.abs(a.aspectDeg[mid] - 90) < 1.5, `aspect ${a.aspectDeg[mid]}`);
  const aspect = paintLayer("aspect", a)!;
  assert.equal(aspect[mid * 4 + 3], 140); // half-transparent colour on a real slope
  const shade = paintLayer("hillshade", a)!;
  assert.equal(shade[mid * 4 + 3], 255); // the relief is opaque everywhere
  assert.equal(paintLayer("aspect", eastSlope(10)), null); // too gentle for aspect colours
});
