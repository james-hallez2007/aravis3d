"""Ski-touring routes from the Camptocamp API v6 -> GeoJSON for the viewer and the database.

Content © camptocamp.org contributors, CC BY-SA 3.0: every route keeps its link and licence,
and anything we derive from the text must be published under CC BY-SA too.
Be polite: one request at a time, a pause between calls, a User-Agent with a contact (see .env).
"""
from __future__ import annotations

import json
import re
import time
import unicodedata

import requests
from pyproj import Transformer

from .settings import DATA_WORK, WEB_DATA, BBox, bbox, ensure_dirs, user_agent

API = "https://api.camptocamp.org"
ACTIVITIES = ("skitouring",)
PAUSE_S = 0.6
TO_WGS84 = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
TO_MERCATOR = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)

KEEP_FIELDS = (
    "ski_rating", "ski_exposition", "labande_ski_rating", "labande_global_rating", "global_rating",
    "height_diff_up", "height_diff_down", "elevation_min", "elevation_max", "orientations",
    "configuration", "route_types", "durations", "quality", "lift_access",
)


def bbox_3857(b: BBox) -> str:
    w, s = TO_MERCATOR.transform(b.west, b.south)
    e, n = TO_MERCATOR.transform(b.east, b.north)
    return f"{int(w)},{int(s)},{int(e)},{int(n)}"


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def pick_locale(locales: list[dict], prefer: str = "fr") -> dict:
    for loc in locales:
        if loc.get("lang") == prefer:
            return loc
    return locales[0] if locales else {}


def lines_wgs84(geom_detail: str | None) -> list[list[list[float]]]:
    """geom_detail is a GeoJSON string in EPSG:3857 (LineString or MultiLineString)."""
    if not geom_detail:
        return []
    g = json.loads(geom_detail)
    parts = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"] if g["type"] == "MultiLineString" else []
    out = []
    for part in parts:
        coords = [[round(c, 6) for c in TO_WGS84.transform(p[0], p[1])] for p in part]
        if len(coords) >= 2:
            out.append(coords)
    return out


def route_properties(doc: dict) -> dict:
    loc = pick_locale(doc.get("locales", []))
    rid = doc["document_id"]
    title = loc.get("title") or ""
    summit = loc.get("title_prefix") or ""
    lic = doc.get("license") or {}
    props = {
        "id": f"c2c-{rid}",
        "c2c_id": rid,
        "slug": slugify(f"{summit} {title}") or f"route-{rid}",
        "title": title,
        "summit": summit,
        "lang": loc.get("lang"),
        "summary": loc.get("summary"),
        "url": f"https://www.camptocamp.org/routes/{rid}",
        "attribution": "camptocamp.org contributors, CC BY-SA 3.0",
        "licence": lic.get("id", "CC-BY-SA-3.0"),
        "attribution_url": lic.get("attribution_url"),
        "source": "camptocamp",
        "line_type": "published",
    }
    for k in KEEP_FIELDS:
        if doc.get(k) not in (None, [], ""):
            props[k] = doc[k]
    return props


def to_features(doc: dict) -> list[dict]:
    props = route_properties(doc)
    parts = lines_wgs84((doc.get("geometry") or {}).get("geom_detail"))
    return [
        {"type": "Feature", "geometry": {"type": "LineString", "coordinates": coords}, "properties": {**props, "part": i}}
        for i, coords in enumerate(parts)
    ]


def _get(session: requests.Session, path: str, **params) -> dict:
    res = session.get(f"{API}{path}", params=params, timeout=60)
    res.raise_for_status()
    time.sleep(PAUSE_S)
    return res.json()


def list_route_ids(session: requests.Session, b: BBox) -> list[int]:
    ids: list[int] = []
    for act in ACTIVITIES:
        offset = 0
        while True:
            page = _get(session, "/routes", bbox=bbox_3857(b), act=act, limit=100, offset=offset)
            docs = page.get("documents", [])
            ids += [d["document_id"] for d in docs]
            offset += len(docs)
            print(f"  listed {offset}/{page.get('total', '?')} {act} routes")
            if not docs or offset >= page.get("total", 0):
                break
    return sorted(set(ids))


def run(limit: int | None = None) -> None:
    ensure_dirs()
    session = requests.Session()
    session.headers["User-Agent"] = user_agent()
    ids = list_route_ids(session, bbox())
    if limit:
        ids = ids[:limit]
    raw, features, without_line = [], [], []
    for n, rid in enumerate(ids, 1):
        doc = _get(session, f"/routes/{rid}", cook="fr")
        raw.append(doc)
        feats = to_features(doc)
        if feats:
            features += feats
        else:
            without_line.append(route_properties(doc) | {"point": (doc.get("geometry") or {}).get("geom")})
        if n % 20 == 0:
            print(f"  fetched {n}/{len(ids)} routes")
    (DATA_WORK / "camptocamp_routes_raw.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    (DATA_WORK / "routes_without_line.json").write_text(json.dumps(without_line, ensure_ascii=False, indent=1), encoding="utf-8")
    fc = {"type": "FeatureCollection", "attribution": "Routes © camptocamp.org contributors, CC BY-SA 3.0", "features": features}
    (WEB_DATA / "routes.geojson").write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
    print(f"Routes with a line: {len({f['properties']['id'] for f in features})}; without a line: {len(without_line)}")
    print(f"Wrote {WEB_DATA / 'routes.geojson'} and data/work/routes_without_line.json (input for the approximate-line step)")
