"""Pipeline tests on synthetic data (no network). Run: pytest pipeline/tests"""
import json
import math

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin

from aravis import camptocamp, lidar, load_db, metrics, osm, terrain
from aravis.settings import BBox


def plane(n, cell, rise_east, rise_north):
    cols = np.arange(n) * cell
    rows = np.arange(n) * cell
    return 1000 + cols[None, :] * rise_east - rows[:, None] * rise_north


# ---------- terrain ----------

def test_horn_east_facing_35_degrees():
    rise = math.tan(math.radians(35))
    s, a = terrain.horn(plane(9, 2.0, -rise, 0), 2.0)
    assert s[4, 4] == pytest.approx(35, abs=1e-3)
    assert a[4, 4] == pytest.approx(90, abs=1e-3)


def test_horn_edges_and_flat():
    rise = math.tan(math.radians(40))
    s, _ = terrain.horn(plane(6, 1.0, rise, 0), 1.0)
    assert np.allclose(s, 40, atol=1e-3)  # edges included
    s, a = terrain.horn(np.full((5, 5), 1500.0), 1.0)
    assert s.max() == 0 and np.isnan(a).all()


def test_horn_matches_viewer_convention_south_facing():
    _, a = terrain.horn(plane(7, 1.0, 0, 0.5), 1.0)  # rises to the north -> faces south
    assert a[3, 3] == pytest.approx(180, abs=1e-3)


@pytest.fixture
def synthetic_dem(tmp_path):
    """A 2 km x 2 km slope falling to the east at 30 degrees, in Lambert-93 near La Clusaz (TEST DATA)."""
    cell, n = 2.0, 1000
    x0, y0 = 960000.0, 6540000.0
    z = plane(n, cell, -math.tan(math.radians(30)), 0).astype("float32") + 1000
    tiles = tmp_path / "tiles"
    tiles.mkdir()
    half = n // 2
    for i in range(2):
        for j in range(2):
            path = tiles / f"t{i}{j}.tif"
            with rasterio.open(
                path, "w", driver="GTiff", width=half, height=half, count=1, dtype="float32", crs="EPSG:2154",
                transform=from_origin(x0 + j * half * cell, y0 - i * half * cell, cell, cell), nodata=-99999,
            ) as dst:
                dst.write(z[i * half:(i + 1) * half, j * half:(j + 1) * half], 1)
    vrt = terrain.build_vrt(tiles, tmp_path / "mnt.vrt")
    terrain.slope_aspect_rasters(vrt, tmp_path / "slope.tif", tmp_path / "aspect.tif", block=300)
    return vrt, tmp_path / "slope.tif", tmp_path / "aspect.tif", (x0, y0, cell * n)


def test_mosaic_slope_raster_is_seamless(synthetic_dem):
    _, slope, aspect, _ = synthetic_dem
    with rasterio.open(slope) as s, rasterio.open(aspect) as a:
        sl, asp = s.read(1), a.read(1)
    assert sl.shape == (1000, 1000)
    assert np.allclose(sl, 30, atol=0.01)  # no seams at tile or block borders (float32 heights: ~0.002 deg noise)
    assert np.allclose(asp, 90, atol=0.01)


def test_route_metrics_down_the_fall_line(synthetic_dem):
    vrt, slope, aspect, (x0, y0, size) = synthetic_dem
    from pyproj import Transformer
    to_ll = Transformer.from_crs("EPSG:2154", "EPSG:4326", always_xy=True)
    start = to_ll.transform(x0 + 200, y0 - 1000)
    end = to_ll.transform(x0 + 1200, y0 - 1000)
    m = metrics.route_metrics([list(start), list(end)], vrt, slope, aspect)
    assert m["length_m"] == pytest.approx(1000, abs=5)
    expected_drop = 1000 * math.tan(math.radians(30))
    assert m["gain_down_m"] == pytest.approx(expected_drop, rel=0.01)
    assert m["gain_up_m"] == 0
    assert m["max_slope_100m_deg"] == pytest.approx(30, abs=0.1)
    assert m["share_over_35_deg"] == 0
    assert m["aspect_mix"] == {"E": 1.0}


def test_densify_spacing():
    pts = metrics.densify(np.array([[0.0, 0.0], [100.0, 0.0]]), 5)
    assert len(pts) == 21 and pts[-1][0] == 100


# ---------- LiDAR tiles ----------

def test_tile_grid_and_wms_params():
    tiles = lidar.tile_grid(BBox(6.40, 45.89, 6.42, 45.90))
    assert all(x % 1000 == 0 and y % 1000 == 0 for x, y in tiles)
    assert 4 <= len(tiles) <= 9
    p = lidar.getmap_params(960000, 6540000, 0.5)
    assert p["WIDTH"] == 2000 and p["BBOX"] == "960000,6540000,961000,6541000" and p["CRS"] == "EPSG:2154"


# ---------- Camptocamp ----------

