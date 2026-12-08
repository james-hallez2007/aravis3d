// Run with: npm test   (Node's built-in test runner, TypeScript types stripped by Node)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aspectSector, decodeTerrarium, hillshade, metresPerPixel, rowLatitude, slopeAspect, slopeBand,
} from "../src/analysis.ts";
import { alpsTimeToUtc, overpassToGeoJSON, toGpx, zoneOffsetMinutes } from "../src/geo.ts";

/** A tilted plane: height rises `riseEast` m per metre eastwards and `riseNorth` m per metre northwards. */
function plane(size: number, cell: number, riseEast: number, riseNorth: number): Float32Array {
  const h = new Float32Array(size * size);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) h[r * size + c] = 1000 + c * cell * riseEast - r * cell * riseNorth;
  return h;
}

test("Terrarium decoding", () => {
  // 1000 m = 33768 = 131*256 + 232 -> R=131, G=232, B=0
  const h = decodeTerrarium([131, 232, 0, 255, 128, 0, 128, 255], 2);
  assert.equal(h[0], 1000);
  assert.equal(h[1], 0.5);
});

test("a 35 degree east-facing slope is measured as 35 degrees, facing east", () => {
  const rise = Math.tan((35 * Math.PI) / 180);
  const { slopeDeg, aspectDeg } = slopeAspect(plane(9, 2, -rise, 0), 9, () => 2); // falls towards the east
  const mid = 4 * 9 + 4;
  assert.ok(Math.abs(slopeDeg[mid] - 35) < 1e-3, `slope ${slopeDeg[mid]}`);
  assert.ok(Math.abs(aspectDeg[mid] - 90) < 1e-3, `aspect ${aspectDeg[mid]}`);
});

test("edge pixels are not underestimated", () => {
  const rise = Math.tan((40 * Math.PI) / 180);
  const { slopeDeg } = slopeAspect(plane(6, 1, rise, 0), 6, () => 1);
  for (const k of [0, 5, 30, 35]) assert.ok(Math.abs(slopeDeg[k] - 40) < 1e-3, `pixel ${k}: ${slopeDeg[k]}`);
});

test("a slope rising to the north faces south", () => {
  const { aspectDeg } = slopeAspect(plane(9, 1, 0, 0.5), 9, () => 1);
  assert.ok(Math.abs(aspectDeg[40] - 180) < 1e-3);
  assert.equal(aspectSector(aspectDeg[40]), 4); // S
});

test("flat ground has no aspect", () => {
  const { slopeDeg, aspectDeg } = slopeAspect(new Float32Array(25).fill(1500), 5, () => 1);
  assert.equal(slopeDeg[12], 0);
  assert.ok(Number.isNaN(aspectDeg[12]));
});

test("slope bands", () => {
  assert.equal(slopeBand(29.9), null);
  assert.deepEqual(slopeBand(30)?.slice(0, 3), [245, 214, 0]);
  assert.deepEqual(slopeBand(44.9)?.slice(0, 3), [222, 38, 28]);
  assert.deepEqual(slopeBand(60)?.slice(0, 3), [120, 40, 150]);
});

test("pixel size in La Clusaz at zoom 15 is about 1.65 m for 512 px tiles", () => {
  const m = metresPerPixel(15, 45.9, 512);
  assert.ok(m > 1.6 && m < 1.7, String(m));
  assert.ok(Math.abs(rowLatitude(0, 0, 255.5, 512)) < 1e-9); // the equator is mid-tile at zoom 0
});

test("hillshade is brightest facing the light", () => {
  assert.ok(hillshade(30, 315, 315, 45) > hillshade(30, 135, 315, 45));
});

test("Overpass to GeoJSON", () => {
  const fc = overpassToGeoJSON({
    elements: [
      { type: "node", id: 1, lat: 45.9, lon: 6.4, tags: { natural: "peak", name: "Test", ele: "2000" } },
      { type: "way", id: 2, tags: { "piste:type": "downhill" }, geometry: [{ lat: 45.9, lon: 6.4 }, { lat: 45.91, lon: 6.41 }] },
      {
        type: "way", id: 3, tags: { "piste:type": "snow_park" },
        geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 0, lon: 0 }],
      },
    ],
  });
  assert.deepEqual(fc.features.map((f) => f.geometry.type), ["Point", "LineString", "Polygon"]);
  assert.equal(fc.features[0].properties.osm_id, "node/1");
});

test("GPX output escapes names and keeps elevations", () => {
  const gpx = toGpx("Combe <Balme> & co", [[[6.4, 45.9, 2000], [6.41, 45.91]], [[6.42, 45.92], [6.43, 45.93]]]);
  assert.ok(gpx.includes("Combe &lt;Balme&gt; &amp; co"));
  assert.ok(gpx.includes("<ele>2000.0</ele>"));
  assert.equal(gpx.match(/<trkseg>/g)?.length, 2);
});

test("Alps local time to UTC handles winter and summer time", () => {
  assert.equal(alpsTimeToUtc("2027-02-14", 11 * 60).toISOString(), "2027-02-14T10:00:00.000Z");
  assert.equal(alpsTimeToUtc("2027-07-14", 11 * 60).toISOString(), "2027-07-14T09:00:00.000Z");
  assert.equal(zoneOffsetMinutes("Europe/Paris", Date.UTC(2027, 0, 1)), 60);
});
