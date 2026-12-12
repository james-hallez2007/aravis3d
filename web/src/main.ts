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
import { AREA, CREDITS } from "./config.ts";
import { alpsTimeToUtc, todayInAlps, toGpx, toGpxTracks, type Feature } from "./geo.ts";
import { applyStrings, getLang, initLang, setLang, t, type Lang } from "./i18n.ts";
import {
  createAspectLayer, createHillshadeLayer, createOrthoLayer, createPlanIgnLayer, createSlopeLayer, createTerrainProvider,
} from "./layers.ts";
import { AravisTerrainProvider } from "./terrain.ts";
import { toEllipsoid, undulation } from "./geoid.ts";
import {
  ACTIVITY_COLOURS, buildOsmSources, buildRouteSource, GRADE_COLOURS, loadOsm, loadRoutes, routeColourCss,
  type ColourMode, type PlaceLayer, type RouteLayer,
} from "./overlays.ts";
import { mainSummits, matches, nearbyPlaces, routesOfSummit, summarise, fold, type Filters, type Place, type RouteSummary } from "./finder.ts";
import { LabelLayer, type MapLabel } from "./labels.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

initLang();
applyStrings();

// ---------- Globe ----------
const params = new URLSearchParams(location.search);
// Which 3D terrain: "classic" (built in the browser, IGN69 heights) or "new" (pre-built LiDAR HD tiles
// with lighting normals, WGS84 heights via RAF20). Choose with ?terrain=new or ?terrain=classic.
const terrainMode: "new" | "classic" = params.get("terrain") === "classic" ? "classic" : "new";
// Altitudes in the data (IGN69) -> heights of the terrain on screen
const toH = terrainMode === "new" ? toEllipsoid : (_lon: number, _lat: number, alt: number) => alt;
const terrainReady = terrainMode === "new" ? AravisTerrainProvider.create() : null;
const viewer = new Cesium.Viewer("globe", {
  ...(terrainReady ? { terrain: new Cesium.Terrain(terrainReady) } : { terrainProvider: createTerrainProvider() }),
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
const scene = viewer.scene;
const redraw = () => scene.requestRender();
// The winter relief already carries its shading: sunlight is added only when "Sunlight and shadows" is on.
scene.globe.enableLighting = false;
scene.globe.depthTestAgainstTerrain = true;
scene.globe.tileCacheSize = 600; // keep tiles when you zoom back out or look around: no reloading
scene.globe.baseColor = Cesium.Color.fromCssColorString("#eceef3");
scene.globe.showGroundAtmosphere = false;
viewer.shadowMap.maximumDistance = 15000;
viewer.shadowMap.softShadows = false;
viewer.shadowMap.size = 2048;
viewer.shadowMap.darkness = 0.45;
viewer.clock.shouldAnimate = false;

// ---------- Picture quality ----------
// "high": every screen pixel drawn (2 per point on a Retina screen) and finer terrain and map images.
// "balanced": 1.5 pixels per point and Cesium's usual detail, for slower computers. The map starts in
// "high" and steps down by itself, once, if frames get slow while you move (remembered on this computer).
const QUALITY_KEY = "aravis3d.quality";
const dpr = window.devicePixelRatio || 1;
type Quality = "high" | "balanced";
const asked = params.get("quality");
let quality: Quality = asked === "balanced" || asked === "high" ? asked : (() => {
  try {
    return localStorage.getItem(QUALITY_KEY) === "balanced" ? "balanced" : "high";
  } catch {
    return "high";
  }
})();
function applyQuality(q: Quality, remember = false) {
  quality = q;
  viewer.resolutionScale = q === "high" ? 1 : Math.min(1, 1.5 / dpr);
  scene.globe.maximumScreenSpaceError = q === "high" ? 1.5 : 2;
  // At 2 pixels per point edges are already fine, and FXAA would soften the relief; below that it smooths line edges.
  scene.postProcessStages.fxaa.enabled = !(q === "high" && dpr >= 2);
  document.querySelectorAll<HTMLButtonElement>("#quality button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.q === q)));
  if (remember) {
    try {
      localStorage.setItem(QUALITY_KEY, q);
    } catch {
      /* private browsing: not remembered */
    }
  }
  scene.requestRender();
}
applyQuality(quality);
document.querySelectorAll<HTMLButtonElement>("#quality button").forEach((b) => b.addEventListener("click", () => applyQuality(b.dataset.q as Quality, true)));

const v = AREA.start_view;
viewer.camera.setView({
  destination: Cesium.Cartesian3.fromDegrees(v.lon, v.lat, v.height_m),
  orientation: { heading: Cesium.Math.toRadians(v.heading_deg), pitch: Cesium.Math.toRadians(v.pitch_deg), roll: 0 },
});

// Fixed views for checking the terrain and taking comparable screenshots: ?view=etale, ?view=balme...
// Target: a ground point (IGN69 altitude), looked at from `range` metres away.
const VIEWS: Record<string, { lon: number; lat: number; alt: number; range: number; heading: number; pitch: number }> = {
  "la-clusaz": { lon: 6.4237, lat: 45.9046, alt: 1040, range: 3500, heading: 115, pitch: -24 },
  manigod: { lon: 6.392, lat: 45.857, alt: 1500, range: 4500, heading: 95, pitch: -24 },
  balme: { lon: 6.483, lat: 45.893, alt: 2100, range: 3200, heading: 85, pitch: -25 },
  etale: { lon: 6.4475, lat: 45.85, alt: 2480, range: 3500, heading: 140, pitch: -24 },
  beauregard: { lon: 6.405, lat: 45.903, alt: 1650, range: 3000, heading: 95, pitch: -25 },
  borderan: { lon: 6.4778, lat: 45.8864, alt: 2490, range: 2800, heading: 100, pitch: -28 },
  "pointe-percee": { lon: 6.5561, lat: 45.9556, alt: 2750, range: 5000, heading: 55, pitch: -24 },
  "roche-perfia": { lon: 6.5136, lat: 45.9144, alt: 2499, range: 3500, heading: 95, pitch: -26 },
  aravis: { lon: 6.45, lat: 45.89, alt: 1800, range: 22000, heading: 70, pitch: -30 },
};
const preset = VIEWS[params.get("view") ?? ""];
if (preset) {
  const h = terrainMode === "new" ? toEllipsoid(preset.lon, preset.lat, preset.alt) : preset.alt;
  viewer.camera.lookAt(
    Cesium.Cartesian3.fromDegrees(preset.lon, preset.lat, h),
    new Cesium.HeadingPitchRange(Cesium.Math.toRadians(preset.heading), Cesium.Math.toRadians(preset.pitch), preset.range),
  );
  viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY); // free the camera again
}

// ---------- Moving around ----------
// Mouse and trackpad: drag turns the view around the point under the pointer (side to side) and
// tilts it (up and down), Shift + drag or right-drag moves it, scroll or pinch zooms.
// Keyboard: arrows or W A S D move, Q and E turn, R and F go up and down.
// Touch screens keep Cesium's gestures: one finger moves, two fingers zoom, turn and tilt.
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
controls.minimumZoomDistance = 25;
controls.maximumZoomDistance = 70000;
// Each scroll step or pinch covers more ground (Cesium's default is 5) and glides a little after it.
controls.zoomFactor = 11;
controls.inertiaZoom = 0.8;
controls.inertiaSpin = 0.85;
// How far a drag turns the view: 0.8 = 290 degrees for a drag across the whole width, 145 degrees of
// tilt for the whole height (Cesium's own 1.0 felt too fast, 0.5 too stiff).
// (An internal setting of Cesium 1.147: check it still exists when upgrading Cesium.)
(controls as unknown as { _maximumRotateRate: number })._maximumRotateRate = 0.8;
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
const HINT_KEY = "aravis3d.moveHintSeen2"; // "2": shown once more since the keyboard keys were added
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
  if (queued === 0 && !(scene.terrainProvider instanceof Cesium.EllipsoidTerrainProvider)) {
    loading.classList.add("done");
    stopLoadingWatch();
  }
});

