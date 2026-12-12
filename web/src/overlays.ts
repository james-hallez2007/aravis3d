// Vector overlays: pistes, lifts, summits and huts from OpenStreetMap, and ski routes from the pipeline.
import * as Cesium from "cesium";
import { AREA, DATA_URLS, OVERPASS_URLS } from "./config.ts";
import { overpassQuery, overpassToGeoJSON, slugify, type Feature, type FeatureCollection } from "./geo.ts";
import { mainSummits, type Place } from "./finder.ts";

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
// Routes have a thin white edge and a colour per activity: magenta for ski touring stands apart
// from blue pistes and from the slope colours.
export const ACTIVITY_COLOURS: Record<string, string> = {
  skitouring: "#d4127a",
  snow_ice_mixed: "#0b8f8a",
  ice_climbing: "#0b8f8a",
  mountain_climbing: "#8a5a2b",
  rock_climbing: "#8a5a2b",
  hiking: "#5b6b2f",
};
const routeColour = (p: Record<string, any>) => Cesium.Color.fromCssColorString(ACTIVITY_COLOURS[p.activity] ?? ACTIVITY_COLOURS.skitouring);
const ROUTE_CASING = Cesium.Color.WHITE.withAlpha(0.9);
const WIDTH = { piste: 1.6, freeride: 1.6, lift: 1.2, cliff: 1, route: 2.4, routeCasing: 4.4, selected: 4, selectedCasing: 7 };
// How far away (metres) each kind of dot stays visible; main summits and their names stay longer.
const DOT_RANGE: Record<Place["kind"], number> = { peak: 26000, saddle: 12000, hut: 12000, access: 9000 };
const NAME_RANGE = 45000;
export const LABEL_FONT = '"Barlow Semi Condensed"';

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

/** Small white tag with the name: crisp at any size, unlike outlined canvas text. */
function label(text: string, show: boolean) {
  return new Cesium.LabelGraphics({
    text,
    show,
    font: `600 13.5px ${LABEL_FONT}, "Arial Narrow", sans-serif`,
    fillColor: INK,
    style: Cesium.LabelStyle.FILL,
    showBackground: true,
    backgroundColor: Cesium.Color.WHITE.withAlpha(0.88),
    backgroundPadding: new Cesium.Cartesian2(5, 2),
    verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
    pixelOffset: new Cesium.Cartesian2(0, -8),
    heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
    distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, NAME_RANGE),
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
  });
}

/** Dot colours: peaks in ink, passes in slate, huts in brown, villages and lift stations in light grey. */
const DOT_COLOUR: Record<Place["kind"], string> = { peak: "#1e2430", saddle: "#4f5a70", hut: "#7a4b2a", access: "#8d94a3" };

const placeKind = (p: Record<string, any>): Place["kind"] | null =>
  p.natural === "peak" ? "peak" : p.natural === "saddle" ? "saddle" : p.tourism === "alpine_hut" ? "hut"
    : p.aerialway === "station" || p.place === "village" || p.place === "hamlet" ? "access" : null;

export interface PlaceLayer {
  pistes: Cesium.CustomDataSource;
  summits: Cesium.CustomDataSource;
  places: Place[];
  /** Shows the name of one place (the one whose card is open) even when it is not a main summit. */
  highlight(slug: string | null): void;
}

/** Builds the pistes/lifts and summits/huts/access-point data sources from OSM GeoJSON, and the list of places. */
export function buildOsmSources(fc: FeatureCollection): PlaceLayer {
  const pistes = new Cesium.CustomDataSource("pistes");
  const summits = new Cesium.CustomDataSource("summits");
  const places: Place[] = [];
  const tags = new Map<string, Record<string, any>>();
  const seen = new Set<string>();
  for (const f of fc.features) {
    const p = f.properties;
    const g = f.geometry;
    if (g.type === "LineString" && p["piste:type"] === "downhill") {
      const colour = Cesium.Color.fromCssColorString(PISTE_COLOURS[p["piste:difficulty"]] ?? "#7a8091");
      const offPiste = p["piste:difficulty"] === "freeride" || p["piste:difficulty"] === "extreme";
      const material = offPiste ? new Cesium.PolylineDashMaterialProperty({ color: colour, dashLength: 10 }) : colour.withAlpha(0.85);
      pistes.entities.add({ name: p.name ?? "", polyline: groundLine(g.coordinates, offPiste ? WIDTH.freeride : WIDTH.piste, material), properties: { kind: "piste", ...p } });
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
      pistes.entities.add({ name: p.name ?? "", polyline: groundLine(g.coordinates, WIDTH.lift, INK.withAlpha(0.85)), properties: { kind: "lift", ...p } });
    } else if (g.type === "LineString" && p.natural === "cliff") {
      pistes.entities.add({ polyline: groundLine(g.coordinates, WIDTH.cliff, Cesium.Color.fromCssColorString("#5a4636").withAlpha(0.7)), properties: { kind: "cliff", ...p } });
    } else if (g.type === "Point" && p.name && placeKind(p)) {
      let slug = slugify(p.name);
      while (seen.has(slug)) slug += "-2";
      seen.add(slug);
      const ele = Number(String(p.ele ?? "").replace(",", ".")) || null;
      places.push({ slug, name: p.name, kind: placeKind(p)!, ele, lon: g.coordinates[0], lat: g.coordinates[1] });
      tags.set(slug, p);
    }
  }

  // Every place is a small dot you can hover or click; only the main summits carry a name.
  const main = mainSummits(places);
  const bySlug = new Map<string, { entity: Cesium.Entity; place: Place }>();
  const dotRange = (place: Place, named: boolean) => new Cesium.DistanceDisplayCondition(0, named ? NAME_RANGE : DOT_RANGE[place.kind]);
  for (const place of places) {
    const named = main.has(place.slug);
    const entity = summits.entities.add({
      name: place.name,
      position: Cesium.Cartesian3.fromDegrees(place.lon, place.lat),
      point: new Cesium.PointGraphics({
        pixelSize: place.kind === "peak" ? 7 : place.kind === "access" ? 5 : 6,
        color: Cesium.Color.fromCssColorString(DOT_COLOUR[place.kind]),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 1.5,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        distanceDisplayCondition: dotRange(place, named),
      }),
      label: label(place.name, named),
      properties: { ...tags.get(place.slug), kind: place.kind, slug: place.slug },
    });
    bySlug.set(place.slug, { entity, place });
  }

  let shown: string | null = null;
  const setNamed = (slug: string, on: boolean) => {
    const hit = bySlug.get(slug);
    if (!hit) return;
    const named = on || main.has(slug);
    hit.entity.label!.show = new Cesium.ConstantProperty(named);
    hit.entity.point!.distanceDisplayCondition = new Cesium.ConstantProperty(dotRange(hit.place, named));
  };
  return {
    pistes,
    summits,
    places,
    highlight(slug) {
      if (shown) setNamed(shown, false);
      shown = slug;
      if (slug) setNamed(slug, true);
    },
  };
}

