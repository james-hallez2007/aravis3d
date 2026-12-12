# Aravis 3D

A 3D winter map of La Clusaz, Manigod and the Aravis: real terrain from IGN LiDAR HD, slope-angle bands, sun and shadows by time of day, pistes and lifts, and ski-touring routes with GPX downloads. English and French.

The plan behind it lives in the Claude doc "Steep3D-style 3D ski map for La Clusaz & Manigod — build plan".

> Not a guide. Lines can be wrong. Always read the avalanche bulletin (BRA, Aravis massif) and check conditions before you go.

---

## What you need on your computer

| Tool | Why | Get it |
| --- | --- | --- |
| Node.js 22 (LTS) | runs the 3D viewer | https://nodejs.org |
| Python 3.11 or newer | runs the data pipeline and the API | https://www.python.org |
| Docker Desktop | runs the database (PostGIS) and the API | https://www.docker.com/products/docker-desktop |
| Git | keeps the history of your changes | https://git-scm.com |
| QGIS (optional) | lets you look at the data and review lines | https://qgis.org |

Open a terminal in this folder for every command below.

---

## Milestone 1 — see the Aravis in 3D (10 minutes, no data download)

```bash
cd web
npm install
npm run dev
```

Open http://localhost:5173. You get:

- the real terrain (Mapterhorn tiles, which include IGN LiDAR HD) with a pale relief shading,
- slope bands 30–35°, 35–40°, 40–45°, over 45° (zoom in; computed in your browser from the terrain, in background workers so the page stays smooth),
- aspect, IGN aerial photo and Plan IGN,
- a date and time slider that moves the sun, and terrain shadows you can turn on in the Sun tab,
- pistes and lifts, and every summit, pass, hut and village as a small dot: only the main summits carry a name, hover a dot for its name and click it for its card.

Moving around with a mouse or trackpad: drag to turn the view around a point (side to side) and tilt it (up and down), Shift + drag or right-drag to move, scroll or pinch to zoom. Keyboard: arrows or W A S D move over the ground, Q and E turn, R and F go up and down. The compass button turns the view back to north; the house button returns to the start view. On a phone: one finger moves, two fingers zoom, turn and tilt.

Picture quality (Layers button): "high" draws every screen pixel (2 per point on a Retina screen) with finer terrain and images; "balanced" is lighter. The map starts in high and switches to balanced by itself, once, if frames get slow while moving.

The map only draws a new picture when something changes, so it uses almost no battery when you leave it open.

Tip: in the browser console, `viewer` is the Cesium viewer, handy for experiments.

---

## Milestone 2 — real routes and saved map data

```bash
# one-time setup
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -e "pipeline[dev]" -r api/requirements.txt
cp .env.example .env               # Windows: copy .env.example .env
```

Edit `.env` and put your e-mail in `CAMPTOCAMP_USER_AGENT` (Camptocamp asks API users to identify themselves).

```bash
python -m aravis osm                  # pistes, lifts, summits -> web/public/data/osm.geojson
python -m aravis routes --limit 30    # 30 ski-touring routes from Camptocamp to start with
python -m aravis routes               # then all of them (a few minutes; it pauses between calls on purpose)
python -m aravis routes --activities skitouring,snow_ice_mixed,mountain_climbing   # also couloirs, ice and mixed, rock
```

Each route keeps a short description (French and English when Camptocamp has them), its start point and its recent
outings. After fetching routes again, run `python -m aravis metrics --res 2` again: it adds the terrain figures and the
heights that let the map draw routes faintly where a ridge hides them.

Shareable links: `http://localhost:5173/?route=<slug>` opens a route, `?summit=<slug>` a summit page
(its routes, nearby places and "Download all (GPX)"), `&lang=fr` switches to French.

Reload the viewer: routes appear in blue, and clicking one opens its card with grades and a GPX button. Routes that only have a text description are listed in `data/work/routes_without_line.json` for Milestone 5.

---

## Milestone 3 — terrain for analysis

The viewer already shows LiDAR terrain through Mapterhorn. Your own copy is for numbers: route steepness, aspect mix, cliff detection.

**Fast way (recommended): the same Mapterhorn tiles the map uses**, about 1,000 files and 300 MB, ground pixels of about 1.7 m:

```bash
python -m aravis terrain-fast        # download + mosaic + reproject to Lambert-93 at 2 m
python -m aravis terrain --res 2     # slope + aspect rasters in data/work/
python -m aravis metrics --res 2     # adds length, max slope over 30 m and 100 m... to each route
```

