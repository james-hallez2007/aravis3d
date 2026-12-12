// The new terrain: RAF20 height reference and the terrain tiles made in the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toEllipsoid, undulation } from "../src/geoid.ts";
import { buildGeoTile, geoRect, sourceZoom } from "../src/geoterrain.ts";

test("RAF20: same N as the pipeline and PROJ (51.0065 m at La Clusaz)", () => {
  assert.ok(Math.abs(undulation(6.4237, 45.9046) - 51.0065) < 2e-3, String(undulation(6.4237, 45.9046)));
  assert.ok(Math.abs(undulation(6.3703, 45.8617) - 50.7564) < 2e-3);
  assert.ok(Math.abs(undulation(6.5556, 45.9558) - 51.432) < 2e-3);
  // ellipsoid height = altitude + N
  assert.ok(Math.abs(toEllipsoid(6.4237, 45.9046, 1000) - 1051.0065) < 2e-3);
});

test("RAF20 varies across the Aravis: no single offset fits", () => {
  const ns = [[6.25, 45.77], [6.58, 46.02], [6.25, 46.02], [6.58, 45.77]].map(([lo, la]) => undulation(lo, la));
  assert.ok(Math.max(...ns) - Math.min(...ns) > 1, ns.join(", "));
});

test("geographic tiles: level 17 near La Clusaz is about 106 m x 153 m, y counted from the north", () => {
  const level = 17;
  const w = 180 / 2 ** level;
  const x = Math.floor((6.4237 + 180) / w), y = Math.floor((90 - 45.9046) / w);
  const r = geoRect(level, x, y);
  assert.ok(r.west <= 6.4237 && 6.4237 < r.east && r.south < 45.9046 && 45.9046 <= r.north);
  const ew = (r.east - r.west) * 111320 * Math.cos((45.9 * Math.PI) / 180);
  assert.ok(Math.abs(ew - 106.4) < 1, String(ew));
  assert.equal(sourceZoom(17, 65), 15); // one Mapterhorn pixel per grid step
  assert.equal(sourceZoom(17, 129), 16);
  assert.equal(sourceZoom(19, 65), 17);
});

test("a browser-made tile: heights + RAF20, quantised over the full range, normals face the slope", () => {
  const rect = geoRect(16, 68646, 15734);
  const n = 17;
  // a plane rising 0.5 m per metre towards the east
  const tile = buildGeoTile(rect, n, (lons, lats) => {
    const out = new Float64Array(lats.length * lons.length);
    for (let r = 0; r < lats.length; r++) for (let c = 0; c < lons.length; c++) out[r * lons.length + c] = 1500 + (lons[c] - 6.4) * 77_400 * 0.5;
    return out;
  });
  const count = n * n;
  assert.equal(tile.quantized.length, 3 * count);
  assert.equal(tile.normals.length, 2 * count);
  const lonMid = (rect.west + rect.east) / 2, latMid = (rect.south + rect.north) / 2;
  const expectMin = 1500 + (rect.west - 6.4) * 77_400 * 0.5 + undulation(rect.west, latMid);
  assert.ok(Math.abs(tile.min - expectMin) < 0.05, `${tile.min} vs ${expectMin}`);
  // corners: u, v at 0 / 32767; heights span the whole 0..32767 range
  assert.equal(tile.quantized[0], 0);
  assert.equal(tile.quantized[count], 32767); // first row is the north edge
  assert.equal(Math.max(...tile.quantized.slice(2 * count)), 32767);
  // the normal of a slope rising to the east leans west: decode the centre normal and compare with "up"
  const i = Math.floor(n / 2) * n + Math.floor(n / 2);
  const ox = (tile.normals[2 * i] / 255) * 2 - 1, oy = (tile.normals[2 * i + 1] / 255) * 2 - 1;
  let nz = 1 - Math.abs(ox) - Math.abs(oy), nx = ox, ny = oy;
  if (nz < 0) { const tx = nx; nx = (1 - Math.abs(ny)) * Math.sign(tx || 1); ny = (1 - Math.abs(tx)) * Math.sign(ny || 1); }
  const len = Math.hypot(nx, ny, nz);
  const lon = (lonMid * Math.PI) / 180, lat = (latMid * Math.PI) / 180;
  const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  const east = [-Math.sin(lon), Math.cos(lon), 0];
  const dotUp = (nx * up[0] + ny * up[1] + nz * up[2]) / len;
  const dotEast = (nx * east[0] + ny * east[1] + nz * east[2]) / len;
  // slope of 0.5 -> normal tilted atan(0.5) = 26.6 degrees from vertical, towards the west
  assert.ok(Math.abs(dotUp - Math.cos(Math.atan(0.5))) < 0.02, `up ${dotUp}`);
  assert.ok(dotEast < -0.4, `east ${dotEast}`);
});

import { reliefColour } from "../src/paint.ts";

test("winter relief: same colours as the pre-rendered images (pipeline/aravis/imagery_tiles.py)", () => {
  // reference values printed by relief_rgb() in Python for these slope/aspect pairs
  const cases: [number, number, [number, number, number]][] = [
    [0, NaN, [236, 238, 243]],
    [30, 315, [250, 251, 253]],
    [30, 135, [196, 204, 218]],
    [50, 315, [189, 184, 177]],
    [50, 135, [111, 110, 110]],
    [70, 0, [154, 149, 142]],
  ];
  const out = new Uint8ClampedArray(4);
  for (const [s, a, rgb] of cases) {
    reliefColour(s, a, out, 0);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(out[k] - rgb[k]) <= 1, `slope ${s} aspect ${a}: ${[...out.slice(0, 3)]} vs ${rgb}`);
  }
});
