// Small, testable helpers: OpenStreetMap (Overpass) to GeoJSON, GPX export, Paris time.

export interface Feature {
  type: "Feature";
  geometry: { type: "Point" | "LineString" | "Polygon"; coordinates: any };
  properties: Record<string, any>;
}
export interface FeatureCollection {
  type: "FeatureCollection";
  features: Feature[];
}

/** Overpass query for everything the map shows from OpenStreetMap. Keep in sync with pipeline/aravis/osm.py. */
export function overpassQuery(b: { south: number; west: number; north: number; east: number }): string {
  const bb = `${b.south},${b.west},${b.north},${b.east}`;
  return `[out:json][timeout:90];
(
  way["piste:type"](${bb});
  way["aerialway"](${bb});
  node["natural"~"^(peak|saddle)$"](${bb});
  node["tourism"="alpine_hut"](${bb});
  way["natural"="cliff"](${bb});
  node["aerialway"="station"](${bb});
  node["place"~"^(village|hamlet)$"](${bb});
);
out geom;`;
}

const AREA_TAGS = (t: Record<string, string>) =>
  t.area === "yes" || t["piste:type"] === "snow_park" || "landuse" in t;

/** Converts an Overpass JSON answer (with `out geom`) to GeoJSON. */
export function overpassToGeoJSON(json: { elements: any[] }): FeatureCollection {
  const features: Feature[] = [];
  for (const el of json.elements ?? []) {
    const tags: Record<string, string> = el.tags ?? {};
    const properties = { osm_id: `${el.type}/${el.id}`, ...tags };
    if (el.type === "node" && typeof el.lon === "number") {
      features.push({ type: "Feature", geometry: { type: "Point", coordinates: [el.lon, el.lat] }, properties });
    } else if (el.type === "way" && Array.isArray(el.geometry) && el.geometry.length >= 2) {
      const coords = el.geometry.map((p: { lon: number; lat: number }) => [p.lon, p.lat]);
      const first = coords[0], last = coords[coords.length - 1];
      const closed = coords.length >= 4 && first[0] === last[0] && first[1] === last[1];
      features.push({
        type: "Feature",
        geometry: closed && AREA_TAGS(tags) ? { type: "Polygon", coordinates: [coords] } : { type: "LineString", coordinates: coords },
        properties,
      });
    }
  }
  return { type: "FeatureCollection", features };
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface GpxTrack {
  name: string;
  parts: number[][][]; // one segment per line part; [lon, lat] or [lon, lat, ele]
  link?: string;
}

/** GPX 1.1 with one track per route (several for "Download all"). */
export function toGpxTracks(name: string, tracks: GpxTrack[], meta: { licence?: string } = {}): string {
  const trk = tracks
    .map((t) => {
      const segs = t.parts
        .map((coords) => {
          const pts = coords
            .map((c) => `      <trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${c.length > 2 ? `<ele>${c[2].toFixed(1)}</ele>` : ""}</trkpt>`)
            .join("\n");
          return `    <trkseg>\n${pts}\n    </trkseg>`;
        })
        .join("\n");
      return `  <trk>\n    <name>${esc(t.name)}</name>${t.link ? `\n    <link href="${esc(t.link)}"><text>Source</text></link>` : ""}\n${segs}\n  </trk>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Aravis 3D" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${esc(name)}</name>${meta.licence ? `\n    <copyright author="${esc(meta.licence)}"/>` : ""}
  </metadata>
${trk}
</gpx>
`;
}

/** GPX for one route. */
export function toGpx(name: string, parts: number[][][], meta: { link?: string; licence?: string } = {}): string {
  return toGpxTracks(name, [{ name, parts, link: meta.link }], { licence: meta.licence });
}

/** Great-circle distance in metres between two [lon, lat] points. */
export function distanceM(a: number[], b: number[]): number {
  const r = Math.PI / 180;
  const dLat = (b[1] - a[1]) * r;
  const dLon = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

export function slugify(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Minutes east of UTC for a time zone at a given instant, e.g. +60 in Paris in winter. */
export function zoneOffsetMinutes(timeZone: string, utcMs: number): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((asUtc - Math.floor(utcMs / 60000) * 60000) / 60000);
}

/** A local date ("2027-02-14") and minutes after midnight in the Alps, as a UTC Date. */
export function alpsTimeToUtc(date: string, minutes: number): Date {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const offset = zoneOffsetMinutes("Europe/Paris", guess);
  return new Date(guess - offset * 60000);
}

/** Today's date in the Alps as YYYY-MM-DD (not toISOString, which is UTC). */
export function todayInAlps(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(now);
}
