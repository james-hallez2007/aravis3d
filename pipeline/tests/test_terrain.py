"""Tests for the height reference (RAF20), the mesh simplifier, the quantized-mesh encoder and the tile builder.

The builder test runs offline on synthetic Mapterhorn tiles made from a known height function,
so the expected heights are known everywhere.
"""
from __future__ import annotations

import io
import json
import math

import numpy as np
import pytest
from PIL import Image

from aravis import geoid, martini, qmesh, terrain_tiles as tt
from aravis.mapterhorn import TILE_PX


# ---------------------------------------------------------------- RAF20

def test_geoid_values_near_la_clusaz():
    # PROJ with fr_ign_RAF20.tif gives 51.0065 m at La Clusaz (checked against `+proj=vgridshift +grids=fr_ign_RAF20.tif`)
    assert geoid.undulation(6.4237, 45.9046) == pytest.approx(51.0065, abs=1e-3)
    n = geoid.undulation(np.array([6.25, 6.58]), np.array([45.77, 46.02]))
    assert 49.9 < n.min() < n.max() < 51.9


def test_geoid_direction():
    # ellipsoid height = altitude + N, and back
    h = geoid.to_ellipsoid(6.4237, 45.9046, 1000.0)
    assert h == pytest.approx(1051.0065, abs=1e-3)
    assert geoid.to_altitude(6.4237, 45.9046, h) == pytest.approx(1000.0)


def test_geoid_matches_proj():
    pyproj = pytest.importorskip("pyproj")
    try:
        expected = geoid.proj_to_ellipsoid(6.3703, 45.8617, 1500.0)
    except pyproj.exceptions.ProjError:
        pytest.skip("this PROJ cannot open the bundled grid")
    assert geoid.to_ellipsoid(6.3703, 45.8617, 1500.0) == pytest.approx(expected, abs=1e-6)


def test_web_grid_export(tmp_path):
    out = geoid.export_for_web(tmp_path / "g.json")
    doc = json.loads(out.read_text())
    assert doc["cols"] * doc["rows"] == len(doc["n"])
    # bilinear in the exported grid = the full grid
    c = (6.4237 - doc["lon0"]) / doc["dlon"]
    r = (doc["lat0"] - 45.9046) / doc["dlat"]
    c0, r0 = int(c), int(r)
    n = np.array(doc["n"]).reshape(doc["rows"], doc["cols"])
    v = (n[r0, c0] * (1 - (c - c0)) + n[r0, c0 + 1] * (c - c0)) * (1 - (r - r0)) + (n[r0 + 1, c0] * (1 - (c - c0)) + n[r0 + 1, c0 + 1] * (c - c0)) * (r - r0)
    assert v == pytest.approx(geoid.undulation(6.4237, 45.9046), abs=2e-3)


# ---------------------------------------------------------------- RTIN

@pytest.mark.parametrize("size", [5, 17, 65, 129])
def test_martini_vectorised_matches_reference(size):
    rng = np.random.default_rng(size)
    h = np.cumsum(np.cumsum(rng.normal(size=(size, size)), 0), 1)
    assert np.array_equal(martini.errors(h), martini.errors_reference(h))


def test_martini_mesh_error_and_winding():
    rng = np.random.default_rng(1)
    h = np.cumsum(np.cumsum(rng.normal(size=(65, 65)), 0), 1)
    verts, tris = martini.mesh(h, 1.0)
    # every grid point is within the error budget of the mesh
    tile = qmesh.Tile(*([None] * 6), verts[:, 0] * 512, (64 - verts[:, 1]) * 512, h[verts[:, 1], verts[:, 0]], tris,
                      *([None] * 4), None)
    tile.u, tile.v = np.round(verts[:, 0] / 64 * 32767), np.round((64 - verts[:, 1]) / 64 * 32767)
    rows, cols = np.mgrid[0:65:4, 0:65:4]
    got = qmesh.interpolate(tile, cols.ravel() / 64, (64 - rows.ravel()) / 64)
    assert np.nanmax(np.abs(got - h[rows.ravel(), cols.ravel()])) <= 1.0 + 1e-6
    # counter-clockwise seen from above
    p = np.column_stack([verts[:, 0], -verts[:, 1]]).astype(float)
    a, b, c = p[tris[:, 0]], p[tris[:, 1]], p[tris[:, 2]]
    assert np.all((b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0]) > 0)


