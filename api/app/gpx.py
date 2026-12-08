"""GPX export: one track per route, one segment per line part."""
from __future__ import annotations

import gpxpy.gpx


def routes_to_gpx(routes: list[dict]) -> str:
    """routes: dicts with title, url, attribution and geometry (GeoJSON MultiLineString, lon/lat)."""
    gpx = gpxpy.gpx.GPX()
    gpx.creator = "Aravis 3D"
    if len(routes) == 1:
        gpx.name = routes[0]["title"]
    for r in routes:
        trk = gpxpy.gpx.GPXTrack(name=r["title"])
        if r.get("url"):
            trk.link = r["url"]
            trk.link_text = "Source"
        trk.comment = r.get("attribution")
        for part in r["geometry"]["coordinates"]:
            seg = gpxpy.gpx.GPXTrackSegment()
            for c in part:
                seg.points.append(gpxpy.gpx.GPXTrackPoint(latitude=c[1], longitude=c[0], elevation=c[2] if len(c) > 2 else None))
            trk.segments.append(seg)
        gpx.tracks.append(trk)
    return gpx.to_xml(version="1.1")
