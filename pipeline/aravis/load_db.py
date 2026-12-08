"""Loads the pipeline's GeoJSON files into PostGIS (tables from api/sql/schema.sql)."""
from __future__ import annotations

import json
import os
from collections import defaultdict

from sqlalchemy import create_engine, text

from .camptocamp import slugify
from .settings import WEB_DATA, load_env

ROUTE_FIELDS = (
    "slug", "title", "summit", "lang", "summary", "ski_rating", "ski_exposition", "labande_ski_rating",
    "labande_global_rating", "global_rating", "height_diff_up", "elevation_min", "elevation_max",
    "line_type", "confidence", "source", "url", "licence", "attribution",
)


def group_routes(fc: dict) -> list[dict]:
    """Route parts with the same id become one MultiLineString row."""
    parts: dict[str, list] = defaultdict(list)
    props: dict[str, dict] = {}
    for f in fc.get("features", []):
        p = f["properties"]
        parts[p["id"]].append(f["geometry"]["coordinates"])
        props.setdefault(p["id"], p)
    rows, slugs = [], set()
    for rid, p in props.items():
        row = {k: p.get(k) for k in ROUTE_FIELDS}
        row["id"] = rid
        slug = row["slug"] or slugify(row["title"] or rid)
        if slug in slugs:
            slug = f"{slug}-{rid}"
        slugs.add(slug)
        row["slug"] = slug
        row["licence"] = row["licence"] or "unknown"
        row["attribution"] = row["attribution"] or p.get("source", "unknown")
        orient = p.get("orientations")
        row["orientations"] = orient if isinstance(orient, list) else ([orient] if orient else None)
        row["metrics"] = json.dumps(p["metrics"]) if p.get("metrics") else None
        row["geom"] = json.dumps({"type": "MultiLineString", "coordinates": parts[rid]})
        rows.append(row)
    return rows


def place_rows(fc: dict) -> list[dict]:
    rows, seen = [], set()
    for f in fc.get("features", []):
        p, g = f["properties"], f["geometry"]
        kind = "peak" if p.get("natural") == "peak" else "saddle" if p.get("natural") == "saddle" else "hut" if p.get("tourism") == "alpine_hut" else None
        if g["type"] != "Point" or not kind or not p.get("name"):
            continue
        slug = slugify(p["name"])
        while slug in seen:
            slug += "-2"
        seen.add(slug)
        try:
            ele = int(float(str(p.get("ele", "")).replace(",", ".").split()[0])) if p.get("ele") else None
        except ValueError:
            ele = None
        rows.append({
            "id": f"osm-{p['osm_id']}", "kind": kind, "name": p["name"], "slug": slug, "ele_m": ele,
            "source": "openstreetmap", "licence": "ODbL-1.0", "lon": g["coordinates"][0], "lat": g["coordinates"][1],
        })
    return rows


def run(database_url: str | None = None) -> None:
    load_env()
    url = database_url or os.environ.get("DATABASE_URL", "postgresql+psycopg://aravis:aravis@localhost:5432/aravis")
    eng = create_engine(url)
    routes_path, osm_path = WEB_DATA / "routes.geojson", WEB_DATA / "osm.geojson"
    with eng.begin() as c:
        if osm_path.exists():
            places = place_rows(json.loads(osm_path.read_text(encoding="utf-8")))
            c.execute(text("DELETE FROM place WHERE source = 'openstreetmap'"))
            if places:
                c.execute(text("""INSERT INTO place (id, kind, name, slug, ele_m, source, licence, geom)
                    VALUES (:id, :kind, :name, :slug, :ele_m, :source, :licence, ST_SetSRID(ST_MakePoint(:lon, :lat), 4326))"""), places)
            print(f"Loaded {len(places)} places")
        if routes_path.exists():
            routes = group_routes(json.loads(routes_path.read_text(encoding="utf-8")))
            cols = ("id", *ROUTE_FIELDS, "orientations", "metrics")
            if routes:
                c.execute(text(f"""INSERT INTO route ({', '.join(cols)}, geom)
                    VALUES ({', '.join(':' + k for k in cols[:-1])}, CAST(:metrics AS jsonb), ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326)))
                    ON CONFLICT (id) DO UPDATE SET {', '.join(f'{k} = EXCLUDED.{k}' for k in cols[1:])}, geom = EXCLUDED.geom, updated_at = now()"""),
                    routes)
            print(f"Loaded {len(routes)} routes")