// ---------- Terrain timing (always in the console; on screen with ?fps=1) ----------
// "Settled" = Cesium has no terrain or image tile left to load for the current view.
const perfBox = params.get("fps") === "1" ? document.createElement("div") : null;
if (perfBox) {
  scene.debugShowFramesPerSecond = true;
  perfBox.className = "perf-box";
  document.body.append(perfBox);
}
let settleStart = 0; // the first view is timed from the moment the page was opened
let settled = false;
let terrainSet = !terrainReady; // the new terrain is opened asynchronously: time nothing before it is in place
terrainReady?.then(() => (terrainSet = true));
const perfLines = () => {
  const lines = [`Terrain: ${terrainMode === "new" ? "new (pre-built LiDAR HD + RAF20)" : "classic"}`];
  const tp = scene.terrainProvider as unknown as Partial<AravisTerrainProvider>;
  if (tp.stats) {
    const s = tp.stats;
    lines.push(`Pre-built tiles shown: ${s.prebuilt}${s.builtLayer ? "" : " (none built yet)"}`);
    lines.push(`Browser-made tiles: ${s.fallback}${s.fallback ? `, ${(s.fallbackMs / s.fallback).toFixed(0)} ms each` : ""}`);
  }
  return lines;
};
scene.globe.tileLoadProgressEvent.addEventListener((queued: number) => {
  if (!terrainSet || scene.terrainProvider instanceof Cesium.EllipsoidTerrainProvider) return;
  if (queued > 0 && settled) {
    settled = false;
    settleStart = performance.now();
  } else if (queued === 0 && !settled) {
    settled = true;
    const secs = (performance.now() - settleStart) / 1000;
    const lines = [`View settled in ${secs.toFixed(1)} s`, ...perfLines()];
    console.info(`[aravis3d] ${lines.join(" | ")}`);
    if (perfBox) perfBox.textContent = lines.join("\n");
  }
});