export interface RouteLayer {
  routes: Cesium.CustomDataSource;
  byId: Map<string, Feature[]>; // a route can have several line parts
  select(id: string | null): void;
  filter(visible: Set<string> | null): void; // null = show all
}

/** Ski routes: solid where the line comes from a published track, dashed where it is approximate.
 *  The selected route also gets a faint copy where the terrain hides it (needs heights: python -m aravis metrics). */
export function buildRouteSource(fc: FeatureCollection): RouteLayer {
  const routes = new Cesium.CustomDataSource("routes");
  const byId = new Map<string, Feature[]>();
  const lines = new Map<string, { casing: Cesium.Entity; line: Cesium.Entity }[]>();
  for (const f of fc.features) {
    if (f.geometry.type !== "LineString") continue;
    const p = f.properties;
    const coords: number[][] = f.geometry.coordinates;
    const approximate = p.line_type === "approximate";
    const alpha = approximate ? ({ high: 0.95, medium: 0.8, low: 0.6 } as Record<string, number>)[p.confidence] ?? 0.75 : 1;
    const colour = routeColour(p).withAlpha(alpha);
    const material = approximate ? new Cesium.PolylineDashMaterialProperty({ color: colour, dashLength: 14 }) : colour;
    const id = String(p.id);
    byId.set(id, [...(byId.get(id) ?? []), f]);
    const properties = { kind: "route", ...p };
    // White edge underneath, then the coloured line: both clickable.
    const casing = routes.entities.add({ name: p.title, polyline: groundLine(coords, WIDTH.routeCasing, ROUTE_CASING, 1), properties });
    const line = routes.entities.add({ name: p.title, polyline: groundLine(coords, WIDTH.route, material, 2), properties });
    lines.set(id, [...(lines.get(id) ?? []), { casing, line }]);
  }

  let selected: string | null = null;
  let ghosts: Cesium.Entity[] = [];
  const setWidth = (id: string, on: boolean) => {
    for (const { casing, line } of lines.get(id) ?? []) {
      casing.polyline!.width = new Cesium.ConstantProperty(on ? WIDTH.selectedCasing : WIDTH.routeCasing);
      line.polyline!.width = new Cesium.ConstantProperty(on ? WIDTH.selected : WIDTH.route);
      casing.polyline!.zIndex = new Cesium.ConstantProperty(on ? 3 : 1);
      line.polyline!.zIndex = new Cesium.ConstantProperty(on ? 4 : 2);
    }
  };
  // Invisible where seen, faint where the terrain is in front of it: you can follow the line behind a ridge.
  // Only the selected route gets one, which keeps the map light.
  const addGhosts = (id: string) => {
    for (const f of byId.get(id) ?? []) {
      const coords: number[][] = f.geometry.coordinates;
      if (coords.length < 2 || !coords.every((c) => c.length > 2)) continue;
      ghosts.push(
        routes.entities.add({
          polyline: new Cesium.PolylineGraphics({
            positions: Cesium.Cartesian3.fromDegreesArrayHeights(coords.flatMap((c) => [c[0], c[1], c[2] + 4])),
            width: WIDTH.selected,
            arcType: Cesium.ArcType.NONE,
            material: new Cesium.ColorMaterialProperty(Cesium.Color.TRANSPARENT),
            depthFailMaterial: new Cesium.ColorMaterialProperty(routeColour(f.properties).withAlpha(0.35)),
          }),
          properties: { kind: "route-ghost", id: f.properties.id },
        }),
      );
    }
  };
  return {
    routes,
    byId,
    select(id) {
      if (selected) setWidth(selected, false);
      for (const g of ghosts) routes.entities.remove(g);
      ghosts = [];
      selected = id;
      if (id) {
        setWidth(id, true);
        addGhosts(id);
      }
    },
    filter(visible) {
      for (const [id, parts] of lines) {
        const show = !visible || visible.has(id) || id === selected;
        for (const { casing, line } of parts) casing.show = line.show = show;
      }
    },
  };
}
