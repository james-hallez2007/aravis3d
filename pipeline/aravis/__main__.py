"""Command line for the data pipeline (install once with `pip install -e pipeline`), then:

    python -m aravis osm                 # pistes, lifts, summits from OpenStreetMap
    python -m aravis routes              # ski-touring routes from Camptocamp
    python -m aravis terrain-fast        # terrain for analysis from Mapterhorn tiles (fast, about 300 MB)
    python -m aravis lidar-list          # how many LiDAR tiles cover the area
    python -m aravis lidar-download      # download them (1 m; add --res 0.5 for native resolution)
    python -m aravis terrain             # mosaic + slope + aspect rasters
    python -m aravis metrics             # per-route numbers from the terrain
    python -m aravis load-db             # load everything into PostGIS for the API

Improved 3D terrain (Phase 1):
    python -m aravis geoid               # check the IGN69 -> WGS84 height conversion (RAF20) against PROJ
    python -m aravis terrain-tiles --area test     # pre-built LiDAR HD terrain tiles (then focus, aravis)
    python -m aravis validate-terrain    # check the tiles, seams, accuracy and summits; writes a report
    python -m aravis place-fix           # check summit positions against LiDAR HD (--apply to save)
    python -m aravis metrics-v2          # route metrics from full-resolution LiDAR HD (--apply to use them)
    python -m aravis imagery-tiles --area test     # pre-rendered winter relief and slope bands
    python -m aravis drape-osm           # LiDAR altitudes on summits, pistes and lifts (smoother map)
    python -m aravis build --area focus  # terrain tiles + map images for an area, in one go
"""
from __future__ import annotations

import argparse


def main() -> None:
    p = argparse.ArgumentParser(prog="python -m aravis", description="Aravis 3D data pipeline")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("osm", help="pistes, lifts, summits and huts from OpenStreetMap")
    r = sub.add_parser("routes", help="ski-touring routes from Camptocamp")
    r.add_argument("--limit", type=int, help="only the first N routes (for a quick test)")
    r.add_argument("--activities", default="skitouring",
                   help="comma-separated Camptocamp activities, e.g. skitouring,snow_ice_mixed,mountain_climbing")
    f = sub.add_parser("terrain-fast", help="terrain for analysis from Mapterhorn tiles (fast)")
    f.add_argument("--zoom", type=int, default=15, choices=[13, 14, 15, 16])
    f.add_argument("--res", type=float, default=2.0, choices=[1.0, 2.0, 5.0])
    sub.add_parser("lidar-list", help="list the LiDAR HD tiles covering the area")
    d = sub.add_parser("lidar-download", help="download LiDAR HD terrain tiles from IGN")
    d.add_argument("--res", type=float, default=1.0, choices=[0.5, 1.0, 2.0])
    d.add_argument("--limit", type=int, help="only the first N tiles (for a quick test)")
    t = sub.add_parser("terrain", help="mosaic, slope and aspect rasters")
    t.add_argument("--res", type=float, default=1.0, choices=[0.5, 1.0, 2.0, 5.0])
    m = sub.add_parser("metrics", help="per-route terrain numbers")
    m.add_argument("--res", type=float, default=1.0, choices=[0.5, 1.0, 2.0, 5.0])
    sub.add_parser("load-db", help="load routes and OSM points into PostGIS")
    g = sub.add_parser("geoid", help="check the IGN69 -> WGS84 height conversion (RAF20)")
    g.add_argument("--export", action="store_true", help="rewrite web/src/geoid-raf20.json")
    tt_ = sub.add_parser("terrain-tiles", help="pre-built 3D terrain tiles from LiDAR HD")
    tt_.add_argument("--area", default="test", help="an area of config/area.json > terrain_tiles: test, focus or aravis")
    tt_.add_argument("--workers", type=int, help="processes to use (default: all cores but one, at most 8)")
    tt_.add_argument("--force", action="store_true", help="rebuild tiles that already exist")
    sub.add_parser("validate-terrain", help="check the pre-built terrain tiles and write a report")
    pf = sub.add_parser("place-fix", help="check summit positions against LiDAR HD")
    pf.add_argument("--apply", action="store_true", help="save the fixes and update osm.geojson")
    m2 = sub.add_parser("metrics-v2", help="route metrics from full-resolution LiDAR HD")
    m2.add_argument("--zoom", type=int, default=16, choices=[15, 16, 17], help="Mapterhorn zoom (16 = 0.83 m pixels)")
    m2.add_argument("--apply", action="store_true", help="replace routes.geojson with the checked new version")
    it = sub.add_parser("imagery-tiles", help="pre-rendered winter relief and slope bands")
    it.add_argument("--area", default="test")
    it.add_argument("--workers", type=int)
    it.add_argument("--force", action="store_true", help="redo images that already exist")
    sub.add_parser("drape-osm", help="LiDAR altitudes on summits, pistes and lifts")
    bu = sub.add_parser("build", help="terrain tiles + map images for an area")
    bu.add_argument("--area", default="test")
    bu.add_argument("--workers", type=int)
    args = p.parse_args()

    if args.cmd == "osm":
        from aravis import osm
        osm.run()
    elif args.cmd == "routes":
        from aravis import camptocamp
        camptocamp.run(limit=args.limit, activities=tuple(a.strip() for a in args.activities.split(",") if a.strip()))
    elif args.cmd == "terrain-fast":
        from aravis import mapterhorn
        mapterhorn.run(zoom=args.zoom, res_m=args.res)
    elif args.cmd == "lidar-list":
        from aravis import lidar
        lidar.list_tiles()
    elif args.cmd == "lidar-download":
        from aravis import lidar
        lidar.download(resolution=args.res, limit=args.limit)
    elif args.cmd == "terrain":
        from aravis import terrain
        terrain.run(resolution=args.res)
    elif args.cmd == "metrics":
        from aravis import metrics
        metrics.run(resolution=args.res)
    elif args.cmd == "load-db":
        from aravis import load_db
        load_db.run()
    elif args.cmd == "geoid":
        from aravis import geoid
        geoid.report(export=args.export)
    elif args.cmd == "terrain-tiles":
        from aravis import terrain_tiles
        terrain_tiles.run(args.area, workers=args.workers, force=args.force)
    elif args.cmd == "validate-terrain":
        from aravis import validate_terrain
        validate_terrain.run()
    elif args.cmd == "place-fix":
        from aravis import places
        places.run(apply=args.apply)
    elif args.cmd == "imagery-tiles":
        from aravis import imagery_tiles
        imagery_tiles.run(args.area, workers=args.workers, force=args.force)
    elif args.cmd == "drape-osm":
        from aravis import drape_osm
        drape_osm.run()
    elif args.cmd == "build":
        from aravis import imagery_tiles, terrain_tiles
        terrain_tiles.run(args.area, workers=args.workers)
        imagery_tiles.run(args.area, workers=args.workers)
    elif args.cmd == "metrics-v2":
        from aravis import metrics_v2
        metrics_v2.run(zoom=args.zoom, apply=args.apply)


if __name__ == "__main__":
    main()
