// English and French interface text. Add a key to both languages.
const STRINGS = {
  en: {
    subtitle: "La Clusaz · Manigod · Aravis",
    layers: "Layers",
    base: "Base map",
    relief: "Relief",
    ortho: "Aerial photo",
    plan: "Plan IGN",
    slope: "Slope angle",
    aspect: "Aspect",
    pistes: "Pistes and lifts",
    routes: "Routes",
    summits: "Summits and huts",
    sun: "Sun and shadows",
    date: "Date",
    time: "Time",
    shadows: "Cast shadows",
    loadingTerrain: "Loading terrain…",
    noRoutes: "No routes yet: run the Camptocamp step of the pipeline to add them.",
    osmLive: "Pistes loaded live from OpenStreetMap. Run the pipeline to save them locally.",
    osmFailed: "OpenStreetMap servers are busy: pistes and summits did not load. Reload the page in a few minutes.",
    close: "Close",
    gpx: "Download GPX",
    source: "Source",
    heightGain: "Height gain",
    topAltitude: "Top",
    aspectLabel: "Aspect",
    skiGrade: "Ski grade",
    exposure: "Exposure",
    labande: "Labande",
    approx: "Approximate line drawn from the description",
    disclaimer: "Not a guide. Lines may be wrong. Check the avalanche bulletin and conditions before you go.",
    slopeHint: "Shown when zoomed in. Computed from the terrain model.",
    legendPublished: "Track published at the source",
    legendApprox: "Approximate, drawn from the description",
    fromTerrain: "From the LiDAR terrain",
    length: "Length",
    steep30: "Steepest 30 m",
    steep100: "Steepest 100 m",
    over35: "Above 35°",
    over40: "Above 40°",
  },
  fr: {
    subtitle: "La Clusaz · Manigod · Aravis",
    layers: "Couches",
    base: "Fond de carte",
    relief: "Relief",
    ortho: "Photo aérienne",
    plan: "Plan IGN",
    slope: "Pente",
    aspect: "Orientation",
    pistes: "Pistes et remontées",
    routes: "Itinéraires",
    summits: "Sommets et refuges",
    sun: "Soleil et ombres",
    date: "Date",
    time: "Heure",
    shadows: "Ombres portées",
    loadingTerrain: "Chargement du relief…",
    noRoutes: "Pas encore d'itinéraires : lancez l'étape Camptocamp du pipeline pour les ajouter.",
    osmLive: "Pistes chargées en direct depuis OpenStreetMap. Lancez le pipeline pour les enregistrer.",
    osmFailed: "Les serveurs OpenStreetMap sont occupés : pistes et sommets non chargés. Rechargez la page dans quelques minutes.",
    close: "Fermer",
    gpx: "Télécharger le GPX",
    source: "Source",
    heightGain: "Dénivelé",
    topAltitude: "Point haut",
    aspectLabel: "Orientation",
    skiGrade: "Cotation ski",
    exposure: "Exposition",
    labande: "Labande",
    approx: "Tracé approximatif dessiné d'après la description",
    disclaimer: "Ce n'est pas un guide. Les tracés peuvent être faux. Consultez le BRA et les conditions avant de partir.",
    slopeHint: "Visible en zoomant. Calculé à partir du modèle de terrain.",
    legendPublished: "Trace publiée par la source",
    legendApprox: "Approximatif, dessiné d'après la description",
    fromTerrain: "D'après le relief LiDAR",
    length: "Longueur",
    steep30: "30 m les plus raides",
    steep100: "100 m les plus raides",
    over35: "Au-dessus de 35°",
    over40: "Au-dessus de 40°",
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

/** Fills every element that has data-i18n="key". */
export function applyStrings(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n as Key);
  });
  document.documentElement.lang = lang;
}
