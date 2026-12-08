"""API tests.

GPX tests always run. Database tests need an empty PostGIS database with api/sql/schema.sql loaded:
    TEST_DATABASE_URL=postgresql+psycopg://aravis:aravis@localhost:5432/aravis_test pytest api/tests
(with docker compose running, create it once: docker compose exec db createdb -U aravis aravis_test
 then: docker compose exec -T db psql -U aravis aravis_test < api/sql/schema.sql)
"""
import json
import os
import xml.etree.ElementTree as ET

import pytest

from app.gpx import routes_to_gpx

TEST_DB = os.environ.get("TEST_DATABASE_URL")

ROUTES = {  # synthetic test routes, not real lines
    "type": "FeatureCollection",
    "features": [
        {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[6.47, 45.905], [6.46, 45.90]]},
         "properties": {"id": "test-1", "slug": "test-peak-north-couloir", "title": "North couloir", "summit": "Test peak",
                        "ski_rating": "4.2", "orientations": ["N"], "line_type": "published", "source": "test",
                        "licence": "CC-BY-SA-3.0", "attribution": "test data", "url": "https://example.org/1",
                        "metrics": {"max_slope_100m_deg": 41.5}}},
        {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[6.46, 45.90], [6.45, 45.895]]},
         "properties": {"id": "test-1", "slug": "test-peak-north-couloir", "title": "North couloir", "summit": "Test peak",
                        "line_type": "published", "source": "test", "licence": "CC-BY-SA-3.0", "attribution": "test data"}},
        {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[6.40, 45.88], [6.41, 45.885]]},
         "properties": {"id": "test-2", "slug": "other-west-slope", "title": "West slope", "summit": "Other",
                        "orientations": ["W"], "line_type": "approximate", "confidence": "low", "source": "test",
                        "licence": "CC-BY-SA-3.0", "attribution": "test data", "metrics": {"max_slope_100m_deg": 28.0}}},
    ],
}
OSM = {"type": "FeatureCollection", "features": [
    {"type": "Feature", "geometry": {"type": "Point", "coordinates": [6.4702, 45.9052]},
     "properties": {"osm_id": "node/1", "natural": "peak", "name": "Test peak", "ele": "2450"}},
]}


def test_gpx_has_one_segment_per_part():
    xml = routes_to_gpx([{"title": "A & B", "url": "https://example.org", "attribution": "x",
                          "geometry": {"type": "MultiLineString", "coordinates": [[[6.4, 45.9], [6.41, 45.91]], [[6.42, 45.92], [6.43, 45.93, 2100]]]}}])
    root = ET.fromstring(xml)
    ns = {"g": "http://www.topografix.com/GPX/1/1"}
    assert len(root.findall(".//g:trkseg", ns)) == 2
    assert root.find(".//g:trk/g:name", ns).text == "A & B"
    assert root.findall(".//g:ele", ns)[-1].text.startswith("2100")


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    if not TEST_DB:
        pytest.skip("set TEST_DATABASE_URL to run the database tests")
    os.environ["DATABASE_URL"] = TEST_DB
    from aravis import load_db, settings  # the pipeline package (pip install -e pipeline)
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine, text
    from app.main import app

    data = tmp_path_factory.mktemp("web_data")
    (data / "routes.geojson").write_text(json.dumps(ROUTES))
    (data / "osm.geojson").write_text(json.dumps(OSM))
    with create_engine(TEST_DB).begin() as c:
        c.execute(text("TRUNCATE route, place"))
    original = settings.WEB_DATA
    load_db.WEB_DATA = data
    try:
        load_db.run(TEST_DB)
    finally:
        load_db.WEB_DATA = original
    return TestClient(app)


def test_health(client):
    assert client.get("/health").json() == {"status": "ok"}


def test_list_and_filters(client):
    all_routes = client.get("/routes").json()["features"]
    assert {f["properties"]["slug"] for f in all_routes} == {"test-peak-north-couloir", "other-west-slope"}
    north = client.get("/routes", params={"aspect": "N,NE"}).json()["features"]
    assert [f["properties"]["slug"] for f in north] == ["test-peak-north-couloir"]
    gentle = client.get("/routes", params={"max_slope": 30}).json()["features"]
    assert [f["properties"]["slug"] for f in gentle] == ["other-west-slope"]
    boxed = client.get("/routes", params={"bbox": "6.44,45.89,6.48,45.91"}).json()["features"]
    assert [f["properties"]["slug"] for f in boxed] == ["test-peak-north-couloir"]
    assert client.get("/routes", params={"aspect": "UP"}).status_code == 422


def test_route_detail_and_gpx(client):
    f = client.get("/routes/test-peak-north-couloir").json()
    assert f["geometry"]["type"] == "MultiLineString" and len(f["geometry"]["coordinates"]) == 2
    assert f["properties"]["metrics"]["max_slope_100m_deg"] == 41.5
    r = client.get("/routes/test-peak-north-couloir.gpx")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/gpx+xml")
    assert client.get("/routes/nope").status_code == 404


def test_summits_and_download_all(client):
    summits = client.get("/summits").json()
    assert summits[0]["slug"] == "test-peak" and summits[0]["ele_m"] == 2450
    r = client.get("/summits/test-peak/routes.gpx")
    assert r.status_code == 200 and "North couloir" in r.text and "West slope" not in r.text