C2C_DOC = {  # shape of a real API answer (values shortened), with a made-up line
    "document_id": 1954534,
    "locales": [{"lang": "fr", "title": "Variante couloir N", "title_prefix": "Paré de Joux", "summary": None}],
    "geometry": {
        "geom": '{"type": "Point", "coordinates": [723377.69606, 5767730.680958]}',
        "geom_detail": '{"type": "MultiLineString", "coordinates": [[[722000, 5766000], [722500, 5766800]], [[722600, 5766900], [723377, 5767730]]]}',
    },
    "activities": ["skitouring"], "elevation_max": 2243, "height_diff_up": 800, "orientations": ["N"],
    "ski_rating": "5.3", "ski_exposition": "E3", "labande_ski_rating": "S5", "labande_global_rating": None,
    "license": {"id": "CC-BY-SA-3.0", "attribution_url": "https://www.camptocamp.org/routes/history/1954534/fr"},
}


def test_camptocamp_route_to_features():
    feats = camptocamp.to_features(C2C_DOC)
    assert len(feats) == 2
    p = feats[0]["properties"]
    assert p["id"] == "c2c-1954534" and p["slug"] == "pare-de-joux-variante-couloir-n"
    assert p["ski_rating"] == "5.3" and "labande_global_rating" not in p
    assert p["licence"] == "CC-BY-SA-3.0" and p["url"].endswith("/routes/1954534")
    lon, lat = feats[1]["geometry"]["coordinates"][-1]
    assert 6.4 < lon < 6.6 and 45.8 < lat < 46.1  # back in degrees, in the Aravis


def test_camptocamp_without_line():
    doc = {**C2C_DOC, "geometry": {"geom": C2C_DOC["geometry"]["geom"], "geom_detail": None}}
    assert camptocamp.to_features(doc) == []


def test_bbox_3857():
    assert camptocamp.bbox_3857(BBox(6.25, 45.77, 6.58, 46.02)).count(",") == 3


# ---------- OSM and database rows ----------

def test_osm_and_place_rows():
    fc = osm.to_geojson({"elements": [
        {"type": "node", "id": 1, "lat": 45.9, "lon": 6.47, "tags": {"natural": "peak", "name": "Tête Pelouse", "ele": "2537"}},
        {"type": "node", "id": 2, "lat": 45.9, "lon": 6.48, "tags": {"natural": "peak"}},
        {"type": "way", "id": 3, "tags": {"aerialway": "gondola"}, "geometry": [{"lat": 45.9, "lon": 6.4}, {"lat": 45.91, "lon": 6.42}]},
    ]})
    rows = load_db.place_rows(fc)
    assert len(rows) == 1 and rows[0]["slug"] == "tete-pelouse" and rows[0]["ele_m"] == 2537


def test_group_routes_merges_parts():
    rows = load_db.group_routes({"features": camptocamp.to_features(C2C_DOC)})
    assert len(rows) == 1
    geom = json.loads(rows[0]["geom"])
    assert geom["type"] == "MultiLineString" and len(geom["coordinates"]) == 2


def test_nodata_marker_and_missing_georeferencing(tmp_path):
    """A tile with -99999 holes and no location inside the file (TEST DATA)."""
    rise = math.tan(math.radians(35))
    z = plane(200, 5.0, rise, 0).astype("float32")
    z[80:120, 80:120] = -99999
    tiles = tmp_path / "tiles"
    tiles.mkdir()
    with rasterio.open(tiles / "mnt_0960_6540.tif", "w", driver="GTiff", width=200, height=200, count=1, dtype="float32") as dst:
        dst.write(z, 1)
    vrt = terrain.build_vrt(tiles, tmp_path / "m.vrt")
    with rasterio.open(vrt) as v:
        assert v.crs.to_epsg() == 2154 and v.bounds.left == 960000 and v.res == (5.0, 5.0)
    terrain.slope_aspect_rasters(vrt, tmp_path / "s.tif", tmp_path / "a.tif", block=64)
    with rasterio.open(tmp_path / "s.tif") as s_:
        sl = s_.read(1)
    assert np.isnan(sl[100, 100])  # inside the hole
    assert np.nanmax(sl) < 36  # no absurd slopes at the edge of the hole
    assert sl[10, 10] == pytest.approx(35, abs=0.01)


# ---------- Mapterhorn terrain ----------

def _encode_terrarium(h):
    from PIL import Image
    import io as _io
    v = h + 32768.0
    r = np.floor(v / 256)
    g = np.floor(v - r * 256)
    b = np.floor((v - np.floor(v)) * 256)
    buf = _io.BytesIO()
    Image.fromarray(np.stack([r, g, b], -1).astype("uint8")).save(buf, "WEBP", lossless=True)
    return buf.getvalue()


def test_terrarium_round_trip():
    from aravis import mapterhorn
    h = np.full((512, 512), 2345.5, dtype=np.float32)
    assert np.allclose(mapterhorn.decode_terrarium(_encode_terrarium(h)), 2345.5)


