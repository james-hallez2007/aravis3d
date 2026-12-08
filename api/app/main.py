"""Aravis 3D API.

Run locally:  uvicorn app.main:app --reload   (from the api/ folder)
Docs:         http://localhost:8000/docs
"""
from __future__ import annotations

import json
from typing import Annotated

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from sqlalchemy import text

from .db import engine
from .gpx import routes_to_gpx

app = FastAPI(title="Aravis 3D API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET"],
    allow_headers=["*"],
)

ROUTE_COLUMNS = """
    r.id, r.slug, r.title, r.summit, r.lang, r.summary, r.ski_rating, r.ski_exposition, r.labande_ski_rating,
    r.labande_global_rating, r.global_rating, r.height_diff_up, r.elevation_min, r.elevation_max,
    r.orientations, r.line_type, r.confidence, r.metrics, r.source, r.url, r.licence, r.attribution,
    ST_AsGeoJSON(r.geom, 6)::json AS geometry
"""
ASPECTS = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"}


def _feature(row) -> dict:
    props = dict(row._mapping)
    geometry = props.pop("geometry")
    if isinstance(geometry, str):
        geometry = json.loads(geometry)
    return {"type": "Feature", "geometry": geometry, "properties": props}


@app.get("/health")
def health() -> dict:
    with engine().connect() as c:
        c.execute(text("SELECT 1"))
    return {"status": "ok"}


@app.get("/routes")
def list_routes(
    bbox: Annotated[str | None, Query(description="west,south,east,north in degrees")] = None,
    aspect: Annotated[str | None, Query(description="comma-separated, e.g. N,NE,NW")] = None,
    max_slope: Annotated[float | None, Query(ge=0, le=90, description="max of the steepest 100 m, degrees")] = None,
    q: Annotated[str | None, Query(max_length=80)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> dict:
    where, params = ["TRUE"], {"limit": limit}
    if bbox:
        try:
            w, s, e, n = (float(v) for v in bbox.split(","))
        except ValueError:
            raise HTTPException(422, "bbox must be west,south,east,north")
        where.append("r.geom && ST_MakeEnvelope(:w, :s, :e, :n, 4326)")
        params |= {"w": w, "s": s, "e": e, "n": n}
    if aspect:
        wanted = [a.strip().upper() for a in aspect.split(",") if a.strip()]
        if not set(wanted) <= ASPECTS:
            raise HTTPException(422, f"aspect must be among {sorted(ASPECTS)}")
        where.append("r.orientations && CAST(:aspects AS text[])")
        params["aspects"] = wanted
    if max_slope is not None:
        where.append("(r.metrics->>'max_slope_100m_deg')::float <= :max_slope")
        params["max_slope"] = max_slope
    if q:
        where.append("(r.title ILIKE :q OR r.summit ILIKE :q)")
        params["q"] = f"%{q}%"
    sql = f"SELECT {ROUTE_COLUMNS} FROM route r WHERE {' AND '.join(where)} ORDER BY r.summit, r.title LIMIT :limit"
    with engine().connect() as c:
        rows = c.execute(text(sql), params).fetchall()
    return {"type": "FeatureCollection", "features": [_feature(r) for r in rows]}


def _route_by_slug(slug: str):
    with engine().connect() as c:
        row = c.execute(text(f"SELECT {ROUTE_COLUMNS} FROM route r WHERE r.slug = :slug"), {"slug": slug}).fetchone()
    if not row:
        raise HTTPException(404, "route not found")
    return _feature(row)


@app.get("/routes/{slug}.gpx")
def route_gpx(slug: str) -> Response:
    f = _route_by_slug(slug)
    gpx = routes_to_gpx([{**f["properties"], "geometry": f["geometry"]}])
    return Response(gpx, media_type="application/gpx+xml", headers={"Content-Disposition": f'attachment; filename="{slug}.gpx"'})


@app.get("/routes/{slug}")
def get_route(slug: str) -> dict:
    return _route_by_slug(slug)


@app.get("/summits")
def list_summits(q: Annotated[str | None, Query(max_length=80)] = None) -> list[dict]:
    sql = "SELECT id, kind, name, slug, ele_m, ST_X(geom) AS lon, ST_Y(geom) AS lat FROM place WHERE kind = 'peak'"
    params = {}
    if q:
        sql += " AND name ILIKE :q"
        params["q"] = f"%{q}%"
    with engine().connect() as c:
        rows = c.execute(text(sql + " ORDER BY ele_m DESC NULLS LAST, name"), params).fetchall()
    return [dict(r._mapping) for r in rows]


@app.get("/summits/{slug}/routes.gpx")
def summit_routes_gpx(slug: str, radius_m: Annotated[int, Query(ge=100, le=3000)] = 800) -> Response:
    """'Download all (GPX)': every route passing within radius_m of the summit."""
    sql = f"""
        SELECT {ROUTE_COLUMNS} FROM route r
        JOIN place p ON p.slug = :slug
        WHERE ST_DWithin(r.geom::geography, p.geom::geography, :radius)
        ORDER BY r.title
    """
    with engine().connect() as c:
        rows = c.execute(text(sql), {"slug": slug, "radius": radius_m}).fetchall()
    if not rows:
        raise HTTPException(404, "no routes near this summit")
    feats = [_feature(r) for r in rows]
    gpx = routes_to_gpx([{**f["properties"], "geometry": f["geometry"]} for f in feats])
    return Response(gpx, media_type="application/gpx+xml", headers={"Content-Disposition": f'attachment; filename="{slug}-routes.gpx"'})