// ---------- Base maps and computed layers ----------
const ortho = createOrthoLayer();
const plan = createPlanIgnLayer();
const aspect = createAspectLayer();
const slope = createSlopeLayer();
for (const l of [ortho, plan, aspect, slope]) viewer.imageryLayers.add(l);
ortho.show = plan.show = aspect.show = slope.show = false;

const photoBtn = $("tb-photo");
const setBase = (value: string) => {
  ortho.show = value === "ortho";
  plan.show = value === "plan";
  photoBtn.setAttribute("aria-pressed", String(value === "ortho"));
  document.querySelectorAll<HTMLInputElement>('input[name="base"]').forEach((r) => (r.checked = r.value === value));
  redraw();
};
document.querySelectorAll<HTMLInputElement>('input[name="base"]').forEach((r) =>
  r.addEventListener("change", () => r.checked && setBase(r.value)),
);
photoBtn.addEventListener("click", () => setBase(ortho.show ? "relief" : "ortho"));
const onToggle = (id: string, fn: (on: boolean) => void) =>
  $<HTMLInputElement>(id).addEventListener("change", (e) => {
    fn((e.target as HTMLInputElement).checked);
    redraw();
  });
const slopeBtn = $("tb-slope");
onToggle("lyr-slope", (on) => {
  slope.show = on;
  slopeBtn.setAttribute("aria-pressed", String(on));
});
slopeBtn.addEventListener("click", () => {
  const box = $<HTMLInputElement>("lyr-slope");
  box.checked = !box.checked;
  box.dispatchEvent(new Event("change"));
});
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
onToggle("shadows", (on) => {
  viewer.shadows = on;
  scene.globe.enableLighting = on; // the new terrain's surface normals give real sunlit and shaded slopes
});
updateSun();

// ---------- OpenStreetMap overlays ----------
const note = $("data-note");
const showNote = (text: string) => {
  note.textContent = text;
  note.hidden = false;
};

// Names on the map: summits with their altitude, routes with a leader line (src/labels.ts)
const labels = new LabelLayer(viewer);
let places: Place[] = [];
const placeBySlug = new Map<string, Place>();
let placeLayer: PlaceLayer | null = null;
let namedSummits = new Set<string>();
let showSummitNames = true;
let showRouteNames = true;
const osmReady = loadOsm().then(({ data, live }) => {
  if (!data) return showNote(t("osmFailed"));
  if (live) showNote(t("osmLive"));
  const built = (placeLayer = buildOsmSources(data, toH));
  places = built.places;
  for (const p of places) placeBySlug.set(p.slug, p);
  namedSummits = mainSummits(places);
  viewer.dataSources.add(built.pistes);
  viewer.dataSources.add(built.summits);
  onToggle("lyr-pistes", (on) => (built.pistes.show = on));
  const labelsBtn = $("tb-labels");
  onToggle("lyr-summits", (on) => {
    built.summits.show = on;
    showSummitNames = on;
    labelsBtn.setAttribute("aria-pressed", String(on));
    refreshLabels();
  });
  labelsBtn.addEventListener("click", () => {
    const box = $<HTMLInputElement>("lyr-summits");
    box.checked = !box.checked;
    box.dispatchEvent(new Event("change"));
  });
  refreshLabels();
  redraw();
});

