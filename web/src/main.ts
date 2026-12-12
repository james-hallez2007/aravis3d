// Aravis 3D viewer: wires the globe, the layers, the route finder and the controls together.
import "./cesium-base.ts"; // must come before "cesium"
import * as Cesium from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
// Fonts are bundled with the site (no call to Google Fonts): Barlow Semi Condensed for names and figures, Barlow for text.
import "@fontsource/barlow-semi-condensed/latin-500.css";
import "@fontsource/barlow-semi-condensed/latin-600.css";
import "@fontsource/barlow-semi-condensed/latin-700.css";
import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import { AREA } from "./config.ts";
import { alpsTimeToUtc, todayInAlps, toGpx, toGpxTracks, type Feature } from "./geo.ts";
import { applyStrings, getLang, initLang, setLang, t, type Lang } from "./i18n.ts";
import {
  createAspectLayer, createHillshadeLayer, createOrthoLayer, createPlanIgnLayer, createSlopeLayer, createTerrainProvider,
} from "./layers.ts";
import { buildOsmSources, buildRouteSource, LABEL_FONT, loadOsm, loadRoutes, type PlaceLayer, type RouteLayer } from "./overlays.ts";
import { matches, nearbyPlaces, routesOfSummit, summarise, type Filters, type Place, type RouteSummary } from "./finder.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

initLang();
applyStrings();

// ---------- Globe ----------
const viewer = new Cesium.Viewer("globe", {
  terrainProvider: createTerrainProvider(),
  baseLayer: createHillshadeLayer(),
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
  shadows: false, // the Sun tab turns them on: they cost a lot of drawing
  terrainShadows: Cesium.ShadowMode.ENABLED,
  // Draw a new frame only when something changes (camera, tiles, a click), not 60 times a second.
  requestRenderMode: true,
  maximumRenderTimeChange: Number.POSITIVE_INFINITY,
  useBrowserRecommendedResolution: false,
});
// Sharp on Retina screens without drawing four times the pixels: at most 1.5 pixels per CSS pixel.
viewer.resolutionScale = Math.min(1, 1.5 / (window.devicePixelRatio || 1));
const scene = viewer.scene;
const redraw = () => scene.requestRender();
scene.globe.enableLighting = true;
scene.globe.depthTestAgainstTerrain = true;
scene.globe.maximumScreenSpaceError = 2;
scene.globe.tileCacheSize = 300; // keep more tiles when you look around, fewer downloads
scene.globe.showGroundAtmosphere = false;
scene.postProcessStages.fxaa.enabled = true; // smooth line edges
viewer.shadowMap.maximumDistance = 15000;
viewer.shadowMap.softShadows = false;
viewer.shadowMap.size = 2048;
viewer.shadowMap.darkness = 0.45;
viewer.clock.shouldAnimate = false;

const v = AREA.start_view;
viewer.camera.setView({
  destination: Cesium.Cartesian3.fromDegrees(v.lon, v.lat, v.height_m),
  orientation: { heading: Cesium.Math.toRadians(v.heading_deg), pitch: Cesium.Math.toRadians(v.pitch_deg), roll: 0 },
});

// ---------- Moving around ----------
// Mouse and trackpad: drag turns the view around the point under the pointer, Shift + drag or
// right-drag moves it, scroll or pinch zooms. Touch screens keep Cesium's gestures: one finger
// moves, two fingers zoom, turn and tilt.
const controls = scene.screenSpaceCameraController;
const finePointer = matchMedia("(pointer: fine)").matches;
const { CameraEventType: Ev, KeyboardEventModifier: Mod } = Cesium;
if (finePointer) {
  controls.tiltEventTypes = [Ev.LEFT_DRAG, Ev.MIDDLE_DRAG, Ev.PINCH, { eventType: Ev.LEFT_DRAG, modifier: Mod.CTRL }];
  controls.rotateEventTypes = [Ev.RIGHT_DRAG, { eventType: Ev.LEFT_DRAG, modifier: Mod.SHIFT }];
  controls.lookEventTypes = [{ eventType: Ev.LEFT_DRAG, modifier: Mod.ALT }];
}
// A Mac trackpad pinch arrives as a scroll with Ctrl held: zoom with it too.
controls.zoomEventTypes = [Ev.WHEEL, Ev.PINCH, { eventType: Ev.WHEEL, modifier: Mod.CTRL }];
controls.minimumZoomDistance = 120;
controls.maximumZoomDistance = 70000;
controls.inertiaZoom = 0.6; // stops sooner after a scroll: less floaty
controls.inertiaSpin = 0.85;
// Cesium turns the view by up to 1.77 x 360 degrees for a drag across the screen, far too fast for
// looking around a mountain. 0.5 = half a turn for a drag across the whole width.
// (An internal setting of Cesium 1.147: check it still exists when upgrading Cesium.)
(controls as unknown as { _maximumRotateRate: number })._maximumRotateRate = 0.5;
// Double-click would lock the camera onto a summit or a route: not wanted here.
viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