def test_martini_forced_vertices_are_kept():
    h = np.zeros((17, 17))  # flat: only the two corner triangles
    verts, _ = martini.mesh(h, 0.5)
    assert len(verts) == 4
    init = np.zeros((17, 17))
    init[5, 0] = np.inf
    v2, _ = martini.mesh(h, 0.5, martini.errors(h, init))
    assert (0, 5) in {tuple(v) for v in v2.tolist()}


# ---------------------------------------------------------------- quantized-mesh

def test_oct_encode_matches_cesium():
    # values from Cesium 1.147 AttributeCompression.octEncode (run once in node)
    vecs = np.array([[0, 0, 1], [0, 0, -1], [1, 0, 0], [0.6, -0.8, 0], [0.3, 0.4, -0.866], [-0.2, 0.5, 0.843]])
    vecs = vecs / np.linalg.norm(vecs, axis=1, keepdims=True)
    expected = [[128, 128], [255, 255], [255, 128], [182, 55], [222, 231], [111, 169]]
    assert qmesh.oct_encode(vecs).tolist() == expected
    back = qmesh.oct_decode(np.array(expected, dtype=np.uint8))
    assert np.all(np.einsum("ij,ij->i", back, vecs) > 0.995)


def test_horizon_point_matches_cesium():
    # Cesium 1.147 EllipsoidalOccluder.computeHorizonCullingPointFromVertices for these positions and direction
    pos = qmesh.ecef(np.array([6.40, 6.41, 6.40]), np.array([45.90, 45.90, 45.91]), np.array([1100.0, 2400.0, 1800.0]))
    got = qmesh.horizon_occlusion_point(pos, pos.mean(axis=0))
    expected = np.array([0.6929890543, 0.0777720074, 0.7172706505])
    assert got == pytest.approx(expected, rel=1e-7)


def test_quantized_mesh_roundtrip():
    rng = np.random.default_rng(7)
    h = 1000 + np.cumsum(np.cumsum(rng.normal(size=(33, 33)), 0), 1)
    verts, tris = martini.mesh(h, 0.5)
    u = np.round(verts[:, 0] / 32 * 32767).astype(int)
    v = np.round((32 - verts[:, 1]) / 32 * 32767).astype(int)
    normals = rng.normal(size=(len(verts), 3))
    normals[:, 2] = np.abs(normals[:, 2])
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    heights = h[verts[:, 1], verts[:, 0]]
    data = qmesh.encode(6.40, 45.90, 6.41, 45.91, u, v, heights, tris, normals)
    t = qmesh.decode(data)
    assert np.array_equal(t.u, u) and np.array_equal(t.v, v)
    assert np.abs(t.heights - heights).max() <= (heights.max() - heights.min()) / 32767
    assert np.array_equal(t.triangles, tris)
    assert set(t.west.tolist()) == set(np.flatnonzero(u == 0).tolist())
    assert set(t.north.tolist()) == set(np.flatnonzero(v == 32767).tolist())
    assert np.all(np.einsum("ij,ij->i", t.normals, normals) > 0.99)
    # header: centre near the tile, bounding sphere holds every vertex
    pos = qmesh.ecef(6.40 + 0.01 * u / 32767, 45.90 + 0.01 * v / 32767, heights)
    assert np.linalg.norm(pos - t.sphere_center, axis=1).max() <= t.sphere_radius + 1e-6


# ---------------------------------------------------------------- the builder, on synthetic terrain

def synth(lon, lat):
    """A made-up mountain: long ridges, a dome, a 150 m cliff and some small bumps (IGN69 metres)."""
    x = (np.asarray(lon) - 6.45) * 77_400.0
    y = (np.asarray(lat) - 45.89) * 111_200.0
    return (1500 + 700 * np.sin(x / 900) * np.cos(y / 1300) + 300 * np.exp(-((x - 500) ** 2 + (y + 300) ** 2) / 400**2)
            + 150 / (1 + np.exp(-(x - 200) / 15)) + 6 * np.sin(x / 37 + y / 53))


