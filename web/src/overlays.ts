// Vector overlays: pistes, lifts, summits and huts from OpenStreetMap, and ski routes from the pipeline.
//
// Everything is drawn in 3D at its LiDAR altitude (routes: python -m aravis metrics; the rest:
// python -m aravis drape-osm), so the browser does not have to fit hundreds of lines and dots onto
// the terrain while it loads. Routes stay visible, faint, where the terrain hides them.
// Files without altitudes still work: their lines and dots are fitted onto the terrain as before.
import * as Cesium from "cesium";
import { AREA, DATA_URLS, OVERPASS_URLS } from "./config.ts";
import { overpassQuery, overpassToGeoJSON, slugify, type Feature, type FeatureCollection } from "./geo.ts";
import { type Place } from "./finder.ts";

const INK = Cesium.Color.fromCssColorString("#1e2430");
const PISTE_COLOURS: Record<string, string> = {
  novice: "#2e9e44",
  easy: "#2563d9",
  intermediate: "#d62424",
  advanced: "#1e2430",
  expert: "#1e2430",
  freeride: "#ef7d00",
  extreme: "#ef7d00",
};
const LIFT_TYPES = new Set([
  "cable_car", "gondola", "mixed_lift", "chair_lift", "drag_lift", "t-bar", "j-bar", "platter", "rope_tow", "magic_carpet",
]);

/** Route colour by activity: blue ski touring, crimson snow/ice/mixed, orange rock. */
export const ACTIVITY_COLOURS: Record<string, string> = {
  skitouring: "#2a5bd7",
  snow_ice_mixed: "#c2185b",
  ice_climbing: "#c2185b",
  mountain_climbing: "#e07b00",
  rock_climbing: "#e07b00",
  hiking: "#5b6b2f",
};
/** Route colour by ski grade (Toponeige): green up to 2, blue 3, red 4, black 5 and above. */
export const GRADE_COLOURS = [
  { max: 2.9, colour: "#2e9e44", key: "grade12" },
  { max: 3.9, colour: "#2a5bd7", key: "grade3" },
  { max: 4.9, colour: "#d62424", key: "grade4" },
  { max: 99, colour: "#1e2430", key: "grade5" },
] as const;
export type ColourMode = "activity" | "difficulty";

export function routeColourCss(p: Record<string, any>, mode: ColourMode): string {
  if (mode === "difficulty") {
    const g = parseFloat(String(p.ski_rating ?? ""));
    if (!Number.isFinite(g)) return "#7a8091";
    return GRADE_COLOURS.find((b) => g <= b.max)!.colour;
  }
  return ACTIVITY_COLOURS[p.activity] ?? ACTIVITY_COLOURS.skitouring;
}

const WIDTH = { piste: 1.4, lift: 1.3, route: 3.2, selected: 5.5 };
// Heights above the ground at which lines are drawn (metres): above the terrain surface even where
// a distant, simplified terrain tile cuts a little higher than the real ground.
const LIFT = { route: 3, piste: 2, lift: 8, dot: 3 };
// How far away (metres) each kind of dot stays visible.
const DOT_RANGE: Record<Place["kind"], number> = { peak: 30000, saddle: 12000, hut: 12000, access: 9000 };

async function fetchJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** OSM features: the pipeline's file if present, otherwise a live Overpass query (each server in turn). */
export async function loadOsm(): Promise<{ data: FeatureCollection | null; live: boolean }> {
  const local = await fetchJson(DATA_URLS.osm);
  if (local?.features) return { data: local, live: false };
  const body = new URLSearchParams({ data: overpassQuery(AREA.bbox_wgs84) }).toString();
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) {
        console.warn(`Overpass ${url} answered ${res.status}; trying the next server`);
        continue;
      }
      const fc = overpassToGeoJSON(await res.json());
      if (fc.features.length) return { data: fc, live: true };
    } catch (e) {
      console.warn(`Overpass ${url} failed (${e}); trying the next server`);
    }
  }
  return { data: null, live: true };
}

export async function loadRoutes(): Promise<FeatureCollection | null> {
  const data = await fetchJson(DATA_URLS.routes);
  return data?.features?.length ? data : null;
}

/** Altitude (IGN69) -> the terrain's own height: + RAF20 on the new terrain, unchanged on the classic one. */
export type ToTerrainHeight = (lon: number, lat: number, alt: number) => number;
const same: ToTerrainHeight = (_lon, _lat, alt) => alt;

const has3d = (coords: number[][]) => coords.length > 1 && coords.every((c) => c.length > 2 && Number.isFinite(c[2]));

/** A line in 3D at its altitudes (+ `lift` metres), or fitted onto the terrain when it has no altitudes. */
function line(coords: number[][], toH: ToTerrainHeight, lift: number, width: number, material: Cesium.MaterialProperty | Cesium.Color, depthFail?: Cesium.Color) {
  if (!has3d(coords)) {
    return new Cesium.PolylineGraphics({
      positions: Cesium.Cartesian3.fromDegreesArray(coords.flatMap((c) => [c[0], c[1]])),
      width,
      material,
      clampToGround: true,
    });
  }
  return new Cesium.PolylineGraphics({
    positions: Cesium.Cartesian3.fromDegreesArrayHeights(coords.flatMap((c) => [c[0], c[1], toH(c[0], c[1], c[2]) + lift])),
    width,
    material,
    arcType: Cesium.ArcType.NONE,
    depthFailMaterial: depthFail ? new Cesium.ColorMaterialProperty(depthFail) : undefined,
  });
}