**Native IGN way (slow): IGN's on-demand WMS-R service**, about 1 minute or more per tile, so plan a night for the 812 tiles:

```bash
python -m aravis lidar-list
python -m aravis lidar-download --limit 4      # try 4 tiles first
caffeinate -i python -m aravis lidar-download  # all of them at 1 m (about 3 GB); --res 0.5 for native
python -m aravis terrain
python -m aravis metrics
```

Open the files in `data/work/` in QGIS to look at them. Aspect rasters are in Lambert-93 grid directions (about 2.5° from true north in the Aravis); the route metrics correct for it.

---

## Milestone 3b — accurate 3D terrain (pre-built LiDAR HD tiles)

The map can show pre-built terrain tiles instead of building every tile in the browser: sharper, lit by the
sun from real surface normals, and much lighter for the browser. Build a small test area first:

```bash
python -m aravis geoid                       # the IGN69 -> WGS84 height conversion (RAF20), checked against PROJ
python -m aravis terrain-tiles --area test   # about 330 Mapterhorn tiles to download, 2,380 terrain tiles
python -m aravis validate-terrain            # tiles, seams, accuracy, summits -> data/work/terrain_validation.txt
```

Then open the map with `?terrain=new` (for example http://localhost:5173/?terrain=new&view=borderan&fps=1).
`?terrain=classic` is the previous terrain (the new one is now the default).
`?view=` takes `la-clusaz`, `manigod`, `balme`, `etale`, `beauregard`, `borderan`, `pointe-percee`, `roche-perfia`
or `aravis`; `?fps=1` shows the frame rate and how long the view took to load.

When the test area looks right: `--area focus` (La Clusaz and Manigod, about 1,200 downloads and 11,500 tiles),
then `--area aravis` (the whole box at lower detail, about 2,250 downloads and 21,800 tiles). The areas and the
level of detail are in `config/area.json` under `terrain_tiles`. The tiles go to `web/public/terrain/` (not in git).

**For a smooth map, also pre-render the map images and put altitudes on the map data:**

```bash
python -m aravis drape-osm                   # LiDAR altitudes on summits, pistes and lifts (once, and after each `osm`)
python -m aravis build --area focus          # terrain tiles + map images (winter relief, slope bands) in one go
```

`imagery-tiles --area <name>` makes only the images (into `web/public/imagery/`). With them, the browser no
longer computes anything where the areas are built: it only displays tiles, which is what keeps zooming smooth.

How it works:
- **Heights**: Mapterhorn tiles, which in France carry IGN LiDAR HD (checked in Phase 0: same as IGN's 0.5 m
  MNT within 0.01 m). Cesium needs heights above the WGS84 ellipsoid, not above sea level, so every sample gets
  `ellipsoid height = IGN69 altitude + N`, with N from IGN's RAF20 grid (`pipeline/aravis/data/fr_ign_RAF20.tif`,
  51.0 m at La Clusaz, 50 to 52 m across the Aravis). The viewer uses the same grid (`web/src/geoid-raf20.json`).
- **Tiles**: Cesium quantized-mesh 1.0 with vertex normals, geographic tiling. Each tile samples a 129 x 129 grid
  and keeps only the triangles needed to stay within half of Cesium's error budget for that level; level 17
  tiles are about 106 m x 153 m with vertices down to 0.8 m apart. Neighbouring tiles share identical edge
  vertices, so they meet without cracks.
- **Outside the built areas** the map makes tiles in the background workers from Mapterhorn, with the same
  height reference and normals.

Two more checks before the route data is changed:

```bash
python -m aravis place-fix                   # summit positions against LiDAR HD (Roche Perfia); --apply to save
python -m aravis metrics-v2                  # route numbers from 0.8 m LiDAR HD -> data/work/, with a comparison
python -m aravis metrics-v2 --apply          # only after reading data/work/route_metrics_comparison.txt
```

---

## Milestone 4 — database and API

```bash
docker compose up -d                 # PostGIS on port 5432 + the API on port 8000
python -m aravis load-db             # loads routes and summits into the database
```

Open http://localhost:8000/docs to try the API: `/routes?aspect=N,NE&max_slope=40`, `/routes/{slug}.gpx`, `/summits/{slug}/routes.gpx` ("download all").

---

## Milestone 5 — gen AI: approximate lines from route descriptions

Put your Anthropic API key in `.env` (`ANTHROPIC_API_KEY=...`), then:

```bash
python ai/approx_lines.py --limit 5
```

