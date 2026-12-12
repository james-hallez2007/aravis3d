// Everything the viewer needs to know about the area and the data services.
import area from "../../config/area.json";

export const AREA = area;

/** Mapterhorn open terrain tiles: Terrarium-encoded WebP, 512 px, zoom 0-17. Includes IGN LiDAR HD in France. */
export const TERRAIN_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp";
export const TERRAIN_MAX_ZOOM = 17;

/** Pre-built 3D terrain (quantized-mesh with normals) written by `python -m aravis terrain-tiles`. */
export const TERRAIN_TILES_URL = `${import.meta.env.BASE_URL}terrain/`;
/** Pre-rendered map images (winter relief, slope bands) written by `python -m aravis imagery-tiles`. */
export const IMAGERY_URL = `${import.meta.env.BASE_URL}imagery/`;

/** IGN Géoplateforme WMTS (no key needed for these layers). */
export const IGN_WMTS_URL = "https://data.geopf.fr/wmts";

/** Data files written by the pipeline (see pipeline/README.md). Missing files are skipped. */
export const DATA_URLS = {
  osm: "/data/osm.geojson",
  routes: "/data/routes.geojson",
};

/**
 * Public Overpass servers, tried in order, used only when /data/osm.geojson has not been built yet.
 * The main server (overpass-api.de) is often busy, so free community mirrors come first.
 */
export const OVERPASS_URLS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://ovp.dresel.systems/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://maps.vk.com/osm/tools/overpass/api/interpreter",
];

export const CREDITS = {
  terrain: "Terrain: Mapterhorn (Copernicus, IGN LiDAR HD and others)",
  ign: "© IGN – Licence Ouverte 2.0",
  osm: "© OpenStreetMap contributors (ODbL)",
  c2c: "Routes © camptocamp.org contributors (CC BY-SA 3.0)",
};