def write_synthetic_tile(cache, z, x, y):
    n = 2**z
    px = (x * TILE_PX + np.arange(TILE_PX) + 0.5) / (n * TILE_PX)
    py = (y * TILE_PX + np.arange(TILE_PX) + 0.5) / (n * TILE_PX)
    lon = px * 360 - 180
    lat = np.degrees(np.arctan(np.sinh(math.pi * (1 - 2 * py))))
    h = synth(lon[None, :], lat[:, None]) + 32768
    r = np.floor(h / 256)
    g = np.floor(h) - r * 256
    b = np.floor((h - np.floor(h)) * 256)
    img = Image.fromarray(np.stack([r, g, b], axis=-1).astype(np.uint8), "RGB")
    path = cache / str(z) / str(x) / f"{y}.webp"
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    img.save(buf, format="WEBP", lossless=True)
    path.write_bytes(buf.getvalue())


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("terrain")
    cache, out = tmp / "cache", tmp / "out"
    p = tt.Params(grid=65, max_error_ratio=0.5)
    cfg = {"bbox": {"west": 6.449, "south": 45.889, "east": 6.4495, "north": 45.8895}, "min_level": 15, "max_level": 16}
    levels = tt.plan(cfg)
    for level, tiles in levels.items():
        for z, x, y in tt.tiles_needed(level, tiles, p):
            write_synthetic_tile(cache, z, x, y)
    summary = tt.run("synthetic", workers=2, force=True, out=out, cache=cache, offline=True, cfg=cfg, p=p)
    return out, levels, p, summary


def test_builder_writes_every_tile_and_layer_json(built):
    out, levels, p, summary = built
    layer = json.loads((out / "layer.json").read_text())
    built = json.loads((out / "built.json").read_text())
    assert layer["format"] == "quantized-mesh-1.0" and layer["scheme"] == "tms"
    assert "octvertexnormals" in layer["extensions"]
    listed = lambda ranges: {(x, y) for r in ranges for x in range(r["startX"], r["endX"] + 1) for y in range(r["startY"], r["endY"] + 1)}
    for level, tiles in levels.items():
        assert len(tiles) == summary[level]["tiles"]
        assert listed(built["available"][level]) == set(tiles)  # exactly the tiles on disk
        for x, y in tiles:
            assert tt.tile_path(level, x, y, out).exists()
    # layer.json: the same tiles plus every ancestor down to level 0 (Cesium's index starts at level 0)
    top = min(levels)
    assert listed(layer["available"][top]) == set(levels[top])
    assert len(listed(layer["available"][0])) == 1
    for level in range(1, top):
        parents = {(x // 2, y // 2) for x, y in listed(layer["available"][level])}
        assert parents == listed(layer["available"][level - 1])


def test_builder_heights_follow_the_source_plus_raf20(built):
    out, levels, p, _ = built
    worst = 0.0
    for level, tiles in levels.items():
        for x, y in tiles:
            t = qmesh.decode(tt.tile_path(level, x, y, out).read_bytes())
            w, s, e, n = tt.tile_rect(level, x, y)
            fu, fv = np.meshgrid(np.linspace(0.02, 0.98, 9), np.linspace(0.02, 0.98, 9))
            lon, lat = w + fu.ravel() * (e - w), s + fv.ravel() * (n - s)
            got = qmesh.interpolate(t, fu.ravel(), fv.ravel())
            want = synth(lon, lat) + geoid.undulation(lon, lat)
            # mesh error budget + bilinear sampling of the source pixels
            worst = max(worst, float(np.abs(got - want).max()) / (p.threshold(level) + 0.5))
            # vertex heights are the source heights (not shifted by a constant)
            lon_v = w + t.u / 32767 * (e - w)
            lat_v = s + t.v / 32767 * (n - s)
            assert np.abs(t.heights - (synth(lon_v, lat_v) + geoid.undulation(lon_v, lat_v))).max() < 0.6
    assert worst <= 1.0


def test_builder_same_level_edges_match_exactly(built):
    out, levels, _, _ = built
    for level, tiles in levels.items():
        have = set(tiles)
        for x, y in tiles:
            a = qmesh.decode(tt.tile_path(level, x, y, out).read_bytes())
            if (x + 1, y) in have:  # east edge of a = west edge of b
                b = qmesh.decode(tt.tile_path(level, x + 1, y, out).read_bytes())
                ea = sorted(zip(a.v[a.east].tolist(), np.round(a.heights[a.east], 2).tolist()))
                wb = sorted(zip(b.v[b.west].tolist(), np.round(b.heights[b.west], 2).tolist()))
                assert [k for k, _ in ea] == [k for k, _ in wb]
                assert np.abs(np.array([h for _, h in ea]) - np.array([h for _, h in wb])).max() < 0.05
            if (x, y + 1) in have:  # north edge of a = south edge of b
                b = qmesh.decode(tt.tile_path(level, x, y + 1, out).read_bytes())
                assert sorted(a.u[a.north].tolist()) == sorted(b.u[b.south].tolist())


def test_builder_normals_point_up_and_follow_the_slope(built):
    out, levels, _, _ = built
    level = max(levels)
    for x, y in levels[level]:
        t = qmesh.decode(tt.tile_path(level, x, y, out).read_bytes())
        w, s, e, n = tt.tile_rect(level, x, y)
        lon = np.radians(w + t.u / 32767 * (e - w))
        lat = np.radians(s + t.v / 32767 * (n - s))
        up = np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], axis=1)
        assert np.all(np.einsum("ij,ij->i", t.normals, up) > 0.2)  # nothing steeper than about 78 degrees here


