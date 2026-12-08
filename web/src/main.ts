// Aravis 3D viewer: wires the globe, the layers and the controls together.
import "./cesium-base.ts"; // must come before "cesium"
import * as Cesium from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import { AREA } from "./config.ts";
import { SLOPE_BANDS } from "./analysis.ts";
import { alpsTimeToUtc, todayInAlps, toGpx, type Feature } from "./geo.ts";
import { applyStrings, initLang, setLang, t, type Lang, getLang } from "./i18n.ts";
import {
  createAspectLayer, createHillshadeLayer, createOrthoLayer, createPlanIgnLayer, createSlopeLayer, createTerrainProvider,
} from "./layers.ts";
import { buildOsmSources, buildRouteSource, loadOsm, loadRoutes } from "./overlays.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

initLang();
applyStrings();

// ---------- Globe ----------
const hillshade = createHillshadeLayer();
const viewer = new Cesium.Viewer("globe", {
  terrainProvider: createTerrainProvider(),
  baseLayer: hillshade,
  baseLayerPicker: false,
  geocoder: false,
  homeButton: false,
  sceneModePicker: false,
  navigationHelpButton: false,
  animation: false,
  timeline: false,
  fullscreenButton: false,
  infoBox: false,
  selectionIndicator: false,
  shadows: true,
  terrainShadows: Cesium.ShadowMode.ENABLED,
});
const scene = viewer.scene;
scene.globe.enableLighting = true;
scene.globe.depthTestAgainstTerrain = true;
scene.globe.maximumScreenSpaceError = 1.5; // sharper relief, a little more data
scene.globe.showGroundAtmosphere = false;
viewer.shadowMap.maximumDistance = 20000;
viewer.shadowMap.softShadows = true;
viewer.shadowMap.darkness = 0.45;
viewer.clock.shouldAnimate = false;

const v = AREA.start_view;
viewer.camera.setView({
  destination: Cesium.Cartesian3.fromDegrees(v.lon, v.lat, v.height_m),
  orientation: { heading: Cesium.Math.toRadians(v.heading_deg), pitch: Cesium.Math.toRadians(v.pitch_deg), roll: 0 },
});

// Hide the "loading" toast once the first tiles are in.
const loading = $("loading");
const stopLoadingWatch = scene.globe.tileLoadProgressEvent.addEventListener((queued: number) => {
  if (queued === 0) {
    loading.classList.add("done");
    stopLoadingWatch();
  }
});

// ---------- Base maps and computed layers ----------
const ortho = createOrthoLayer();
const plan = createPlanIgnLayer();
const aspect = createAspectLayer();
const slope = createSlopeLayer();
for (const l of [ortho, plan, aspect, slope]) viewer.imageryLayers.add(l);
ortho.show = plan.show = false;
aspect.show = false;

document.querySelectorAll<HTMLInputElement>('input[name="base"]').forEach((r) =>
  r.addEventListener("change", () => {
    ortho.show = r.value === "ortho" && r.checked;
    plan.show = r.value === "plan" && r.checked;
  }),
);
$<HTMLInputElement>("lyr-slope").addEventListener("change", (e) => (slope.show = (e.target as HTMLInputElement).checked));
$<HTMLInputElement>("lyr-aspect").addEventListener("change", (e) => (aspect.show = (e.target as HTMLInputElement).checked));

$("slope-legend").innerHTML = SLOPE_BANDS.map(
  (b) => `<li><i style="background:rgba(${b.rgba.slice(0, 3).join(",")},${(b.rgba[3] / 255).toFixed(2)})"></i>${b.label}</li>`,
).join("");

// ---------- Sun and shadows ----------
const dateInput = $<HTMLInputElement>("sun-date");
const timeInput = $<HTMLInputElement>("sun-time");
const timeOut = $<HTMLOutputElement>("sun-time-out");
dateInput.value = todayInAlps();

function updateSun() {
  const minutes = Number(timeInput.value);
  timeOut.value = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const when = alpsTimeToUtc(dateInput.value || todayInAlps(), minutes);
  viewer.clock.currentTime = Cesium.JulianDate.fromDate(when);
  scene.requestRender();
}
dateInput.addEventListener("input", updateSun);
timeInput.addEventListener("input", updateSun);
$<HTMLInputElement>("shadows").addEventListener("change", (e) => {
  viewer.shadows = (e.target as HTMLInputElement).checked;
});
updateSun();

// ---------- Overlays ----------
const note = $("data-note");
function showNote(text: string) {
  note.textContent = text;
  note.hidden = false;
}

let routeFeatures = new Map<string, Feature[]>();

loadOsm().then(({ data, live }) => {
  if (!data) return showNote(t("osmFailed"));
  if (live) showNote(t("osmLive"));
  const { pistes, summits } = buildOsmSources(data);
  viewer.dataSources.add(pistes);
  viewer.dataSources.add(summits);
  $<HTMLInputElement>("lyr-pistes").addEventListener("change", (e) => (pistes.show = (e.target as HTMLInputElement).checked));
  $<HTMLInputElement>("lyr-summits").addEventListener("change", (e) => (summits.show = (e.target as HTMLInputElement).checked));
});