/** The point of the ground in the middle of the screen (or null when looking at the sky). */
function groundAtCentre(): Cesium.Cartesian3 | null {
  const c = scene.canvas;
  const ray = viewer.camera.getPickRay(new Cesium.Cartesian2(c.clientWidth / 2, c.clientHeight / 2));
  return (ray && scene.globe.pick(ray, scene)) ?? null;
}

/** Turns the view to face north, keeping the same spot in the middle of the screen. */
function faceNorth() {
  const target = groundAtCentre();
  const cam = viewer.camera;
  if (!target) return cam.flyTo({ destination: cam.position, orientation: { heading: 0, pitch: cam.pitch, roll: 0 }, duration: 0.8 });
  cam.flyToBoundingSphere(new Cesium.BoundingSphere(target, 0), {
    offset: new Cesium.HeadingPitchRange(0, cam.pitch, Cesium.Cartesian3.distance(cam.position, target)),
    duration: 0.8,
  });
}

function startView(duration = 1.2) {
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(v.lon, v.lat, v.height_m),
    orientation: { heading: Cesium.Math.toRadians(v.heading_deg), pitch: Cesium.Math.toRadians(v.pitch_deg), roll: 0 },
    duration,
  });
}

const needle = $("compass-needle");
let lastHeading = NaN;
scene.postRender.addEventListener(() => {
  const h = viewer.camera.heading;
  if (Math.abs(h - lastHeading) < 0.002) return;
  lastHeading = h;
  needle.style.transform = `rotate(${-Cesium.Math.toDegrees(h)}deg)`;
});
$("compass").addEventListener("click", faceNorth);
$("home").addEventListener("click", () => startView());

// How to move: shown until the first move, then not again on this browser.
const hint = $("move-hint");
const HINT_KEY = "aravis3d.moveHintSeen";
const hintSeen = () => {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
};
hint.dataset.i18n = finePointer ? "moveHintMouse" : "moveHintTouch";
hint.textContent = t(hint.dataset.i18n as Parameters<typeof t>[0]);
hint.hidden = hintSeen();
if (!hint.hidden) {
  const hideHint = () => {
    hint.classList.add("done");
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      /* private browsing: the hint simply shows again next time */
    }
  };
  // Fade out after the first real move: a drag (not a simple click) or a scroll.
  let downAt: { x: number; y: number } | null = null;
  scene.canvas.addEventListener("pointerdown", (e) => (downAt = { x: e.clientX, y: e.clientY }));
  scene.canvas.addEventListener("pointerup", (e) => {
    if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 12) hideHint();
    downAt = null;
  });
  scene.canvas.addEventListener("wheel", hideHint, { once: true, passive: true });
}

const loading = $("loading");
const stopLoadingWatch = scene.globe.tileLoadProgressEvent.addEventListener((queued: number) => {
  if (queued === 0) {
    loading.classList.add("done");
    stopLoadingWatch();
  }
});

// ---------- Tabs ----------
const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
function openTab(tab: HTMLButtonElement) {
  for (const b of tabs) {
    const on = b === tab;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
    $(b.getAttribute("aria-controls")!).hidden = !on;
  }
}
tabs.forEach((b, i) => {
  b.addEventListener("click", () => openTab(b));
  b.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    openTab(next);
    next.focus();
  });
});

// ---------- Base maps and computed layers ----------
const ortho = createOrthoLayer();
const plan = createPlanIgnLayer();
const aspect = createAspectLayer();
const slope = createSlopeLayer();
for (const l of [ortho, plan, aspect, slope]) viewer.imageryLayers.add(l);
ortho.show = plan.show = aspect.show = false;

