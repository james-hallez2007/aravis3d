# Les Aravis 3D — notes for Claude

A 3D winter map of La Clusaz, Manigod and the Aravis (Haute-Savoie), in the spirit of
https://steep3d.com/aiguilles-crochues/?lang=en: ski-touring routes drawn on an accurate LiDAR terrain,
slope angles, aspect, sun and shadows, route cards with GPX, English and French.

## Working with the owner

- James is a beginner. Explain in plain words, one step at a time; give Terminal commands one per line,
  without backticks; say which Terminal tab (the one running the map, or a free one ending in `%`).
- Work in phases. Each phase ends with a report and **waits for James's approval** before the next one.
- Make changes incrementally, run the tests, and show results (screenshots: open the map with `?review=1`).
- Commit often with a clear message (he uses GitHub Desktop; repo `james-hallez2007/aravis3d`, **public**
  since 12 December 2026: never commit keys, `.env`, personal data or tiles; keep data licences next to the data).

## Status (December 2026)

- Phase 0 (check the starting point): done, signed off.
- Phase 1 (accurate 3D terrain): done, approved. Pre-built quantized-mesh tiles from IGN LiDAR HD,
  heights converted IGN69 -> WGS84 with RAF20, terrain is the default.
- Steep3D-style interface and smoothness work: done (top bar, left panel, right toolbar, legend, HTML labels,
  3D lines at their altitude, keyboard moves, picture quality setting).
- **Phase 2 (light and relief): delivered, waiting for James's review.** Next step: he opens
  `http://localhost:5173/?review=1`, which saves a before/after sheet (9 viewpoints) to Downloads; then write
  the Phase 2 report (changes, screenshots, tests, remaining problems) and tune colours/light on real terrain.
  As of 12 December 2026 the Phase 2 code (`web/src/winter.ts`, review mode, the 26th web test) is **not on
  GitHub**: `main` holds the Phase 1 + interface code. It should be on James's Mac; get it pushed before reviewing.
- **Do not start Phase 3 until James approves it.**

## Rules that always apply

- Keep CesiumJS 1.147, Vite, TypeScript. Do not rebuild the website, replace the framework, the 3D engine,
  or the Phase 1 terrain system.
- Never remove working features: routes, route cards, filters, summit markers, GPX downloads, EN/FR.
- Match Steep3D's features and feel, but never copy its code, text, route lines, icons or branding.
- API keys live in `.env` only; never print or commit them.
- Strava data is not usable. Camptocamp content is CC BY-SA: keep the attribution. Don't scrape
  copyrighted sites (e.g. for jumps).
- Don't download the full 12 GB LiDAR dataset; Mapterhorn tiles are used instead (same data, verified).

## Layout

```
config/area.json          area box, start view, terrain/imagery areas (test, focus = La Clusaz+Manigod, aravis)
config/place_fixes.json   summit positions corrected against LiDAR (Roche Perfia)
pipeline/aravis/          Python data pipeline (python -m aravis <command>)
  terrain_tiles.py        pre-built terrain: quantized-mesh 1.0 + octvertexnormals, geographic tiling, TMS rows
  martini.py, qmesh.py    RTIN mesh simplification; quantized-mesh encoder/decoder
  geoid.py                IGN69 -> WGS84: h = H + N (RAF20 grid in aravis/data/fr_ign_RAF20.tif)
  validate_terrain.py     tiles, seams, accuracy vs LiDAR, summits -> data/work/terrain_validation.txt
  imagery_tiles.py        Phase 1 pre-rendered relief/slope images (kept only for comparison)
  drape_osm.py            LiDAR altitudes on OSM summits, pistes, lifts
  places.py               place-fix (Roche Perfia)
  metrics.py, metrics_v2.py   route numbers; v2 = full-resolution LiDAR, written to data/work/ first, --apply to use
  mapterhorn.py           Mapterhorn Terrarium tiles (= IGN LiDAR HD in France), cache in data/raw/mapterhorn
web/                      the map (Vite + TypeScript + CesiumJS 1.147)
  src/main.ts             viewer, camera controls, UI wiring, quality, keyboard, review mode (?review=1)
  src/terrain.ts          new terrain: pre-built tiles (web/public/terrain, built.json) + browser-made elsewhere
  src/geoterrain.ts       browser-made tiles (65 grid, RAF20, normals) in the workers
  src/winter.ts           Phase 2: GPU material = winter colours, sun lighting, slope bands, aspect colours
  src/overlays.ts         routes, pistes, lifts, summit dots (3D at their altitude, + RAF20)
  src/labels.ts           HTML name tags (summits with altitude, routes with leader lines)
  src/layers.ts           imagery: Phase 1 relief, IGN ortho, Plan IGN, computed slope/aspect (Phase 1 compare)
  src/geoid.ts            RAF20 in the browser (src/geoid-raf20.json)
  public/terrain/, public/imagery/   generated tiles (not in git, hundreds of MB)
  public/data/            osm.geojson, routes.geojson (committed)
```

## Commands

```
source .venv/bin/activate                      # in the project folder
python -m aravis build --area focus            # terrain tiles (areas: test, focus, aravis)
python -m aravis validate-terrain              # report in data/work/terrain_validation.txt
python -m aravis drape-osm                     # after every `osm` rebuild
python -m aravis place-fix [--apply]
python -m aravis metrics-v2 [--apply]          # not applied yet: compare first (data/work/route_metrics_comparison.txt)
cd web && npm run dev                          # map at http://localhost:5173/
cd web && npm test && npx tsc --noEmit -p .    # 26 web tests
python -m pytest -q                            # 50 pipeline/AI tests (4 database tests skip without PostGIS)
```

URL options: `?terrain=classic` (old terrain), `?view=la-clusaz|manigod|balme|etale|beauregard|borderan|pointe-percee|roche-perfia|aravis`,
`?fps=1` (frame rate + load timing), `?quality=high|balanced`, `?review=1` (before/after sheet), `?lang=fr`.

## Facts worth keeping

- Mapterhorn z17 = IGN LiDAR HD 0.5 m MNT (bias 0.00 m, RMS 0.01 m over 36,673 points). Heights are IGN69.
- RAF20: N = 51.0065 m at La Clusaz, about 50 to 52 m across the Aravis box; matches PROJ to < 1e-6 m.
- Terrain tiles: 129-sample grid, error budget 0.5 x Cesium's level error, source zoom = level - 1.
  layer.json lists built tiles plus all ancestors (Cesium's TileAvailability needs level 0);
  built.json lists only the tiles that exist. Same-level edges are made identical (two-pass edge forcing);
  about 2% of edges still differ on real data (cause not yet found; the report prints examples).
- Test area: 2,380 tiles in 6 s on James's Mac; L17 accuracy RMS 0.17 m vs LiDAR.
- Phase 2 look: `scene.globe.material` from src/winter.ts lights with the sun (czm_lightDirectionEC,
  sun height passed as a uniform), Cesium's own globe lighting is off except for Plan IGN.
- Known gaps: forests not shown (no data yet: IGN BD Forêt or a LiDAR canopy model could add them);
  slight shading change when finer tiles arrive; Phase 1 relief images to remove once Phase 2 is approved.