loadRoutes().then((data) => {
  if (!data) {
    if (note.hidden) showNote(t("noRoutes"));
    return;
  }
  const { routes, byId } = buildRouteSource(data);
  routeFeatures = byId;
  viewer.dataSources.add(routes);
  $<HTMLInputElement>("lyr-routes").addEventListener("change", (e) => (routes.show = (e.target as HTMLInputElement).checked));
});

// ---------- Route card ----------
const card = $("route-card");
let currentRoute: Feature[] | null = null; // all line parts of the selected route

function fact(label: string, value: unknown) {
  if (value === undefined || value === null || value === "") return "";
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = String(value);
  return dt.outerHTML + dd.outerHTML;
}

/** Terrain numbers from `python -m aravis metrics`, combined over the route's parts. */
function terrainFacts(parts: Feature[]): string {
  const ms = parts.map((f) => f.properties.metrics).filter(Boolean);
  if (!ms.length) return "";
  const sum = (k: string) => ms.reduce((a, m) => a + (m[k] ?? 0), 0);
  const max = (k: string) => Math.max(...ms.map((m) => m[k] ?? -Infinity));
  const lengths = ms.map((m) => m.length_m ?? 0);
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  const share = (k: string) => ms.reduce((a, m, i) => a + (m[k] ?? 0) * lengths[i], 0) / total;
  const pct = (v: number) => `${Math.round(v * 100)} %`;
  return [
    fact(t("length"), `${(sum("length_m") / 1000).toFixed(1)} km`),
    fact(t("steep30"), `${max("max_slope_30m_deg").toFixed(0)}°`),
    fact(t("steep100"), `${max("max_slope_100m_deg").toFixed(0)}°`),
    fact(t("over35"), pct(share("share_over_35_deg"))),
    fact(t("over40"), pct(share("share_over_40_deg"))),
  ].join("");
}

function showRoute(parts: Feature[]) {
  currentRoute = parts;
  const p = parts[0].properties;
  $("rc-summit").textContent = p.summit ?? "";
  $("rc-title").textContent = p.title ?? "";
  $("rc-facts").innerHTML = [
    fact(t("skiGrade"), p.ski_rating),
    fact(t("exposure"), p.ski_exposition),
    fact(t("labande"), [p.labande_global_rating, p.labande_ski_rating].filter(Boolean).join(" / ")),
    fact(t("heightGain"), p.height_diff_up ? `${p.height_diff_up} m` : ""),
    fact(t("topAltitude"), p.elevation_max ? `${p.elevation_max} m` : ""),
    fact(t("aspectLabel"), Array.isArray(p.orientations) ? p.orientations.join(", ") : p.orientations),
  ].join("");
  const terrain = terrainFacts(parts);
  $("rc-terrain").innerHTML = terrain;
  $("rc-terrain-head").hidden = !terrain;
  $("rc-approx").hidden = p.line_type !== "approximate";
  const src = $<HTMLAnchorElement>("rc-source");
  src.href = p.url ?? "#";
  src.hidden = !p.url;
  $("rc-licence").textContent = p.attribution ?? "";
  card.hidden = false;
}

$("route-close").addEventListener("click", () => (card.hidden = true));
$("rc-gpx").addEventListener("click", () => {
  if (!currentRoute) return;
  const p = currentRoute[0].properties;
  const gpx = toGpx(p.title ?? "route", currentRoute.map((f) => f.geometry.coordinates), { link: p.url, licence: p.attribution });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([gpx], { type: "application/gpx+xml" }));
  a.download = `${String(p.slug ?? p.id ?? "route")}.gpx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

new Cesium.ScreenSpaceEventHandler(scene.canvas).setInputAction((click: { position: Cesium.Cartesian2 }) => {
  const picked = scene.pick(click.position);
  const entity: Cesium.Entity | undefined = picked?.id instanceof Cesium.Entity ? picked.id : undefined;
  const kind = entity?.properties?.kind?.getValue(viewer.clock.currentTime);
  if (kind === "route") {
    const id = String(entity!.properties!.id.getValue(viewer.clock.currentTime));
    const parts = routeFeatures.get(id);
    if (parts) showRoute(parts);
  }
}, Cesium.ScreenSpaceEventType.LEFT_CLICK);

// ---------- Panel and language ----------
const panel = $("panel");
$("collapse").addEventListener("click", (e) => {
  const collapsed = panel.classList.toggle("collapsed");
  (e.currentTarget as HTMLElement).setAttribute("aria-expanded", String(!collapsed));
  (e.currentTarget as HTMLElement).textContent = collapsed ? "+" : "–";
});

function syncLangButtons() {
  document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === getLang())));
}
document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) =>
  b.addEventListener("click", () => {
    setLang(b.dataset.lang as Lang);
    applyStrings();
    syncLangButtons();
    if (currentRoute && !card.hidden) showRoute(currentRoute);
  }),
);
syncLangButtons();

// Handy in the browser console while developing: window.viewer
(window as unknown as { viewer: Cesium.Viewer }).viewer = viewer;
