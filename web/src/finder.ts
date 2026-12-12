// Route finder: one summary per route, and the filter test. Pure functions, unit-tested in tests/.
import { distanceM, type Feature } from "./geo.ts";

export const ASPECTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

export interface RouteSummary {
  id: string;
  title: string;
  summit: string;
  aspects: string[];
  grade: number | null; // Toponeige ski grade as a number, e.g. 3.1
  gradeText: string;
  steep100: number | null; // steepest 100 m from the terrain, degrees
  gain: number | null;
  search: string; // normalised title + summit for text search
}

export interface Filters {
  text: string;
  aspects: Set<string>;
  maxSteep: number | null; // null = any
  maxGrade: number | null; // null = any
}

export const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function summarise(byId: Map<string, Feature[]>): RouteSummary[] {
  const out: RouteSummary[] = [];
  for (const [id, parts] of byId) {
    const p = parts[0].properties;
    const metrics = parts.map((f) => f.properties.metrics).filter(Boolean);
    const steeps = metrics.map((m) => m.max_slope_100m_deg).filter((v: unknown) => typeof v === "number");
    let aspects: string[] = Array.isArray(p.orientations) ? p.orientations : p.orientations ? [p.orientations] : [];
    if (!aspects.length && metrics.length) {
      // no aspect from the source: use the terrain's aspect mix (sectors covering a quarter of the line or more)
      aspects = Object.entries(metrics[0].aspect_mix ?? {}).filter(([, v]) => (v as number) >= 0.25).map(([k]) => k);
    }
    const grade = parseFloat(String(p.ski_rating ?? ""));
    out.push({
      id,
      title: p.title ?? "",
      summit: p.summit ?? "",
      aspects,
      grade: Number.isFinite(grade) ? grade : null,
      gradeText: p.ski_rating ?? "",
      steep100: steeps.length ? Math.max(...steeps) : null,
      gain: typeof p.height_diff_up === "number" ? p.height_diff_up : null,
      search: fold(`${p.summit ?? ""} ${p.title ?? ""}`),
    });
  }
  return out.sort((a, b) => a.summit.localeCompare(b.summit, "fr") || a.title.localeCompare(b.title, "fr"));
}

/** A route with an unknown value passes a filter only while that filter is set to "any". */
export function matches(r: RouteSummary, f: Filters): boolean {
  if (f.text) {
    const words = fold(f.text).split(/\s+/).filter(Boolean);
    if (!words.every((w) => r.search.includes(w))) return false;
  }
  if (f.aspects.size && !r.aspects.some((a) => f.aspects.has(a))) return false;
  if (f.maxSteep !== null && (r.steep100 === null || r.steep100 > f.maxSteep)) return false;
  if (f.maxGrade !== null && (r.grade === null || Math.floor(r.grade) > f.maxGrade)) return false;
  return true;
}

export interface Place {
  slug: string;
  name: string;
  kind: "peak" | "saddle" | "hut" | "access";
  ele: number | null;
  lon: number;
  lat: number;
  /** Ground altitude from LiDAR HD (python -m aravis drape-osm), for drawing the marker in 3D. */
  h?: number | null;
}

/** Routes of a summit: same summit name, or a line passing within `radiusM` of it. */
export function routesOfSummit(place: Place, byId: Map<string, Feature[]>, radiusM = 600): string[] {
  const name = fold(place.name);
  const out: string[] = [];
  for (const [id, parts] of byId) {
    const sameName = fold(String(parts[0].properties.summit ?? "")) === name;
    const near = sameName || parts.some((f) => f.geometry.coordinates.some((c: number[]) => distanceM(c, [place.lon, place.lat]) <= radiusM));
    if (near) out.push(id);
  }
  return out;
}

/** Other places within `radiusM`, nearest first. */
export function nearbyPlaces(place: Place, places: Place[], radiusM = 3000): (Place & { distance: number })[] {
  return places
    .filter((p) => p.slug !== place.slug)
    .map((p) => ({ ...p, distance: distanceM([place.lon, place.lat], [p.lon, p.lat]) }))
    .filter((p) => p.distance <= radiusM)
    .sort((a, b) => a.distance - b.distance);
}

/**
 * The summits worth a name on the map: peaks of at least `minEle` metres that are the highest peak
 * within `radiusM`. Everything else stays a small dot with its name on hover, like a printed map
 * that names only the main tops.
 */
export function mainSummits(places: Place[], radiusM = 3000, minEle = 1800): Set<string> {
  const peaks = places.filter((p) => p.kind === "peak" && p.ele !== null && p.ele >= minEle);
  const out = new Set<string>();
  for (const p of peaks) {
    const beaten = peaks.some(
      (q) => q !== p && (q.ele! > p.ele! || (q.ele === p.ele && q.slug < p.slug)) && distanceM([p.lon, p.lat], [q.lon, q.lat]) <= radiusM,
    );
    if (!beaten) out.add(p.slug);
  }
  return out;
}