/** The tags shown on the map: main summits (and the open one), and the routes that pass the filters. */
function refreshLabels() {
  const out: MapLabel[] = [];
  if (showSummitNames) {
    for (const p of places) {
      if (!namedSummits.has(p.slug) && p.slug !== openSummit?.slug) continue;
      const h = p.h ?? p.ele ?? 2000;
      out.push({
        key: `s:${p.slug}`, kind: "summit", priority: 1000 + (p.ele ?? 0), maxDistance: 40000, selected: p.slug === openSummit?.slug,
        position: Cesium.Cartesian3.fromDegrees(p.lon, p.lat, toH(p.lon, p.lat, h) + 4),
        html: `<b>${esc(p.name)}</b>${p.ele ? `<span>${Math.round(p.ele)} m</span>` : ""}`,
        onClick: () => showSummit(p),
      });
    }
  }
  if (layer && showRouteNames) {
    const byRoute = new Map(summaries.map((r) => [r.id, r]));
    for (const [id, a] of layer.anchors) {
      if (!layer.visible(id)) continue;
      const r = byRoute.get(id);
      const p = layer.byId.get(id)![0].properties;
      const meta = [[p.ski_rating, p.ski_exposition].filter(Boolean).join(" "), r?.aspects.join(" ")].filter(Boolean).join(" · ");
      out.push({
        key: `r:${id}`, kind: "route", priority: id === selectedId ? 1e6 : 100 + (p.height_diff_up ?? 0) / 100, maxDistance: 9000,
        selected: id === selectedId,
        position: Cesium.Cartesian3.fromDegrees(a.lon, a.lat, a.h + 4),
        html: `<span class="rn" style="--c:${a.colour}"><i></i>${esc(p.title ?? "")}</span>${meta ? `<span class="rm">${esc(meta)}</span>` : ""}`,
        onClick: () => selectRoute(id),
      });
    }
  }
  labels.set(out);
}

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
  // Lines are drawn at their altitude: + RAF20 on the new terrain.
  layer = buildRouteSource(data, toH, colourMode);
  viewer.dataSources.add(layer.routes);
  onToggle("lyr-routes", (on) => setMapMode(on ? "routes" : "map"));
  summaries = summarise(layer.byId);
  renderList();
  refreshLabels();
  redraw();
});

const ACT_SIGN: Record<string, string> = { skitouring: "//", snow_ice_mixed: "✱", ice_climbing: "✱", mountain_climbing: "△", rock_climbing: "△", hiking: "⌒" };
const CONFIDENCE: Record<string, string> = { high: "●●●", medium: "●●○", low: "●○○" };
const routeRow = (r: RouteSummary) => {
  const p = layer?.byId.get(r.id)?.[0].properties ?? {};
  const colour = routeColourCss(p, colourMode);
  const approx = p.line_type === "approximate";
  const grade = [p.ski_rating, p.ski_exposition].filter(Boolean).join(" ");
  const steep = [r.steep100 !== null ? `${Math.round(r.steep100)}°` : "", r.aspects.join(" ")].filter(Boolean).join(" ");
  const line = approx
    ? `<span class="approx">${esc(t("approximate"))} ${CONFIDENCE[p.confidence] ?? ""}</span>`
    : `<span class="published">${esc(t("published"))}</span>`;
  return `<li><button type="button" data-id="${esc(r.id)}" class="${approx ? "approximate" : ""}" style="--c:${colour}"${r.id === selectedId ? ' aria-current="true"' : ""}>
    <span class="rl-title">${esc(r.title)}</span>
    ${r.summit ? `<span class="rl-summit">${esc(r.summit)}</span>` : ""}
    <span class="chips">${grade ? `<span><i class="dot"></i>${esc(grade)}</span>` : ""}${steep ? `<span>${esc(steep)}</span>` : ""}${line}</span>
    <span class="rl-act" title="${esc(t(p.activity === "snow_ice_mixed" || p.activity === "ice_climbing" ? "actSnow" : p.activity?.includes("climbing") ? "actRock" : "actSki"))}">${ACT_SIGN[p.activity] ?? "//"}</span>
  </button></li>`;
};

