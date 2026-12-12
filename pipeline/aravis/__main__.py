"""Command line for the data pipeline (install once with `pip install -e pipeline`), then:

    python -m aravis osm                 # pistes, lifts, summits from OpenStreetMap
    python -m aravis routes              # ski-touring routes from Camptocamp
    python -m aravis terrain-fast        # terrain for analysis from Mapterhorn tiles (fast, about 300 MB)
    python -m aravis lidar-list          # how many LiDAR tiles cover the area
    python -m aravis lidar-download      # download them (1 m; add --res 0.5 for native resolution)
    python -m aravis terrain             # mosaic + slope + aspect rasters
    python -m aravis metrics             # per-route numbers from the terrain
    python -m aravis load-db             # load everything into PostGIS for the API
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


if __name__ == "__main__":
    main()
