import { test } from "node:test";
import assert from "node:assert/strict";
import { mainSummits, matches, summarise, type Filters } from "../src/finder.ts";
import type { Feature } from "../src/geo.ts";

const line = (props: Record<string, any>): Feature => ({ type: "Feature", geometry: { type: "LineString", coordinates: [[6.4, 45.9], [6.41, 45.91]] }, properties: props });
const byId = new Map<string, Feature[]>([
  ["a", [line({ id: "a", title: "Couloir Nord", summit: "Tête Pelouse", orientations: ["N"], ski_rating: "4.2", height_diff_up: 1200, metrics: { max_slope_100m_deg: 41 } })]],
  ["b", [line({ id: "b", title: "Combe Sud", summit: "L'Étale", ski_rating: "2.2", metrics: { max_slope_100m_deg: 31, aspect_mix: { S: 0.7, SW: 0.3 } } })]],
  ["c", [line({ id: "c", title: "Sans données", summit: "Mont X" })]],
]);
const none = (): Filters => ({ text: "", aspects: new Set(), maxSteep: null, maxGrade: null });

test("summaries take aspects from the source, else from the terrain", () => {
  const s = summarise(byId);
  assert.deepEqual(s.map((r) => r.id), ["b", "c", "a"]); // sorted by summit name (French order)
  assert.deepEqual(s.find((r) => r.id === "b")!.aspects, ["S", "SW"]);
  assert.equal(s.find((r) => r.id === "a")!.grade, 4.2);
});

test("filters", () => {
  const s = summarise(byId);
  const ids = (f: Filters) => s.filter((r) => matches(r, f)).map((r) => r.id).sort();
  assert.deepEqual(ids(none()), ["a", "b", "c"]);
  assert.deepEqual(ids({ ...none(), text: "etale" }), ["b"]); // accents ignored
  assert.deepEqual(ids({ ...none(), aspects: new Set(["N", "NE"]) }), ["a"]);
  assert.deepEqual(ids({ ...none(), maxSteep: 35 }), ["b"]); // unknown steepness excluded once a limit is set
  assert.deepEqual(ids({ ...none(), maxGrade: 4 }), ["a", "b"]); // 4.2 counts as grade 4
  assert.deepEqual(ids({ ...none(), maxGrade: 3 }), ["b"]);
});

import { nearbyPlaces, routesOfSummit, type Place } from "../src/finder.ts";
import { toGpxTracks } from "../src/geo.ts";

test("routes of a summit: same name, or passing close by", () => {
  const pelouse: Place = { slug: "tete-pelouse", name: "Tête Pelouse", kind: "peak", ele: 2537, lon: 6.4, lat: 45.9 };
  const near = new Map<string, Feature[]>([
    ["a", [line({ id: "a", summit: "Tête Pelouse" })]], // same name
    ["d", [{ type: "Feature", geometry: { type: "LineString", coordinates: [[6.4003, 45.9002], [6.5, 46]] }, properties: { id: "d", summit: "Autre" } }]], // ~30 m away
    ["e", [{ type: "Feature", geometry: { type: "LineString", coordinates: [[6.5, 46], [6.6, 46.1]] }, properties: { id: "e", summit: "Loin" } }]],
  ]);
  assert.deepEqual(routesOfSummit(pelouse, near).sort(), ["a", "d"]);
});

test("nearby places are sorted by distance and exclude the place itself", () => {
  const p = (slug: string, lon: number, lat: number): Place => ({ slug, name: slug, kind: "peak", ele: 2000, lon, lat });
  const centre = p("centre", 6.4, 45.9);
  const out = nearbyPlaces(centre, [centre, p("far", 6.5, 45.9), p("b", 6.41, 45.9), p("a", 6.405, 45.9)], 3000);
  assert.deepEqual(out.map((x) => x.slug), ["a", "b"]);
  assert.ok(out[0].distance > 350 && out[0].distance < 420);
});

test("download-all GPX has one track per route", () => {
  const gpx = toGpxTracks("All", [
    { name: "One", parts: [[[6.4, 45.9], [6.41, 45.91]]] },
    { name: "Two", parts: [[[6.4, 45.9, 2000], [6.41, 45.91, 2100]]], link: "https://example.org" },
  ]);
  assert.equal(gpx.match(/<trk>/g)?.length, 2);
  assert.ok(gpx.includes("<ele>2100.0</ele>") && gpx.includes('href="https://example.org"'));
});

test("only the highest peak around gets a name", () => {
  const peak = (slug: string, ele: number | null, lon: number, lat: number, kind: Place["kind"] = "peak"): Place => ({ slug, name: slug, kind, ele, lon, lat });
  const places = [
    peak("big", 2750, 6.556, 45.957),
    peak("shoulder", 2600, 6.56, 45.96), // 500 m from "big", lower: dot only
    peak("far", 2400, 6.47, 45.905), // 8 km away: the highest around there
    peak("low", 1500, 6.30, 45.85), // below 1800 m: dot only
    peak("pass", 2900, 6.557, 45.958, "saddle"), // not a peak
    peak("unknown", null, 6.40, 45.80),
    peak("twin-a", 2100, 6.35, 45.90),
    peak("twin-b", 2100, 6.351, 45.90), // same height: one name only (alphabetical)
  ];
  assert.deepEqual([...mainSummits(places)].sort(), ["big", "far", "twin-a"]);
});

test("route filters and summaries also cope with an empty list", () => {
  assert.deepEqual(summarise(new Map()), []);
  assert.deepEqual([...mainSummits([])], []);
});