/** Dot colours: peaks are white rings, passes slate, huts brown, villages and lift stations light grey. */
const DOT_COLOUR: Record<Place["kind"], string> = { peak: "#ffffff", saddle: "#4f5a70", hut: "#7a4b2a", access: "#8d94a3" };

const placeKind = (p: Record<string, any>): Place["kind"] | null =>
  p.natural === "peak" ? "peak" : p.natural === "saddle" ? "saddle" : p.tourism === "alpine_hut" ? "hut"
    : p.aerialway === "station" || p.place === "village" || p.place === "hamlet" ? "access" : null;

export interface PlaceLayer {
  pistes: Cesium.CustomDataSource;
  summits: Cesium.CustomDataSource;
  places: Place[];
}

/** Builds the pistes/lifts and summits/huts/access-point data sources from OSM GeoJSON, and the list of places. */
export function buildOsmSources(fc: FeatureCollection, toH: ToTerrainHeight = same): PlaceLayer {
  const pistes = new Cesium.CustomDataSource("pistes");
  const summits = new Cesium.CustomDataSource("summits");
  const places: Place[] = [];
  const seen = new Set<string>();
  for (const f of fc.features) {
    const p = f.properties;
    const g = f.geometry;
    if (g.type === "LineString" && p["piste:type"] === "downhill") {
      const colour = Cesium.Color.fromCssColorString(PISTE_COLOURS[p["piste:difficulty"]] ?? "#7a8091");
      const offPiste = p["piste:difficulty"] === "freeride" || p["piste:difficulty"] === "extreme";
      const material = offPiste ? new Cesium.PolylineDashMaterialProperty({ color: colour.withAlpha(0.7), dashLength: 10 }) : colour.withAlpha(0.6);
      pistes.entities.add({ name: p.name ?? "", polyline: line(g.coordinates, toH, LIFT.piste, WIDTH.piste, material), properties: { kind: "piste", ...p } });
    } else if (g.type === "Polygon" && p["piste:type"] === "snow_park") {
      pistes.entities.add({
        name: p.name ?? "Snowpark",
        polygon: new Cesium.PolygonGraphics({
          hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(g.coordinates[0].flatMap((c: number[]) => [c[0], c[1]]))),
          material: Cesium.Color.fromCssColorString("#2b9fd9").withAlpha(0.22),
          classificationType: Cesium.ClassificationType.TERRAIN,
        }),
        properties: { kind: "snowpark", ...p },
      });
    } else if (g.type === "LineString" && LIFT_TYPES.has(p.aerialway)) {
      pistes.entities.add({ name: p.name ?? "", polyline: line(g.coordinates, toH, LIFT.lift, WIDTH.lift, INK.withAlpha(0.85)), properties: { kind: "lift", ...p } });
    } else if (g.type === "Point" && p.name && placeKind(p)) {
      let slug = slugify(p.name);
      while (seen.has(slug)) slug += "-2";
      seen.add(slug);
      const ele = Number(String(p.ele ?? "").replace(",", ".")) || null;
      const c = g.coordinates;
      places.push({ slug, name: p.name, kind: placeKind(p)!, ele, lon: c[0], lat: c[1], h: c.length > 2 && Number.isFinite(c[2]) ? c[2] : null });
    }
  }

  // Every place is a small dot you can hover or click; names are drawn by src/labels.ts.
  for (const place of places) {
    const absolute = place.h !== null && place.h !== undefined;
    summits.entities.add({
      name: place.name,
      position: Cesium.Cartesian3.fromDegrees(place.lon, place.lat, absolute ? toH(place.lon, place.lat, place.h!) + LIFT.dot : 0),
      point: new Cesium.PointGraphics({
        pixelSize: place.kind === "peak" ? 7 : place.kind === "access" ? 5 : 6,
        color: Cesium.Color.fromCssColorString(DOT_COLOUR[place.kind]),
        outlineColor: place.kind === "peak" ? INK : Cesium.Color.WHITE,
        outlineWidth: place.kind === "peak" ? 2 : 1.5,
        heightReference: absolute ? Cesium.HeightReference.NONE : Cesium.HeightReference.CLAMP_TO_GROUND,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, DOT_RANGE[place.kind]),
      }),
      properties: { kind: place.kind, slug: place.slug },
    });
  }
  return { pistes, summits, places };
}

export interface RouteAnchor {
  id: string;
  lon: number;
  lat: number;
  h: number; // terrain height at the top of the route (what Cesium positions use)
  colour: string;
}