document.querySelectorAll<HTMLInputElement>('input[name="base"]').forEach((r) =>
  r.addEventListener("change", () => {
    ortho.show = r.value === "ortho" && r.checked;
    plan.show = r.value === "plan" && r.checked;
    redraw();
  }),
);
const onToggle = (id: string, fn: (on: boolean) => void) =>
  $<HTMLInputElement>(id).addEventListener("change", (e) => {
    fn((e.target as HTMLInputElement).checked);
    redraw();
  });
onToggle("lyr-slope", (on) => (slope.show = on));
onToggle("lyr-aspect", (on) => (aspect.show = on));

// ---------- Sun and shadows ----------
const dateInput = $<HTMLInputElement>("sun-date");
const timeInput = $<HTMLInputElement>("sun-time");
const timeOut = $<HTMLOutputElement>("sun-time-out");
dateInput.value = todayInAlps();
function updateSun() {
  const minutes = Number(timeInput.value);
  timeOut.value = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  viewer.clock.currentTime = Cesium.JulianDate.fromDate(alpsTimeToUtc(dateInput.value || todayInAlps(), minutes));
  scene.requestRender();
}
dateInput.addEventListener("input", updateSun);
timeInput.addEventListener("input", updateSun);
onToggle("shadows", (on) => (viewer.shadows = on));
updateSun();

// ---------- OpenStreetMap overlays ----------
const note = $("data-note");
const showNote = (text: string) => {
  note.textContent = text;
  note.hidden = false;
};

// Labels are drawn on a canvas: wait for the web font (at most 3 s) so they use it.
const fontReady = Promise.race([document.fonts.load(`600 14px ${LABEL_FONT}`), new Promise((r) => setTimeout(r, 3000))]);

let places: Place[] = [];
const placeBySlug = new Map<string, Place>();
let placeLayer: PlaceLayer | null = null;
const osmReady = Promise.all([loadOsm(), fontReady]).then(([{ data, live }]) => {
  if (!data) return showNote(t("osmFailed"));
  if (live) showNote(t("osmLive"));
  const built = (placeLayer = buildOsmSources(data));
  places = built.places;
  for (const p of places) placeBySlug.set(p.slug, p);
  viewer.dataSources.add(built.pistes);
  viewer.dataSources.add(built.summits);
  onToggle("lyr-pistes", (on) => (built.pistes.show = on));
  onToggle("lyr-summits", (on) => (built.summits.show = on));
  redraw();
});

// ---------- Routes, finder and cards ----------
let layer: RouteLayer | null = null;
let summaries: RouteSummary[] = [];
let selectedId: string | null = null;
let openSummit: Place | null = null;
const filters: Filters = { text: "", aspects: new Set(), maxSteep: null, maxGrade: null };
const list = $<HTMLOListElement>("route-list");
const count = $("f-count");

const routesReady = loadRoutes().then((data) => {
  if (!data) {
    count.textContent = "";
    return showNote(t("noRoutes"));
  }
  layer = buildRouteSource(data);
  viewer.dataSources.add(layer.routes);
  onToggle("lyr-routes", (on) => (layer!.routes.show = on));
  summaries = summarise(layer.byId);
  renderList();
  redraw();
});

const routeRow = (r: RouteSummary) => `<li><button type="button" data-id="${esc(r.id)}"${r.id === selectedId ? ' aria-current="true"' : ""}>
    <span class="rl-title">${esc(r.title)}</span>
    <span class="rl-summit">${esc(r.summit)}</span>
    <span class="rl-figs">${esc(r.gradeText || "–")}<small>${r.steep100 !== null ? `${Math.round(r.steep100)}°` : ""}${r.aspects.length ? ` ${esc(r.aspects.join(" "))}` : ""}</small></span>
  </button></li>`;

function renderList() {
  const shown = summaries.filter((r) => matches(r, filters));
  const filtered = filters.text || filters.aspects.size || filters.maxSteep !== null || filters.maxGrade !== null;
  layer?.filter(filtered ? new Set(shown.map((r) => r.id)) : null);
  redraw();
  count.textContent = shown.length === 1 ? t("routesCountOne") : t("routesCount").replace("{n}", String(shown.length));
  $("f-reset").hidden = !filtered;
  list.innerHTML = shown.length ? shown.slice(0, 200).map(routeRow).join("") : `<li class="empty"><p class="hint">${esc(t("noMatch"))}</p></li>`;
}

