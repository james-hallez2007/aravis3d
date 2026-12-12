// English and French interface text. Add a key to both languages.
const STRINGS = {
  en: {
    subtitle: "La Clusaz, Manigod and the Aravis",
    tabRoutes: "Routes",
    tabMap: "Map",
    tabSun: "Sun",
    searchPlaceholder: "Summit or route name",
    aspect: "Aspect",
    roseHint: "Tap to keep only routes facing these ways.",
    maxSteep: "Steepest 100 m",
    maxGrade: "Ski grade up to",
    any: "any",
    reset: "Clear filters",
    routesCount: "{n} routes",
    routesCountOne: "1 route",
    noMatch: "No route matches these filters. Try a wider aspect or a steeper limit.",
    base: "Base map",
    relief: "Relief",
    ortho: "Aerial photo",
    plan: "Plan IGN",
    layers: "Layers",
    slope: "Slope angle",
    aspectLayer: "Aspect colours",
    pistes: "Pistes and lifts",
    routes: "Routes",
    summits: "Summits, passes and huts",
    legendPublished: "Track published at the source",
    legendApprox: "Approximate, drawn from the description",
    slopeHint: "Slope colours appear as you zoom in. They are computed from the terrain model.",
    date: "Date",
    shadows: "Cast shadows",
    loadingTerrain: "Loading terrain…",
    shadowsHint: "Shadows make the map slower to move on older computers.",
    moveHintMouse: "Drag to turn the view. Shift + drag or right-drag to move. Scroll or pinch to zoom.",
    moveHintTouch: "One finger to move. Two fingers to zoom, turn and tilt.",
    faceNorth: "Face north",
    startView: "Back to the start view",
    noRoutes: "No routes yet. Run python\u00a0\u2011m\u00a0aravis\u00a0routes to add them.",
    osmLive: "Pistes loaded live from OpenStreetMap. Run python\u00a0\u2011m\u00a0aravis\u00a0osm to save them locally.",
    osmFailed: "OpenStreetMap servers are busy: pistes and summits did not load. Reload the page in a few minutes.",
    gpx: "Download GPX",
    source: "Open on Camptocamp",
    heightGain: "Height gain",
    topAltitude: "Top",
    aspectLabel: "Aspect",
    skiGrade: "Ski",
    exposure: "Exposure",
    labande: "Labande",
    approx: "Approximate line drawn from the description",
    fromTerrain: "Measured on the LiDAR terrain",
    length: "Length",
    steep30: "Steepest 30 m",
    steep100: "Steepest 100 m",
    over35: "Above 35°",
    over40: "Above 40°",
    disclaimer: "Not a guide. Lines may be wrong. Check the avalanche bulletin and conditions before you go.",
    copyLink: "Copy link",
    linkCopied: "Link copied",
    gpxAll: "Download all (GPX)",
    nearby: "Nearby",
    legendHidden: "Selected route: faint where the terrain hides it",
    actSki: "Ski touring",
    actSnow: "Snow, ice and mixed",
    actRock: "Rock",
    start: "Start",
    descInFr: "Description in French, from Camptocamp",
    descInEn: "Description in English, from Camptocamp",
    outingsLine: "{n} outings reported on Camptocamp, the latest on {date}",
    outingsLink: "See outings",
    routesHere: "{n} routes",
    routesHereOne: "1 route",
    noRoutesHere: "No route here yet.",
    kindPeak: "Summit",
    kindSaddle: "Col",
    kindHut: "Hut",
    kindAccess: "Access point",
    condExcellent: "excellent conditions",
    condGood: "good conditions",
    condAverage: "average conditions",
    condPoor: "poor conditions",
    condAwful: "very poor conditions",
  },
  fr: {
    subtitle: "La Clusaz, Manigod et les Aravis",
    tabRoutes: "Itinéraires",
    tabMap: "Carte",
    tabSun: "Soleil",
    searchPlaceholder: "Sommet ou itinéraire",
    aspect: "Orientation",
    roseHint: "Touchez pour ne garder que ces orientations.",
    maxSteep: "Pente max sur 100 m",
    maxGrade: "Cotation ski max",
    any: "tout",
    reset: "Effacer les filtres",
    routesCount: "{n} itinéraires",
    routesCountOne: "1 itinéraire",
    noMatch: "Aucun itinéraire ne correspond. Élargissez l'orientation ou la pente.",
    base: "Fond de carte",
    relief: "Relief",
    ortho: "Photo aérienne",
    plan: "Plan IGN",
    layers: "Couches",
    slope: "Pente",
    aspectLayer: "Couleurs d'orientation",
    pistes: "Pistes et remontées",
    routes: "Itinéraires",
    summits: "Sommets, cols et refuges",
    legendPublished: "Trace publiée par la source",
    legendApprox: "Approximatif, dessiné d'après la description",
    slopeHint: "Les pentes s'affichent en zoomant. Elles sont calculées à partir du modèle de terrain.",
    date: "Date",
    shadows: "Ombres portées",
    loadingTerrain: "Chargement du relief…",
    shadowsHint: "Les ombres rendent la carte plus lente sur les ordinateurs anciens.",
    moveHintMouse: "Glisser pour tourner la vue. Maj + glisser ou clic droit pour se déplacer. Molette ou pincer pour zoomer.",
    moveHintTouch: "Un doigt pour se déplacer. Deux doigts pour zoomer, tourner et incliner.",
    faceNorth: "Orienter au nord",
    startView: "Revenir à la vue de départ",
    noRoutes: "Pas encore d'itinéraires. Lancez python\u00a0\u2011m\u00a0aravis\u00a0routes pour les ajouter.",
    osmLive: "Pistes chargées en direct depuis OpenStreetMap. Lancez python\u00a0\u2011m\u00a0aravis\u00a0osm pour les enregistrer.",
    osmFailed: "Les serveurs OpenStreetMap sont occupés : pistes et sommets non chargés. Rechargez la page dans quelques minutes.",
    gpx: "Télécharger le GPX",
    source: "Voir sur Camptocamp",
    heightGain: "Dénivelé",
    topAltitude: "Point haut",
    aspectLabel: "Orientation",
    skiGrade: "Ski",
    exposure: "Expo",
    labande: "Labande",
    approx: "Tracé approximatif dessiné d'après la description",
    fromTerrain: "Mesuré sur le relief LiDAR",
    length: "Longueur",
    steep30: "Pente max sur 30 m",
    steep100: "Pente max sur 100 m",
    over35: "Au-dessus de 35°",
    over40: "Au-dessus de 40°",
    disclaimer: "Ce n'est pas un guide. Les tracés peuvent être faux. Consultez le BRA et les conditions avant de partir.",
    copyLink: "Copier le lien",
    linkCopied: "Lien copié",
    gpxAll: "Tout télécharger (GPX)",
    nearby: "À proximité",
    legendHidden: "Itinéraire choisi : pâle là où le relief le cache",
    actSki: "Ski de randonnée",
    actSnow: "Neige, glace et mixte",
    actRock: "Rocher",
    start: "Départ",
    descInFr: "Description en français, d'après Camptocamp",
    descInEn: "Description en anglais, d'après Camptocamp",
    outingsLine: "{n} sorties publiées sur Camptocamp, la dernière le {date}",
    outingsLink: "Voir les sorties",
    routesHere: "{n} itinéraires",
    routesHereOne: "1 itinéraire",
    noRoutesHere: "Pas encore d'itinéraire ici.",
    kindPeak: "Sommet",
    kindSaddle: "Col",
    kindHut: "Refuge",
    kindAccess: "Point d'accès",
    condExcellent: "conditions excellentes",
    condGood: "bonnes conditions",
    condAverage: "conditions moyennes",
    condPoor: "mauvaises conditions",
    condAwful: "très mauvaises conditions",
  },
} as const;

export type Lang = keyof typeof STRINGS;
export type Key = keyof (typeof STRINGS)["en"];

let lang: Lang = "en";

export function initLang(): Lang {
  const fromUrl = new URLSearchParams(location.search).get("lang");
  if (fromUrl === "fr" || fromUrl === "en") lang = fromUrl;
  else if (navigator.language.toLowerCase().startsWith("fr")) lang = "fr";
  return lang;
}

export function setLang(l: Lang) {
  lang = l;
  const url = new URL(location.href);
  url.searchParams.set("lang", l);
  history.replaceState(null, "", url);
}

export const getLang = () => lang;
export const t = (k: Key): string => STRINGS[lang][k];

/** Fills every element with data-i18n="key" (text), data-i18n-placeholder="key" or data-i18n-title="key" (tooltip and label). */
export function applyStrings(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n as Key);
  });
  root.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder as Key);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle as Key);
    el.setAttribute("aria-label", el.title);
  });
  document.documentElement.lang = lang;
}