export interface RouteLayer {
  routes: Cesium.CustomDataSource;
  byId: Map<string, Feature[]>; // a route can have several line parts
  /** Where each route's label hangs: its highest point. */
  anchors: Map<string, RouteAnchor>;
  select(id: string | null): void;
  filter(visible: Set<string> | null): void; // null = show all
  setColourMode(mode: ColourMode): void;
  visible(id: string): boolean;
}

/** Ski routes: solid where the line comes from a published track, dashed where it is approximate,
 *  with a white edge; faint where the terrain hides them; a dot at the start and a ring at the top. */
export function buildRouteSource(fc: FeatureCollection, toH: ToTerrainHeight = same, mode0: ColourMode = "activity"): RouteLayer {
  const routes = new Cesium.CustomDataSource("routes");
  const byId = new Map<string, Feature[]>();
  const lines = new Map<string, Cesium.Entity[]>();
  const marks = new Map<string, Cesium.Entity[]>();
  const anchors = new Map<string, RouteAnchor>();
  let mode = mode0;
  let selected: string | null = null;
  let shown: Set<string> | null = null;

  const material = (p: Record<string, any>, on: boolean) => {
    const colour = Cesium.Color.fromCssColorString(routeColourCss(p, mode));
    if (p.line_type === "approximate") {
      const alpha = ({ high: 1, medium: 0.9, low: 0.75 } as Record<string, number>)[p.confidence] ?? 0.85;
      return new Cesium.PolylineDashMaterialProperty({ color: colour.withAlpha(alpha), gapColor: Cesium.Color.WHITE.withAlpha(0.95), dashLength: on ? 18 : 14 });
    }
    return new Cesium.PolylineOutlineMaterialProperty({ color: colour, outlineColor: Cesium.Color.WHITE, outlineWidth: on ? 2 : 1.25 });
  };
  const faint = (p: Record<string, any>) => Cesium.Color.fromCssColorString(routeColourCss(p, mode)).withAlpha(0.32);

  for (const f of fc.features) {
    if (f.geometry.type !== "LineString") continue;
    const p = f.properties;
    const coords: number[][] = f.geometry.coordinates;
    const id = String(p.id);
    byId.set(id, [...(byId.get(id) ?? []), f]);
    const entity = routes.entities.add({
      name: p.title,
      polyline: line(coords, toH, LIFT.route, WIDTH.route, material(p, false), faint(p)),
      properties: { kind: "route", id },
    });
    lines.set(id, [...(lines.get(id) ?? []), entity]);
  }
  // Start and top of each route, and the anchor of its label
  for (const [id, parts] of byId) {
    const all = parts.flatMap((f) => f.geometry.coordinates as number[][]);
    const p = parts[0].properties;
    const start = parts[0].geometry.coordinates[0] as number[];
    const top = has3d(all) ? all.reduce((a, b) => (b[2] > a[2] ? b : a)) : all[all.length - 1];
    const h = (c: number[]) => (c.length > 2 ? toH(c[0], c[1], c[2]) : toH(c[0], c[1], p.elevation_max ?? 2000));
    anchors.set(id, { id, lon: top[0], lat: top[1], h: h(top), colour: routeColourCss(p, mode) });
    if (!has3d(all)) continue;
    const dot = (c: number[], ring: boolean) =>
      routes.entities.add({
        position: Cesium.Cartesian3.fromDegrees(c[0], c[1], h(c) + LIFT.route + 1),
        point: new Cesium.PointGraphics({
          pixelSize: ring ? 8 : 7,
          color: ring ? Cesium.Color.WHITE : INK,
          outlineColor: ring ? INK : Cesium.Color.WHITE,
          outlineWidth: 2,
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 14000),
        }),
        properties: { kind: "route", id },
      });
    marks.set(id, [dot(start, false), dot(top, true)]);
  }

  const style = (id: string) => {
    const on = id === selected;
    for (const e of lines.get(id) ?? []) {
      const p = byId.get(id)![0].properties;
      e.polyline!.material = material(p, on);
      e.polyline!.depthFailMaterial = new Cesium.ColorMaterialProperty(on ? faint(p).withAlpha(0.6) : faint(p));
      e.polyline!.width = new Cesium.ConstantProperty(on ? WIDTH.selected : WIDTH.route);
    }
  };
  const isVisible = (id: string) => !shown || shown.has(id) || id === selected;
  return {
    routes,
    byId,
    anchors,
    select(id) {
      const old = selected;
      selected = id;
      if (old) style(old);
      if (id) style(id);
      if (old && !isVisible(old)) for (const e of [...(lines.get(old) ?? []), ...(marks.get(old) ?? [])]) e.show = false;
    },
    filter(visible) {
      shown = visible;
      for (const id of byId.keys()) {
        const show = isVisible(id);
        for (const e of [...(lines.get(id) ?? []), ...(marks.get(id) ?? [])]) e.show = show;
      }
    },
    setColourMode(m) {
      mode = m;
      for (const id of byId.keys()) {
        style(id);
        const a = anchors.get(id)!;
        a.colour = routeColourCss(byId.get(id)![0].properties, mode);
      }
    },
    visible: isVisible,
  };
}