for (const el of [list, $("sc-routes")]) {
  el.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-id]");
    if (btn) selectRoute(btn.dataset.id!, true);
  });
}

// Filters
$<HTMLInputElement>("f-text").addEventListener("input", (e) => {
  filters.text = (e.target as HTMLInputElement).value.trim();
  renderList();
});
document.querySelectorAll<HTMLButtonElement>("[data-asp]").forEach((b) => {
  b.setAttribute("aria-pressed", "false");
  b.addEventListener("click", () => {
    const a = b.dataset.asp!;
    if (filters.aspects.has(a)) filters.aspects.delete(a);
    else filters.aspects.add(a);
    b.setAttribute("aria-pressed", String(filters.aspects.has(a)));
    renderList();
  });
});
const steepIn = $<HTMLInputElement>("f-steep");
const gradeIn = $<HTMLInputElement>("f-grade");
function readSliders() {
  const s = Number(steepIn.value);
  const g = Number(gradeIn.value);
  filters.maxSteep = s >= 50 ? null : s;
  filters.maxGrade = g >= 6 ? null : g;
  $("f-steep-out").textContent = filters.maxSteep === null ? t("any") : `≤ ${s}°`;
  $("f-grade-out").textContent = filters.maxGrade === null ? t("any") : `≤ ${g}`;
}
steepIn.addEventListener("input", () => (readSliders(), renderList()));
gradeIn.addEventListener("input", () => (readSliders(), renderList()));
readSliders();
$("f-reset").addEventListener("click", () => {
  filters.text = "";
  filters.aspects.clear();
  $<HTMLInputElement>("f-text").value = "";
  document.querySelectorAll("[data-asp]").forEach((b) => b.setAttribute("aria-pressed", "false"));
  steepIn.value = "50";
  gradeIn.value = "6";
  readSliders();
  renderList();
});

// Shareable links: ?route=<slug> or ?summit=<slug>, next to ?lang=
function setUrl(kind: "route" | "summit" | null, slug?: string) {
  const url = new URL(location.href);
  url.searchParams.delete("route");
  url.searchParams.delete("summit");
  if (kind && slug) url.searchParams.set(kind, slug);
  history.replaceState(null, "", url);
}
Promise.all([osmReady, routesReady]).then(() => {
  const q = new URLSearchParams(location.search);
  const routeSlug = q.get("route");
  const summitSlug = q.get("summit");
  if (routeSlug && layer) {
    const hit = [...layer.byId.entries()].find(([, parts]) => parts[0].properties.slug === routeSlug);
    if (hit) selectRoute(hit[0], true);
  } else if (summitSlug && placeBySlug.has(summitSlug)) {
    showSummit(placeBySlug.get(summitSlug)!, true);
  }
});