// ---------- Line colour, routes or map only, legend ----------
let colourMode: ColourMode = "activity";
function renderLegend() {
  const rows = colourMode === "activity"
    ? [["actSki", ACTIVITY_COLOURS.skitouring], ["actSnow", ACTIVITY_COLOURS.snow_ice_mixed], ["actRock", ACTIVITY_COLOURS.rock_climbing]]
    : GRADE_COLOURS.map((g) => [g.key, g.colour]);
  $("legend-colours").innerHTML = rows.map(([k, c]) => `<div><i class="sw" style="--c:${c}"></i><span>${esc(t(k as Parameters<typeof t>[0]))}</span></div>`).join("");
}
function setColourMode(mode: ColourMode) {
  colourMode = mode;
  document.querySelectorAll<HTMLButtonElement>("#colour-mode button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
  layer?.setColourMode(mode);
  renderLegend();
  renderList();
  refreshLabels();
}
function setMapMode(mode: "routes" | "map") {
  const on = mode === "routes";
  document.querySelectorAll<HTMLButtonElement>("#map-mode button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
  $<HTMLInputElement>("lyr-routes").checked = on;
  if (layer) layer.routes.show = on;
  showRouteNames = on;
  refreshLabels();
  redraw();
}
document.querySelectorAll<HTMLButtonElement>("#colour-mode button").forEach((b) => b.addEventListener("click", () => setColourMode(b.dataset.mode as ColourMode)));
document.querySelectorAll<HTMLButtonElement>("#map-mode button").forEach((b) => b.addEventListener("click", () => setMapMode(b.dataset.mode as "routes" | "map")));
const legendToggle = $("legend-toggle");
legendToggle.addEventListener("click", () => {
  const open = legendToggle.getAttribute("aria-expanded") !== "true";
  legendToggle.setAttribute("aria-expanded", String(open));
  $("legend-body").hidden = !open;
});
renderLegend();

function renderList() {
  const shown = summaries.filter((r) => matches(r, filters));
  const filtered = filters.text || filters.aspects.size || filters.maxSteep !== null || filters.maxGrade !== null;
  layer?.filter(filtered ? new Set(shown.map((r) => r.id)) : null);
  refreshLabels();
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
// Search box (top bar): filters the list and suggests summits and routes to fly to
const searchIn = $<HTMLInputElement>("f-text");
const searchOut = $<HTMLUListElement>("search-results");
function renderSearch() {
  const q = fold(searchIn.value.trim());
  if (q.length < 2) return (searchOut.hidden = true);
  const words = q.split(/\s+/);
  const hit = (s: string) => words.every((w) => fold(s).includes(w));
  const peaks = places.filter((p) => hit(p.name)).sort((a, b) => (b.ele ?? 0) - (a.ele ?? 0)).slice(0, 6);
  const routes = summaries.filter((r) => words.every((w) => r.search.includes(w))).slice(0, 8);
  const items = [
    ...peaks.map((p) => `<li><button type="button" data-slug="${esc(p.slug)}"><span class="sr-name">${esc(p.name)}</span><span class="sr-meta">${esc(t("searchSummits"))}${p.ele ? ` · ${Math.round(p.ele)} m` : ""}</span></button></li>`),
    ...routes.map((r) => `<li><button type="button" data-id="${esc(r.id)}"><span class="sr-name">${esc(r.title)}</span><span class="sr-meta">${esc([t("searchRoutes"), r.gradeText].filter(Boolean).join(" · "))}</span></button></li>`),
  ];
  searchOut.innerHTML = items.join("");
  searchOut.hidden = !items.length;
}
searchIn.addEventListener("input", () => {
  filters.text = searchIn.value.trim();
  renderList();
  renderSearch();
});
searchIn.addEventListener("focus", renderSearch);
searchIn.addEventListener("keydown", (e) => {
  if (e.key === "Escape") searchOut.hidden = true;
  if (e.key === "Enter") searchOut.querySelector<HTMLButtonElement>("button")?.click();
});
document.addEventListener("pointerdown", (e) => {
  if (!(e.target as HTMLElement).closest(".search")) searchOut.hidden = true;
});
searchOut.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
  if (!btn) return;
  searchOut.hidden = true;
  if (btn.dataset.slug) showSummit(placeBySlug.get(btn.dataset.slug)!, true);
  else if (btn.dataset.id) selectRoute(btn.dataset.id, true);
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
  const pts = points.map((c) => Cesium.Cartesian3.fromDegrees(c[0], c[1], toH(c[0], c[1], c.length > 2 ? c[2] : h)));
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
  refreshLabels();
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
  refreshLabels();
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
  if (fly) flyTo([[place.lon, place.lat]], place.h ?? place.ele ?? 2000, 4500);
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
  refreshLabels();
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
// No hover look-ups while the view moves (zoom, turn, glide): each one costs a picking pass on the GPU.
let cameraMoving = false;
viewer.camera.moveStart.addEventListener(() => {
  cameraMoving = true;
  hideTip();
});
viewer.camera.moveEnd.addEventListener(() => (cameraMoving = false));

// Quality safeguard: while the view moves, measure the time between frames; if the typical frame
// takes longer than 25 ms (under 40 frames a second), switch to "balanced" once.
let lastFrame = 0;
const frameTimes: number[] = [];
scene.postRender.addEventListener(() => {
  const now = performance.now();
  const dt = now - lastFrame;
  lastFrame = now;
  if (quality !== "high" || asked || !cameraMoving || dt > 150) return;
  frameTimes.push(dt);
  if (frameTimes.length < 90) return;
  const median = frameTimes.sort((a, b) => a - b)[frameTimes.length >> 1];
  frameTimes.length = 0;
  if (median > 25) {
    console.info(`[aravis3d] frames take ${median.toFixed(0)} ms while moving: switching to balanced picture quality`);
    applyQuality("balanced", true);
  }
});

// Keyboard: arrows / W A S D move over the ground, Q E turn, R F up and down (speed follows the height)
const KEYS: Record<string, [number, number, number, number]> = {
  // forward, right, up, turn
  arrowup: [1, 0, 0, 0], w: [1, 0, 0, 0], arrowdown: [-1, 0, 0, 0], s: [-1, 0, 0, 0],
  arrowleft: [0, -1, 0, 0], a: [0, -1, 0, 0], arrowright: [0, 1, 0, 0], d: [0, 1, 0, 0],
  r: [0, 0, 1, 0], f: [0, 0, -1, 0], q: [0, 0, 0, -1], e: [0, 0, 0, 1],
};
const held = new Set<string>();
let keyFrame = 0;
let keyTime = 0;
function keyStep(t: number) {
  keyFrame = 0;
  if (!held.size) return;
  const dt = Math.min(0.05, keyTime ? (t - keyTime) / 1000 : 0.016);
  keyTime = t;
  const cam = viewer.camera;
  const carto = cam.positionCartographic;
  const ground = scene.globe.getHeight(carto) ?? 0;
  const speed = Math.min(20000, Math.max(40, carto.height - ground)) * 0.9 * dt; // metres this frame
  let [fwd, right, up, turn] = [0, 0, 0, 0];
  for (const k of held) {
    const m = KEYS[k];
    fwd += m[0]; right += m[1]; up += m[2]; turn += m[3];
  }
  const normal = scene.globe.ellipsoid.geodeticSurfaceNormal(cam.positionWC, new Cesium.Cartesian3());
  if (fwd) {
    // along the ground in the direction you look, not into it
    const flat = Cesium.Cartesian3.subtract(cam.directionWC, Cesium.Cartesian3.multiplyByScalar(normal, Cesium.Cartesian3.dot(cam.directionWC, normal), new Cesium.Cartesian3()), new Cesium.Cartesian3());
    if (Cesium.Cartesian3.magnitude(flat) < 1e-6) Cesium.Cartesian3.clone(cam.upWC, flat);
    cam.move(Cesium.Cartesian3.normalize(flat, flat), fwd * speed);
  }
  if (right) cam.moveRight(right * speed);
  if (up) cam.move(normal, up * speed);
  if (turn) cam.look(normal, turn * 0.9 * dt);
  redraw();
  keyFrame = requestAnimationFrame(keyStep);
}
window.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if (!(k in KEYS) || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = document.activeElement as HTMLElement | null;
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) || document.querySelector("dialog[open]")) return;
  e.preventDefault();
  held.add(k);
  if (!keyFrame) {
    keyTime = 0;
    keyFrame = requestAnimationFrame(keyStep);
  }
});
window.addEventListener("keyup", (e) => held.delete(e.key.toLowerCase()));
window.addEventListener("blur", () => held.clear());
function hoverCheck() {
  hoverTimer = 0;
  if (!pointer || dragging || cameraMoving) return;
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
    if (dragging || cameraMoving) return;
    if (!hoverTimer) hoverTimer = window.setTimeout(hoverCheck, 120);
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
  scene.canvas.addEventListener("wheel", hideTip, { passive: true });
}