def test_mapterhorn_mosaic_gives_true_slopes_in_lambert93(tmp_path):
    """A 30-degree east-facing slope defined in real metres (TEST DATA) must come out at 30 degrees after
    Web Mercator -> Lambert-93: checks the scale correction that Web Mercator needs at 46 degrees north."""
    from aravis import mapterhorn
    z, lat0, lon0 = 14, 45.9, 6.4
    rise = math.tan(math.radians(30))

    def fake_get(zz, x, y):
        if zz != z:
            return None
        n = 2**zz
        cols = (x + (np.arange(512) + 0.5) / 512) / n * 360 - 180
        rows = (y + (np.arange(512) + 0.5) / 512) / n
        lats = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * rows))))
        lon, lat = np.meshgrid(cols, lats)
        east_m = (lon - lon0) * 111320 * np.cos(np.radians(lat))
        return _encode_terrarium(3000 - east_m * rise)  # falls towards the east

    b = BBox(6.39, 45.895, 6.41, 45.905)
    mosaic = mapterhorn.build_mosaic(fake_get, b, z, tmp_path / "m3857.tif", workers=2)
    out = mapterhorn.to_lambert93(mosaic, tmp_path / "mnt" / "mnt_mapterhorn_z14.tif", 5.0, block=256)
    vrt = terrain.build_vrt(out.parent, tmp_path / "m.vrt")
    terrain.slope_aspect_rasters(vrt, tmp_path / "s.tif", tmp_path / "a.tif", block=256)
    with rasterio.open(tmp_path / "s.tif") as s_, rasterio.open(tmp_path / "a.tif") as a_:
        sl, asp = s_.read(1), a_.read(1)
    h, w = sl.shape
    core_s = sl[h // 4: 3 * h // 4, w // 4: 3 * w // 4]
    core_a = asp[h // 4: 3 * h // 4, w // 4: 3 * w // 4]
    assert np.nanmedian(core_s) == pytest.approx(30, abs=0.5)
    # The raster is in Lambert-93 grid directions, rotated ~2.5 deg from true north here; metrics.py corrects it.
    assert np.nanmedian(core_a) == pytest.approx(90 - 0.7256 * (6.4 - 3), abs=0.5)


def test_missing_tile_falls_back_to_parent():
    from aravis import mapterhorn
    parent = np.arange(512 * 512, dtype=np.float32).reshape(512, 512) % 1000 + 1000
    got = mapterhorn.heights_for(lambda z, x, y: _encode_terrarium(parent) if z == 9 else None, 10, 3, 2)
    assert got.shape == (512, 512)
    assert got[0, 0] == pytest.approx(parent[0, 256], abs=0.01)  # x=3 -> right half, y=2 -> top half of parent (9, 1, 1)


# ---------- richer Camptocamp data and draped lines ----------

def test_excerpt_strips_markup_and_cuts_at_a_sentence():
    text = "## Montée\n[img=123 right/]Depuis le [[waypoints/39996|Col des Aravis]], monter *plein nord*. " + "Suivre la combe. " * 60
    e = camptocamp.excerpt(text, 120)
    assert e.startswith("Montée Depuis le Col des Aravis, monter plein nord.")
    assert "[" not in e and "*" not in e and e.endswith(" …") and len(e) <= 125


def test_start_points_outings_activity_and_languages():
    doc = {**C2C_DOC,
           "activities": ["snow_ice_mixed", "skitouring"],
           "locales": C2C_DOC["locales"] + [{"lang": "en", "title": "North couloir", "description": "Steep. Short."}],
           "associations": {
               "waypoints": [
                   {"waypoint_type": "summit", "elevation": 2383, "locales": [{"lang": "fr", "title": "Paré de Joux"}]},
                   {"waypoint_type": "access", "elevation": 1486, "locales": [{"lang": "fr", "title": "Col des Aravis"}]},
               ],
               "recent_outings": {"total": 7, "documents": [
                   {"date_start": "2026-01-12", "condition_rating": "average"},
                   {"date_start": "2026-02-03", "condition_rating": "good"},
               ]},
           }}
    p = camptocamp.route_properties(doc)
    assert p["activity"] == "skitouring"  # ski touring wins when a route has several activities
    assert p["start"] == [{"name": "Col des Aravis", "elevation": 1486}]
    assert p["outings"]["total"] == 7 and p["outings"]["last_date"] == "2026-02-03" and p["outings"]["last_condition"] == "good"
    assert p["description_en"] == "Steep. Short." and "description_fr" not in p  # the French locale has no text


def test_drape_adds_heights_every_15_m(synthetic_dem):
    vrt, _, _, (x0, y0, _) = synthetic_dem
    from pyproj import Transformer
    to_ll = Transformer.from_crs("EPSG:2154", "EPSG:4326", always_xy=True)
    a = to_ll.transform(x0 + 200, y0 - 1000)
    b = to_ll.transform(x0 + 500, y0 - 1000)
    line = metrics.drape([list(a), list(b)], vrt)
    assert len(line) == 21 and all(len(c) == 3 for c in line)  # 300 m / 15 m + end point
    drop = line[0][2] - line[-1][2]
    assert drop == pytest.approx(300 * math.tan(math.radians(30)), rel=0.01)
