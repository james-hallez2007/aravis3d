// Vector overlays: pistes, lifts, summits and huts from OpenStreetMap, and ski routes from the pipeline.
import * as Cesium from "cesium";
import { AREA, DATA_URLS, OVERPASS_URLS } from "./config.ts";
import { overpassQuery, overpassToGeoJSON, type Feature, type FeatureCollection } from "./geo.ts";

const PISTE_COLOURS: Record<string, string> = {
  novice: "#2e9e44",
  easy: "#1f63d6",
  intermediate: "#d62424",
  advanced: "#111111",
  expert: "#111111",
  freeride: "#ef7d00",
  extreme: "#ef7d00",
};
const LIFT_TYPES = new Set([
  "cable_car", "gondola", "mixed_lift", "chair_lift", "drag_lift", "t-bar", "j-bar", "platter", "rope_tow", "magic_carpet",
]);
// Routes are magenta with a white edge: distinct from blue pistes and from the slope colours.
export const ROUTE_COLOUR = Cesium.Color.fromCssColorString("#e4007c");
const ROUTE_CASING = Cesium.Color.WHITE.withAlpha(0.95);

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

// zIndex orders lines draped on the ground: pistes 0, route casing 1, routes 2.
const groundLine = (coords: number[][], width: number, material: Cesium.MaterialProperty | Cesium.Color, zIndex = 0) =>
  new Cesium.PolylineGraphics({
    positions: Cesium.Cartesian3.fromDegreesArray(coords.flatMap((c) => [c[0], c[1]])),
    width,
    material,
    clampToGround: true,
    zIndex,
  });

function label(text: string, size: number, maxDistance: number) {
  return new Cesium.LabelGraphics({
    text,
    font: `650 ${size}px system-ui, sans-serif`,
    fillColor: Cesium.Color.fromCssColorString("#16181d"),
    outlineColor: Cesium.Color.WHITE,
    outlineWidth: 4,
    // Full size close up, a little smaller and fainter far away, so distant names do not crowd the view.
    scaleByDistance: new Cesium.NearFarScalar(3000, 1.0, maxDistance, 0.75),
    translucencyByDistance: new Cesium.NearFarScalar(maxDistance * 0.6, 1.0, maxDistance, 0.4),
    style: Cesium.LabelStyle.FILL_AND_OUTLINE,
    verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
    pixelOffset: new Cesium.Cartesian2(0, -8),
    heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
    distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, maxDistance),
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  });
}

/** Builds the pistes/lifts and summits/huts data sources from OSM GeoJSON. */
export function buildOsmSources(fc: FeatureCollection) {
  const pistes = new Cesium.CustomDataSource("pistes");
  const summits = new Cesium.CustomDataSource("summits");
  for (const f of fc.features) {
    const p = f.properties;
    const g = f.geometry;
    if (g.type === "LineString" && p["piste:type"] === "downhill") {
      const colour = PISTE_COLOURS[p["piste:difficulty"]] ?? "#666666";
      const offPiste = p["piste:difficulty"] === "freeride" || p["piste:difficulty"] === "extreme";
      const material = offPiste
        ? new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString(colour), dashLength: 12 })
        : Cesium.Color.fromCssColorString(colour).withAlpha(0.9);
      pistes.entities.add({ name: p.name ?? "", polyline: groundLine(g.coordinates, offPiste ? 3 : 2.5, material), properties: { kind: "piste", ...p } });
    } else if (g.type === "Polygon" && p["piste:type"] === "snow_park") {
      pistes.entities.add({
        name: p.name ?? "Snowpark",
        polygon: new Cesium.PolygonGraphics({
          hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(g.coordinates[0].flatMap((c: number[]) => [c[0], c[1]]))),
          material: Cesium.Color.fromCssColorString("#e0218a").withAlpha(0.25),
          classificationType: Cesium.ClassificationType.TERRAIN,
        }),
        properties: { kind: "snowpark", ...p },
      });
    } else if (g.type === "LineString" && LIFT_TYPES.has(p.aerialway)) {
      pistes.entities.add({ name: p.name ?? "", polyline: groundLine(g.coordinates, 2, Cesium.Color.fromCssColorString("#2b2b2b")), properties: { kind: "lift", ...p } });
    } else if (g.type === "LineString" && p.natural === "cliff") {
      pistes.entities.add({ polyline: groundLine(g.coordinates, 1.5, Cesium.Color.fromCssColorString("#5a4636").withAlpha(0.8)), properties: { kind: "cliff", ...p } });
    } else if (g.type === "Point" && p.name && (p.natural === "peak" || p.natural === "saddle" || p.tourism === "alpine_hut")) {
      const ele = p.ele ? ` ${Math.round(Number(p.ele)).toLocaleString("en-GB")} m` : "";
      const isPeak = p.natural === "peak";
      summits.entities.add({
        name: p.name,
        position: Cesium.Cartesian3.fromDegrees(g.coordinates[0], g.coordinates[1]),
        point: new Cesium.PointGraphics({
          pixelSize: isPeak ? 6 : 5,
          color: isPeak ? Cesium.Color.fromCssColorString("#16181d") : Cesium.Color.fromCssColorString("#6b6f78"),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1.5,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        }),
        label: label(`${p.name}${ele}`, isPeak ? 15 : 12, isPeak ? 28000 : 9000),
        properties: { kind: p.natural ?? "hut", ...p },
      });
    }
  }
  return { pistes, summits };
}

/** Ski routes: solid where the line comes from a published track, dashed where it is approximate. */
export function buildRouteSource(fc: FeatureCollection) {
  const routes = new Cesium.CustomDataSource("routes");
  const byId = new Map<string, Feature[]>(); // a route can have several line parts
  for (const f of fc.features) {
    if (f.geometry.type !== "LineString") continue;
    const p = f.properties;
    const approximate = p.line_type === "approximate";
    const alpha = approximate ? ({ high: 0.95, medium: 0.8, low: 0.6 } as Record<string, number>)[p.confidence] ?? 0.75 : 1;
    const colour = ROUTE_COLOUR.withAlpha(alpha);
    const material = approximate ? new Cesium.PolylineDashMaterialProperty({ color: colour, dashLength: 16 }) : colour;
    const id = String(p.id);
    byId.set(id, [...(byId.get(id) ?? []), f]);
    const properties = { kind: "route", ...p };
    // White casing underneath, then the coloured line: both clickable.
    routes.entities.add({ name: p.title, polyline: groundLine(f.geometry.coordinates, 7, ROUTE_CASING, 1), properties });
    routes.entities.add({ name: p.title, polyline: groundLine(f.geometry.coordinates, 4, material, 2), properties });
  }
  return { routes, byId };
}
