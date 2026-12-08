"""Approximate lines for routes that have a description but no published track.

1. Claude reads the description and returns the named landmarks in order (structured output).
2. Each landmark is matched to a known place (OpenStreetMap summits, cols, huts).
3. A least-cost path over the slope raster joins the matched places.
4. The result is a dashed line with a confidence level, written for HUMAN REVIEW before it is published.

Usage (from the repository root, after the pipeline's routes, osm and terrain steps):
    python ai/approx_lines.py --limit 5
Needs ANTHROPIC_API_KEY in .env. Content derived from Camptocamp stays CC BY-SA 3.0.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODEL = "claude-sonnet-5-5"
PROMPT = (ROOT / "ai" / "prompts" / "landmarks.md").read_text(encoding="utf-8")
PROMPT_VERSION = "landmarks-v1"

LANDMARK_TOOL = {
    "name": "record_landmarks",
    "description": "Record the ordered places a ski route passes through, as named in its description.",
    "input_schema": {
        "type": "object",
        "properties": {
            "landmarks": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "kind": {"type": "string", "enum": ["start", "lift", "col", "combe", "couloir", "summit", "ridge", "lake", "hut", "other"]},
                        "leg": {"type": "string", "enum": ["ascent", "descent"]},
                        "aspect": {"type": "string", "enum": ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]},
                        "altitude_m": {"type": "integer", "description": "only if the text states it"},
                    },
                    "required": ["name", "kind", "leg"],
                },
            },
            "uncertainty": {"type": "string"},
        },
        "required": ["landmarks"],
    },
}


def extract_landmarks(client, route: dict) -> dict:
    """Asks Claude for the landmarks of one route. `client` is an anthropic.Anthropic()."""
    text = "\n\n".join(
        f"{label}: {route[k]}" for label, k in (("Summit", "summit"), ("Route", "title"), ("Summary", "summary"), ("Description", "description")) if route.get(k)
    )
    msg = client.messages.create(
        model=MODEL,
        max_tokens=1500,
        system=PROMPT,
        tools=[LANDMARK_TOOL],
        tool_choice={"type": "tool", "name": "record_landmarks"},
        messages=[{"role": "user", "content": text}],
    )
    for block in msg.content:
        if getattr(block, "type", None) == "tool_use":
            return block.input
    raise ValueError("no landmarks returned")


def normalise(name: str) -> str:
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    name = re.sub(r"\b(le|la|les|l|du|de|des|d|pointe|tete|col|mont|combe)\b", " ", name)
    return re.sub(r"[^a-z0-9]+", " ", name).strip()


@dataclass
class Place:
    name: str
    lon: float
    lat: float
    kind: str


def match_landmarks(landmarks: list[dict], places: list[Place]) -> list[tuple[dict, Place | None]]:
    index: dict[str, Place] = {}
    for p in places:
        index.setdefault(normalise(p.name), p)
    out = []
    for lm in landmarks:
        key = normalise(lm["name"])
        hit = index.get(key) or next((p for k, p in index.items() if key and (key in k or k in key) and min(len(k), len(key)) >= 4), None)
        out.append((lm, hit))
    return out


def confidence(matches: list[tuple[dict, Place | None]]) -> str:
    n = len(matches)
    found = sum(1 for _, p in matches if p)
    if n >= 3 and found / n >= 0.8:
        return "high"
    if found >= 2 and found / n >= 0.5:
        return "medium"
    return "low"


def slope_cost(slope_deg: np.ndarray) -> np.ndarray:
    """Cost of crossing a cell: cheap below 45 degrees, expensive on cliffs, impossible on no-data."""
    cost = 1.0 + np.clip((slope_deg - 45.0) / 5.0, 0, None) ** 2
    cost[slope_deg >= 60] = 1e4  # cliffs and rock steps
    cost[~np.isfinite(slope_deg)] = np.inf
    return cost


def least_cost_path(cost: np.ndarray, start_rc: tuple[int, int], end_rc: tuple[int, int]) -> list[tuple[int, int]]:
    from skimage.graph import MCP_Geometric

    mcp = MCP_Geometric(np.where(np.isfinite(cost), cost, -1))  # negative = impassable
    mcp.find_costs([start_rc], [end_rc])
    return mcp.traceback(end_rc)


def load_places() -> list[Place]:
    fc = json.loads((ROOT / "web" / "public" / "data" / "osm.geojson").read_text(encoding="utf-8"))
    out = []
    for f in fc["features"]:
        p, g = f["properties"], f["geometry"]
        if g["type"] == "Point" and p.get("name"):
            out.append(Place(p["name"], g["coordinates"][0], g["coordinates"][1], p.get("natural") or p.get("tourism") or "other"))
    return out


def draw_line(matched: list[Place], slope_path: Path, margin_m: float = 800, step: int = 4) -> list[list[float]]:
    """Joins the matched places with least-cost paths on a decimated slope raster (step x the raster cell)."""
    import rasterio
    from pyproj import Transformer
    from rasterio.windows import from_bounds

    with rasterio.open(slope_path) as src:
        to_map = Transformer.from_crs("EPSG:4326", src.crs, always_xy=True)
        to_ll = Transformer.from_crs(src.crs, "EPSG:4326", always_xy=True)
        xy = [to_map.transform(p.lon, p.lat) for p in matched]
        xs, ys = [p[0] for p in xy], [p[1] for p in xy]
        win = from_bounds(min(xs) - margin_m, min(ys) - margin_m, max(xs) + margin_m, max(ys) + margin_m, src.transform)
        win = win.round_offsets().round_lengths()
        h, w = int(win.height) // step, int(win.width) // step
        slope = src.read(1, window=win, out_shape=(h, w), masked=True).astype("float64").filled(np.nan)
        tf = src.window_transform(win) * rasterio.Affine.scale(win.width / w, win.height / h)
    cost = slope_cost(slope)
    rcs = []
    for x, y in xy:
        c, r = (x - tf.c) / tf.a, (y - tf.f) / tf.e  # north-up raster: map -> fractional col, row
        rcs.append((int(np.clip(r, 0, h - 1)), int(np.clip(c, 0, w - 1))))
    coords: list[list[float]] = []
    for a, b in zip(rcs, rcs[1:]):
        for r, c in least_cost_path(cost, a, b):
            x, y = tf.c + (c + 0.5) * tf.a, tf.f + (r + 0.5) * tf.e
            lon, lat = to_ll.transform(x, y)
            coords.append([round(lon, 6), round(lat, 6)])
    return coords


def main() -> None:
    sys.path.insert(0, str(ROOT / "pipeline"))
    from aravis.settings import load_env

    load_env()
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=5)
    ap.add_argument("--res", type=float, default=1.0)
    args = ap.parse_args()
    if not os.environ.get("ANTHROPIC_API_KEY"):
        raise SystemExit("Put ANTHROPIC_API_KEY in .env first.")
    import anthropic

    client = anthropic.Anthropic()
    routes = json.loads((ROOT / "data" / "work" / "routes_without_line.json").read_text(encoding="utf-8"))[: args.limit]
    raw = {d["document_id"]: d for d in json.loads((ROOT / "data" / "work" / "camptocamp_routes_raw.json").read_text(encoding="utf-8"))}
    places = load_places()
    slope = ROOT / "data" / "work" / f"slope_{args.res:g}m.tif"
    features = []
    for r in routes:
        doc = raw.get(r["c2c_id"], {})
        loc = next((l for l in doc.get("locales", []) if l.get("lang") == r.get("lang")), {})
        r = {**r, "description": loc.get("description")}
        lms = extract_landmarks(client, r)
        matches = match_landmarks(lms["landmarks"], places)
        matched = [p for _, p in matches if p]
        conf = confidence(matches)
        print(f"{r['summit']} – {r['title']}: {len(matched)}/{len(matches)} landmarks matched, confidence {conf}")
        if len(matched) < 2:
            continue
        line = draw_line(matched, slope)
        props = {k: v for k, v in r.items() if k not in ("description", "point")}
        props |= {"line_type": "approximate", "confidence": conf, "review": "pending", "prompt_version": PROMPT_VERSION,
                  "landmarks": [{**lm, "matched": p.name if p else None} for lm, p in matches], "uncertainty": lms.get("uncertainty")}
        features.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": line}, "properties": props})
    out = ROOT / "data" / "work" / "approx_routes_for_review.geojson"
    out.write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Wrote {len(features)} lines to {out}. Review them in QGIS over the aerial photo before publishing.")


if __name__ == "__main__":
    main()
