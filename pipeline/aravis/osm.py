"""Pistes, lifts, summits, huts and cliffs from OpenStreetMap (Overpass API) -> GeoJSON.

Data © OpenStreetMap contributors, ODbL. Keep the query in sync with web/src/geo.ts.
"""
from __future__ import annotations

import json

import requests

from .settings import WEB_DATA, BBox, bbox, ensure_dirs, user_agent

OVERPASS_URLS = (  # tried in order; the main server is often busy
    "https://overpass.private.coffee/api/interpreter",
    "https://ovp.dresel.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://maps.vk.com/osm/tools/overpass/api/interpreter",
)
AREA_TAGS = ("area", "landuse")


def overpass_query(b: BBox) -> str:
    bb = f"{b.south},{b.west},{b.north},{b.east}"
    return f"""[out:json][timeout:90];
(
  way["piste:type"]({bb});
  way["aerialway"]({bb});
  node["natural"~"^(peak|saddle)$"]({bb});
  node["tourism"="alpine_hut"]({bb});
  way["natural"="cliff"]({bb});
  node["aerialway"="station"]({bb});
  node["place"~"^(village|hamlet)$"]({bb});
);
out geom;"""


def _is_area(tags: dict) -> bool:
    return tags.get("area") == "yes" or tags.get("piste:type") == "snow_park" or "landuse" in tags


def to_geojson(answer: dict) -> dict:
    features = []
    for el in answer.get("elements", []):
        tags = el.get("tags", {})
        props = {"osm_id": f"{el['type']}/{el['id']}", **tags}
        if el["type"] == "node" and "lon" in el:
            features.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [el["lon"], el["lat"]]}, "properties": props})
        elif el["type"] == "way" and len(el.get("geometry", [])) >= 2:
            coords = [[p["lon"], p["lat"]] for p in el["geometry"]]
            closed = len(coords) >= 4 and coords[0] == coords[-1]
            geom = {"type": "Polygon", "coordinates": [coords]} if closed and _is_area(tags) else {"type": "LineString", "coordinates": coords}
            features.append({"type": "Feature", "geometry": geom, "properties": props})
    return {"type": "FeatureCollection", "features": features}


def run() -> None:
    ensure_dirs()
    query = overpass_query(bbox())
    print("Querying Overpass (this can take a minute)...")
    answer = None
    for url in OVERPASS_URLS:
        try:
            res = requests.post(url, data={"data": query}, headers={"User-Agent": user_agent()}, timeout=180)
            res.raise_for_status()
            answer = res.json()
            print(f"  answered by {url}")
            break
        except (requests.RequestException, ValueError) as e:
            print(f"  {url} failed ({e}); trying the next server")
    if answer is None:
        raise SystemExit("All Overpass servers failed. Try again in a few minutes.")
    fc = to_geojson(answer)
    fc["attribution"] = "© OpenStreetMap contributors, ODbL 1.0"
    from .places import apply_fixes  # summit positions corrected against LiDAR HD (config/place_fixes.json)
    if moved := apply_fixes(fc):
        print(f"  corrected the position of {moved} summit(s) from config/place_fixes.json")
    out = WEB_DATA / "osm.geojson"
    out.write_text(json.dumps(fc, ensure_ascii=False), encoding="utf-8")
    kinds: dict[str, int] = {}
    for f in fc["features"]:
        p = f["properties"]
        k = p.get("piste:type") or p.get("aerialway") or p.get("natural") or p.get("tourism") or "other"
        kinds[k] = kinds.get(k, 0) + 1
    print(f"Wrote {len(fc['features'])} features to {out}")
    print("  " + ", ".join(f"{k}: {n}" for k, n in sorted(kinds.items(), key=lambda kv: -kv[1])))