// Cards
const routeCard = $("route-card");
const summitCard = $("summit-card");
const stat = (label: string, value: unknown) =>
  value === undefined || value === null || value === "" ? "" : `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
const tag = (label: string, value: unknown) => (value ? `<li><small>${esc(label)}</small>${esc(value)}</li>` : "");
const fmtDate = (d: string) =>
  new Intl.DateTimeFormat(getLang() === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(`${d}T12:00:00`));
const CONDITION: Record<string, Parameters<typeof t>[0]> = {
  excellent: "condExcellent", good: "condGood", average: "condAverage", poor: "condPoor", awful: "condAwful",
};
const ACTIVITY: Record<string, Parameters<typeof t>[0]> = {
  snow_ice_mixed: "actSnow", ice_climbing: "actSnow", mountain_climbing: "actRock", rock_climbing: "actRock",
};

function terrainStats(parts: Feature[]): string {
  const ms = parts.map((f) => f.properties.metrics).filter(Boolean);
  if (!ms.length) return "";
  const lengths = ms.map((m) => m.length_m ?? 0);
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  const max = (k: string) => Math.max(...ms.map((m) => m[k] ?? -Infinity));
  const share = (k: string) => ms.reduce((a, m, i) => a + (m[k] ?? 0) * lengths[i], 0) / total;
  return [
    stat(t("length"), `${(total / 1000).toFixed(1)} km`),
    stat(t("steep30"), `${Math.round(max("max_slope_30m_deg"))}°`),
    stat(t("steep100"), `${Math.round(max("max_slope_100m_deg"))}°`),
    stat(t("over35"), `${Math.round(share("share_over_35_deg") * 100)} %`),
    stat(t("over40"), `${Math.round(share("share_over_40_deg") * 100)} %`),
  ].join("");
}

const placeForSummitName = (name: string) => places.find((p) => p.kind === "peak" && p.name.toLowerCase() === String(name).toLowerCase());

function showRouteCard(parts: Feature[]) {
  const p = parts[0].properties;
  const summitBtn = $<HTMLButtonElement>("rc-summit");
  summitBtn.textContent = p.summit ?? "";
  summitBtn.disabled = !placeForSummitName(p.summit ?? "");
  $("rc-title").textContent = p.title ?? "";
  $("rc-tags").innerHTML = [
    ACTIVITY[p.activity] ? `<li>${esc(t(ACTIVITY[p.activity]))}</li>` : "",
    tag(t("skiGrade"), p.ski_rating),
    tag(t("exposure"), p.ski_exposition),
    tag(t("labande"), [p.labande_global_rating, p.labande_ski_rating].filter(Boolean).join(" ")),
  ].join("");
  $("rc-facts").innerHTML = [
    stat(t("heightGain"), p.height_diff_up ? `${p.height_diff_up} m` : ""),
    stat(t("topAltitude"), p.elevation_max ? `${p.elevation_max} m` : ""),
    stat(t("aspectLabel"), Array.isArray(p.orientations) ? p.orientations.join(" ") : p.orientations),
  ].join("");
  const start = $("rc-start");
  const st = Array.isArray(p.start) ? p.start[0] : null;
  start.hidden = !st;
  if (st) start.innerHTML = `${esc(t("start"))}: <b>${esc(st.name)}</b>${st.elevation ? ` ${esc(st.elevation)} m` : ""}`;
  const terrain = terrainStats(parts);
  $("rc-terrain").innerHTML = terrain;
  $("rc-terrain-head").hidden = !terrain;
  $("rc-approx").hidden = p.line_type !== "approximate";
  // Description in the interface language when there is one, otherwise the other language, labelled.
  const lang = getLang();
  const other = lang === "fr" ? "en" : "fr";
  const text = p[`description_${lang}`] ?? p[`description_${other}`];
  $("rc-desc").hidden = !text;
  $("rc-desc-text").textContent = text ?? "";
  const descLang = $("rc-desc-lang");
  descLang.hidden = !text;
  descLang.textContent = p[`description_${lang}`] ? (lang === "fr" ? t("descInFr") : t("descInEn")) : other === "fr" ? t("descInFr") : t("descInEn");
  const outings = $("rc-outings");
  const o = p.outings;
  outings.hidden = !o;
  if (o) {
    const cond = CONDITION[o.last_condition] ? ` (${t(CONDITION[o.last_condition])})` : "";
    outings.innerHTML = `${esc(t("outingsLine").replace("{n}", String(o.total)).replace("{date}", fmtDate(o.last_date)))}${esc(cond)}. <a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(t("outingsLink"))}</a>`;
  }
  const src = $<HTMLAnchorElement>("rc-source");
  src.href = p.url ?? "#";
  src.hidden = !p.url;
  $("rc-licence").textContent = p.attribution ?? "";
  summitCard.hidden = true;
  routeCard.hidden = false;
}

function flyTo(points: number[][], h: number, minRange = 2500) {
  const pts = points.map((c) => Cesium.Cartesian3.fromDegrees(c[0], c[1], c.length > 2 ? c[2] : h));
  const sphere = Cesium.BoundingSphere.fromPoints(pts);
  viewer.camera.flyToBoundingSphere(sphere, {
    offset: new Cesium.HeadingPitchRange(viewer.camera.heading, Cesium.Math.toRadians(-32), Math.max(sphere.radius * 2.8, minRange)),
    duration: 1.6,
  });
}

function markCurrent(container: HTMLElement) {
  container.querySelectorAll<HTMLElement>("button[data-id]").forEach((b) => {
    if (b.dataset.id === selectedId) b.setAttribute("aria-current", "true");
    else b.removeAttribute("aria-current");
  });
}

function selectRoute(id: string | null, fly = false) {
  selectedId = id;
  layer?.select(id);
  redraw();
  markCurrent(list);
  markCurrent($("sc-routes"));
  const parts = id ? layer?.byId.get(id) : undefined;
  if (!parts) {
    routeCard.hidden = true;
    setUrl(null);
    return;
  }
  openSummit = null;
  placeLayer?.highlight(null);
  showRouteCard(parts);
  setUrl("route", parts[0].properties.slug ?? id!);
  if (fly) {
    const p = parts[0].properties;
    const h = p.elevation_min && p.elevation_max ? (p.elevation_min + p.elevation_max) / 2 : 1800;
    flyTo(parts.flatMap((f) => f.geometry.coordinates), h);
  }
}

const KIND: Record<Place["kind"], Parameters<typeof t>[0]> = { peak: "kindPeak", saddle: "kindSaddle", hut: "kindHut", access: "kindAccess" };

function showSummit(place: Place, fly = false) {
  openSummit = place;
  selectRoute(null);
  placeLayer?.highlight(place.slug);
  $("sc-kind").textContent = t(KIND[place.kind]);
  $("sc-title").textContent = place.name;
  $("sc-alt").textContent = place.ele ? `${Math.round(place.ele)} m` : "";
  const ids = layer ? routesOfSummit(place, layer.byId) : [];
  const rows = summaries.filter((r) => ids.includes(r.id));
  $("sc-routes-head").textContent = rows.length === 1 ? t("routesHereOne") : t("routesHere").replace("{n}", String(rows.length));
  $("sc-routes").innerHTML = rows.length ? rows.map(routeRow).join("") : `<li class="empty"><p class="hint">${esc(t("noRoutesHere"))}</p></li>`;
  $("sc-gpx").hidden = !rows.length;
  $("sc-nearby").innerHTML = nearbyPlaces(place, places)
    .slice(0, 8)
    .map((n) => `<li><button type="button" data-slug="${esc(n.slug)}">${esc(n.name)}</button><span>${n.ele ? `${Math.round(n.ele)} m` : ""}</span></li>`)
    .join("");
  routeCard.hidden = true;
  summitCard.hidden = false;
  setUrl("summit", place.slug);
  if (fly) flyTo([[place.lon, place.lat]], place.ele ?? 2000, 4500);
}

$("sc-nearby").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-slug]");
  const place = btn && placeBySlug.get(btn.dataset.slug!);
  if (place) showSummit(place, true);
});
$("rc-summit").addEventListener("click", () => {
  const parts = selectedId ? layer?.byId.get(selectedId) : undefined;
  const place = parts && placeForSummitName(parts[0].properties.summit ?? "");
  if (place) showSummit(place);
});
$("route-close").addEventListener("click", () => selectRoute(null));
$("summit-close").addEventListener("click", () => {
  openSummit = null;
  placeLayer?.highlight(null);
  redraw();
  summitCard.hidden = true;
  setUrl(null);
});

function download(name: string, gpx: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([gpx], { type: "application/gpx+xml" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("rc-gpx").addEventListener("click", () => {
  const parts = selectedId ? layer?.byId.get(selectedId) : undefined;
  if (!parts) return;
  const p = parts[0].properties;
  download(`${String(p.slug ?? p.id ?? "route")}.gpx`, toGpx(p.title ?? "route", parts.map((f) => f.geometry.coordinates), { link: p.url, licence: p.attribution }));
});
$("sc-gpx").addEventListener("click", () => {
  if (!openSummit || !layer) return;
  const tracks = routesOfSummit(openSummit, layer.byId).map((id) => {
    const parts = layer!.byId.get(id)!;
    const p = parts[0].properties;
    return { name: `${p.summit ? `${p.summit}: ` : ""}${p.title}`, parts: parts.map((f) => f.geometry.coordinates), link: p.url };
  });
  download(`${openSummit.slug}-routes.gpx`, toGpxTracks(`${openSummit.name}: all routes`, tracks, { licence: "camptocamp.org contributors, CC BY-SA 3.0" }));
});
document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) =>
  b.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      b.textContent = t("linkCopied");
      setTimeout(() => (b.textContent = t("copyLink")), 1500);
    } catch {
      /* clipboard refused: the address bar still has the link */
    }
  }),
);

// ---------- Clicking and hovering on the map ----------
// Small dots are easy to miss: look in a 14 px square around the pointer (nearest thing wins).
const PICK_PX = 14;
const PLACE_KINDS = new Set(["peak", "saddle", "hut", "access"]);
const now = () => viewer.clock.currentTime;

function entityAt(pos: Cesium.Cartesian2): Cesium.Entity | undefined {
  const picked = scene.pick(pos, PICK_PX, PICK_PX);
  return picked?.id instanceof Cesium.Entity ? picked.id : undefined;
}
const kindOf = (e: Cesium.Entity | undefined): string | undefined => e?.properties?.kind?.getValue(now());

const handler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
handler.setInputAction((click: { position: Cesium.Cartesian2 }) => {
  const entity = entityAt(click.position);
  const kind = kindOf(entity);
  if (kind === "route" || kind === "route-ghost") selectRoute(String(entity!.properties!.id.getValue(now())));
  else if (kind && PLACE_KINDS.has(kind)) {
    const place = placeBySlug.get(entity!.properties!.slug.getValue(now()));
    if (place) showSummit(place);
  }
  hideTip();
}, Cesium.ScreenSpaceEventType.LEFT_CLICK);

// Hover: the name of the dot or route under the pointer, in a small tag. Checked at most every 90 ms,
// and not while dragging, so it never slows down moving the map.
const tip = $("tip");
const tipName = $("tip-name");
const tipMeta = $("tip-meta");
let tipFor: Cesium.Entity | undefined;
let pointer: Cesium.Cartesian2 | null = null;
let hoverTimer = 0;
let dragging = false;
function hideTip() {
  tip.hidden = true;
  tipFor = undefined;
  scene.canvas.style.cursor = "";
}
function describe(e: Cesium.Entity, kind: string): [string, string] | null {
  const p = e.properties!;
  if (PLACE_KINDS.has(kind)) {
    const place = placeBySlug.get(p.slug.getValue(now()));
    if (!place) return null;
    const what = t(KIND[place.kind]);
    return [place.name, place.ele ? `${what}, ${Math.round(place.ele)} m` : what];
  }
  if (kind === "route" || kind === "route-ghost") {
    const parts = layer?.byId.get(String(p.id.getValue(now())));
    const r = parts?.[0].properties;
    if (!r) return null;
    return [r.title ?? "", [r.summit, r.ski_rating].filter(Boolean).join(", ")];
  }
  return null;
}
function hoverCheck() {
  hoverTimer = 0;
  if (!pointer || dragging) return;
  const entity = entityAt(pointer);
  const kind = kindOf(entity);
  const text = entity && kind ? describe(entity, kind) : null;
  if (!text) return hideTip();
  scene.canvas.style.cursor = "pointer";
  if (entity !== tipFor) {
    tipFor = entity;
    tipName.textContent = text[0];
    tipMeta.textContent = text[1];
    tipMeta.hidden = !text[1];
  }
  const r = scene.canvas.getBoundingClientRect();
  tip.style.left = `${r.left + pointer.x}px`;
  tip.style.top = `${r.top + pointer.y}px`;
  tip.hidden = false;
}
if (finePointer) {
  handler.setInputAction((move: { endPosition: Cesium.Cartesian2 }) => {
    pointer = Cesium.Cartesian2.clone(move.endPosition, pointer ?? undefined);
    if (dragging) return;
    if (!hoverTimer) hoverTimer = window.setTimeout(hoverCheck, 90);
  }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);
  scene.canvas.addEventListener("pointerdown", () => {
    dragging = true;
    tip.hidden = true;
  });
  window.addEventListener("pointerup", () => (dragging = false));
  scene.canvas.addEventListener("pointerleave", () => {
    pointer = null;
    hideTip();
  });
}

// ---------- Panel and language ----------
const panel = $("panel");
$("collapse").addEventListener("click", (e) => {
  const collapsed = panel.classList.toggle("collapsed");
  (e.currentTarget as HTMLElement).setAttribute("aria-expanded", String(!collapsed));
});

function syncLangButtons() {
  document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === getLang())));
}
document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) =>
  b.addEventListener("click", () => {
    setLang(b.dataset.lang as Lang);
    applyStrings();
    syncLangButtons();
    readSliders();
    renderList();
    if (selectedId) selectRoute(selectedId);
    else if (openSummit) showSummit(openSummit);
  }),
);
syncLangButtons();

// Handy in the browser console while developing: window.viewer
(window as unknown as { viewer: Cesium.Viewer }).viewer = viewer;