Claude reads each description and lists the places it names; the script matches them to known summits and cols and draws a least-cost path over the slope raster. The output, `data/work/approx_routes_for_review.geojson`, is for **review in QGIS over the aerial photo** before anything is published. Lines stay dashed on the map with a confidence level.

---

## Tests

```bash
cd web && npm test && cd ..           # terrain maths, GPX, time zones, RAF20, terrain tiles
python -m pytest                      # pipeline, AI helpers and GPX (API database tests are skipped)
```

To run the API database tests too, with Docker running:

```bash
docker compose exec db createdb -U aravis aravis_test
docker compose exec -T db psql -U aravis aravis_test < api/sql/schema.sql
TEST_DATABASE_URL=postgresql+psycopg://aravis:aravis@localhost:5432/aravis_test python -m pytest
```

---

## Project map

```
config/area.json        the area box, start view and slope bands (shared by everything)
web/                    3D viewer: Vite + TypeScript + CesiumJS
  src/analysis.ts       slope, aspect and hillshade maths (tested)
  src/paint.ts          turns slope and aspect into the coloured layers (tested)
  src/terrarium.ts      loads and decodes the Mapterhorn terrain tiles
  src/tile.worker.ts    background worker: downloads tiles, decodes heights, paints layers
  src/tiles.ts          sends tile jobs to the workers
  src/layers.ts         3D terrain (classic), computed layers, IGN layers
  src/terrain.ts        the new 3D terrain: pre-built tiles + browser-made tiles elsewhere
  src/geoterrain.ts     browser-made terrain tiles (geographic grid, RAF20, normals)
  src/geoid.ts          IGN69 -> WGS84 heights (RAF20 grid in src/geoid-raf20.json)
  src/labels.ts         names on the map as sharp HTML tags (summits, routes with a leader line)
  src/overlays.ts       pistes, lifts, summits, routes
  src/main.ts           the viewer and its controls
pipeline/aravis/        data pipeline (python -m aravis ...)
  osm.py                OpenStreetMap via Overpass
  camptocamp.py         Camptocamp API v6
  lidar.py              IGN LiDAR HD tiles (WMS-R download)
  terrain.py            mosaic, slope, aspect (block by block)
  metrics.py            per-route numbers
  metrics_v2.py         per-route numbers from full-resolution LiDAR HD, compared before use
  geoid.py              IGN69 -> WGS84 heights with IGN RAF20 (grid in aravis/data/)
  martini.py            mesh simplification for terrain tiles (RTIN)
  qmesh.py              Cesium quantized-mesh encoder and decoder
  terrain_tiles.py      pre-built 3D terrain tiles
  validate_terrain.py   checks of the tiles, seams, accuracy and summits
  places.py             summit positions checked against LiDAR HD
  imagery_tiles.py      pre-rendered winter relief and slope-band images
  drape_osm.py          LiDAR altitudes on OpenStreetMap summits, pistes and lifts
  load_db.py            GeoJSON -> PostGIS
api/                    FastAPI + PostGIS (schema in api/sql/schema.sql)
ai/                     gen-AI scripts, prompts and tests
data/                   downloads and intermediate files (not in git)
```

---

## Data and credits

Show these on the site (the viewer's credit line already does for the layers it uses):

- Terrain: Mapterhorn (Copernicus DEM, IGN LiDAR HD and others) — see https://mapterhorn.com/attribution
- IGN LiDAR HD, BD ORTHO, Plan IGN, RAF20 height grid — © IGN, Licence Ouverte / Etalab 2.0 (RAF20 file converted by the PROJ project)
- Pistes, lifts, summits — © OpenStreetMap contributors, ODbL
- Routes — © camptocamp.org contributors, CC BY-SA 3.0 (text we derive from them must stay CC BY-SA)

Strava data is not used: its API terms forbid showing other users' activities and feeding them to AI.

## Troubleshooting

- **The map stays black**: open the browser console (F12). A red error about `tiles.mapterhorn.com` means a network or firewall problem.
- **The map feels slow**: build the area you look at (`python -m aravis build --area focus`) and run `python -m aravis drape-osm`; turn off "Sunlight and shadows" and the aspect colours; close other heavy tabs. Chrome and Safari both work; Chrome is usually smoother for 3D.
- **`pip install` fails on rasterio**: update pip (`python -m pip install -U pip`) and use Python 3.11–3.13, which have ready-made wheels.
- **Port already in use**: something else uses 5173, 5432 or 8000; stop it or change the port in `web/vite.config.ts` / `docker-compose.yml`.