def test_plan_is_a_complete_pyramid():
    cfg = {"bbox": {"west": 6.42, "south": 45.875, "east": 6.485, "north": 45.91}, "min_level": 14, "max_level": 16}
    levels = tt.plan(cfg)
    for level in range(15, 17):
        parents = {(x // 2, y // 2) for x, y in levels[level]}
        assert parents == set(levels[level - 1])
        assert len(levels[level]) == 4 * len(levels[level - 1])
    # the box is inside the min-level tiles
    w = min(tt.tile_rect(14, x, y)[0] for x, y in levels[14])
    e = max(tt.tile_rect(14, x, y)[2] for x, y in levels[14])
    assert w <= 6.42 and e >= 6.485


def test_available_ranges_roundtrip():
    tiles = [(1, 1), (2, 1), (3, 1), (1, 2), (2, 2), (3, 2), (7, 2), (1, 3)]
    ranges = tt.available_ranges(tiles)
    listed = {(x, y) for r in ranges for x in range(r["startX"], r["endX"] + 1) for y in range(r["startY"], r["endY"] + 1)}
    assert listed == set(tiles)
    assert len(ranges) == 3


# ---------------------------------------------------------------- route metrics v2 and summit search

class PlaneSource:
    """Stands in for the Mapterhorn source: a plane rising 0.6 m per metre to the north, plus one 12 m bump."""
    def points(self, z, lons, lats):
        lons, lats = np.asarray(lons, dtype=float), np.asarray(lats, dtype=float)
        north = (lats - 45.9) * 111_200.0
        east = (lons - 6.45) * 77_400.0
        return 1500 + 0.6 * north + 12 * np.exp(-((east - 30) ** 2 + (north + 40) ** 2) / 8**2)

    def grid(self, z, lons, lats):
        lo, la = np.meshgrid(lons, lats)
        return self.points(z, lo, la)


def test_horn_on_a_plane_matches_its_slope_and_aspect():
    from aravis import metrics_v2
    src = PlaneSource()
    x, y = metrics_v2.TO_L93.transform([6.43, 6.44], [45.88, 45.885])
    _, slope, aspect = metrics_v2.horn_at(src, 16, np.array(x), np.array(y), 1.0)
    assert slope == pytest.approx([math.degrees(math.atan(0.6))] * 2, abs=0.3)
    # rises to the north, so it faces south (compass 180)
    assert aspect == pytest.approx([180, 180], abs=1.0)


def test_route_metrics_v2_numbers_on_a_plane():
    from aravis import metrics_v2
    coords = [[6.44, 45.88], [6.44, 45.89]]  # 1.11 km due north, climbing 0.6 m per metre
    m = metrics_v2.route_metrics_v2(PlaneSource(), coords, 16, 1.0)
    assert m["length_m"] == pytest.approx(1112, abs=3)
    assert m["gain_up_m"] == pytest.approx(667, abs=3)
    assert m["max_slope_30m_deg"] == pytest.approx(31.0, abs=0.3)
    assert list(m["aspect_mix"]) == ["S"]
    draped = metrics_v2.drape_v2(PlaneSource(), coords, 16)
    assert len(draped) > 70 and all(len(c) == 3 for c in draped)
    again = metrics_v2.drape_v2(PlaneSource(), draped, 16)  # a draped line keeps its points
    assert [c[:2] for c in again] == [c[:2] for c in draped]
    assert max(abs(a[2] - b[2]) for a, b in zip(again, draped)) < 0.2


def test_summit_search_finds_the_bump_not_the_slope():
    from aravis import places
    src = PlaneSource()
    lon, lat, h, dist = places.highest(src, 6.45, 45.9, 60.0, 1.0)
    # the plane keeps rising northwards, so within 60 m the highest point is on the north edge of the search
    assert dist > 55
    lon, lat, h, real = places.summit_near(src, 6.45 + 30 / 77_400, 45.9 - 40 / 111_200)
    assert real is False or h > 1500  # the 12 m bump sits on a 31 degree slope: not a real top, the search says so


# ---------------------------------------------------------------- map images and OSM altitudes

def test_relief_palette_snow_and_rock():
    from aravis import imagery_tiles as it
    rgb = it.relief_rgb(np.array([0.0, 25.0, 25.0, 60.0]), np.array([np.nan, 315.0, 135.0, 315.0]))
    flat, lit, shaded, rock = rgb.astype(int)
    assert flat.min() > 225 and flat[2] >= flat[0]  # near white, a little blue
    assert lit.min() >= 245  # slope facing the light: white
    assert shaded.mean() < flat.mean() - 25 and shaded[2] > shaded[0]  # slope in the shade: bluish grey
    assert abs(int(rock[0]) - int(rock[2])) < 25 and rock.mean() < 200  # steep: grey rock


def test_slope_bands_on_planes():
    from aravis import imagery_tiles as it
    size = 64
    for deg, want in ((20, 0), (32, 150), (37, 165), (42, 175), (55, 185)):
        rise = math.tan(math.radians(deg))
        h = np.fromfunction(lambda r, c: 1000 + c * 2.0 * rise, (size + 2, size + 2))  # 2 m pixels
        s, a = it.slope_aspect(h, np.full(size, 2.0))
        assert s[10, 10] == pytest.approx(deg, abs=0.01)
        assert a[10, 10] == pytest.approx(270, abs=0.01)  # rises to the east, faces west
        assert it.slope_rgba(s)[10, 10, 3] == want


def test_imagery_window_uses_neighbour_pixels(tmp_path):
    from aravis import imagery_tiles as it

    class Tiles:
        def tile(self, z, x, y):  # every tile holds its own x*1000 + y, so the border shows where pixels came from
            return np.full((512, 512), x * 1000.0 + y, dtype=np.float32)

    w = it.window(Tiles(), 10, 5, 7)
    assert w[1, 1] == 5007 and w[0, 1] == 5006 and w[-1, 1] == 5008
    assert w[1, 0] == 4007 and w[1, -1] == 6007 and w[0, 0] == 4006 and w[-1, -1] == 6008


def test_imagery_plan_and_index(tmp_path):
    from aravis import imagery_tiles as it
    cfg = {"bbox": {"west": 6.42, "south": 45.875, "east": 6.485, "north": 45.91}, "min_level": 14, "max_level": 17, "imagery_zoom": [12, 14]}
    zooms = it.plan(cfg)
    assert sorted(zooms) == [12, 13, 14] and all(zooms.values())
    for layer in ("relief", "slope"):
        p = tmp_path / layer / "14" / "8485"
        p.mkdir(parents=True)
        (p / "5874.webp").write_bytes(b"x")
    doc = json.loads(it.write_index(tmp_path).read_text())
    assert doc["relief"]["14"] == [{"startX": 8485, "endX": 8485, "startY": 5874, "endY": 5874}]


def test_drape_densify_spacing():
    from aravis import drape_osm
    line = [[6.40, 45.90], [6.41, 45.90]]  # about 776 m
    pts = drape_osm.densify(line, 15.0)
    assert pts[0] == line[0] and pts[-1] == pytest.approx(line[-1])
    steps = [math.hypot((b[0] - a[0]) * 77_400, (b[1] - a[1]) * 111_320) for a, b in zip(pts, pts[1:])]
    assert max(steps) <= 15.0 and len(pts) == 53