// ---------- Panel and language ----------
$("collapse").addEventListener("click", (e) => {
  const collapsed = document.body.classList.toggle("collapsed");
  (e.currentTarget as HTMLElement).setAttribute("aria-expanded", String(!collapsed));
});

// ---------- Toolbar: pop-overs, zoom, where am I, about ----------
const pops = [...document.querySelectorAll<HTMLButtonElement>("[data-pop]")];
function closePops(except?: HTMLButtonElement) {
  for (const b of pops) {
    if (b === except) continue;
    b.setAttribute("aria-expanded", "false");
    $(b.dataset.pop!).hidden = true;
  }
}
for (const b of pops) {
  b.setAttribute("aria-expanded", "false");
  b.addEventListener("click", () => {
    const pop = $(b.dataset.pop!);
    const open = pop.hidden;
    closePops(b);
    pop.hidden = !open;
    b.setAttribute("aria-expanded", String(open));
    if (open) pop.style.top = `${b.getBoundingClientRect().top}px`;
  });
}
document.addEventListener("pointerdown", (e) => {
  const el = e.target as HTMLElement;
  if (!el.closest(".popover") && !el.closest("[data-pop]")) closePops();
});
document.addEventListener("keydown", (e) => e.key === "Escape" && closePops());

/** Zooms towards the middle of the screen by a share of the distance to the ground there. */
function zoomBy(share: number) {
  const cam = viewer.camera;
  const target = groundAtCentre();
  const dist = target ? Cesium.Cartesian3.distance(cam.positionWC, target) : cam.positionCartographic.height;
  const move = share > 0 ? Math.max(0, Math.min(dist * share, dist - controls.minimumZoomDistance)) : dist * share;
  cam.flyTo({
    destination: Cesium.Cartesian3.add(cam.positionWC, Cesium.Cartesian3.multiplyByScalar(cam.directionWC, move, new Cesium.Cartesian3()), new Cesium.Cartesian3()),
    orientation: { heading: cam.heading, pitch: cam.pitch, roll: cam.roll },
    duration: 0.45,
  });
}
$("tb-zoom-in").addEventListener("click", () => zoomBy(0.5));
$("tb-zoom-out").addEventListener("click", () => zoomBy(-1));
$("tb-locate").addEventListener("click", () => {
  navigator.geolocation?.getCurrentPosition(
    (pos) => {
      const { longitude: lon, latitude: lat } = pos.coords;
      viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(lon, lat, toH(lon, lat, 1500)), 0), {
        offset: new Cesium.HeadingPitchRange(viewer.camera.heading, Cesium.Math.toRadians(-35), 3500),
        duration: 1.4,
      });
    },
    () => showNote(t("locateFailed")),
    { enableHighAccuracy: true, timeout: 10000 },
  );
});
const about = $<HTMLDialogElement>("about");
$("about-btn").addEventListener("click", () => {
  $("about-credits").textContent = Object.values(CREDITS).join(" · ");
  about.showModal();
});

function syncLangButtons() {
  document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === getLang())));
}
document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) =>
  b.addEventListener("click", () => {
    setLang(b.dataset.lang as Lang);
    applyStrings();
    syncLangButtons();
    renderLegend();
    readSliders();
    renderList();
    if (selectedId) selectRoute(selectedId);
    else if (openSummit) showSummit(openSummit);
  }),
);
syncLangButtons();

// Handy in the browser console while developing: window.viewer, window.aravis3d
(window as unknown as { viewer: Cesium.Viewer }).viewer = viewer;
(window as unknown as { aravis3d: object }).aravis3d = { terrainMode, undulation, terrainReady, perfLines };
