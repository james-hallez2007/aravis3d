-- Aravis 3D database. Loaded automatically by docker compose on first start.
-- Every row keeps its source, licence and attribution: we must credit them on the site.
CREATE EXTENSION IF NOT EXISTS postgis;

-- Summits, cols and huts (from OpenStreetMap and Camptocamp waypoints)
CREATE TABLE IF NOT EXISTS place (
    id          text PRIMARY KEY,                 -- e.g. 'osm-node/123'
    kind        text NOT NULL,                    -- peak | saddle | hut
    name        text NOT NULL,
    slug        text UNIQUE NOT NULL,
    ele_m       integer,
    source      text NOT NULL,
    licence     text NOT NULL,
    geom        geometry(Point, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS place_geom_idx ON place USING gist (geom);

-- Ski routes. line_type: published = track from the source, approximate = drawn from the text, user = uploaded track
CREATE TABLE IF NOT EXISTS route (
    id                    text PRIMARY KEY,       -- e.g. 'c2c-1954534'
    slug                  text UNIQUE NOT NULL,
    title                 text NOT NULL,
    summit                text,
    lang                  text,
    summary               text,
    ski_rating            text,
    ski_exposition        text,
    labande_ski_rating    text,
    labande_global_rating text,
    global_rating         text,
    height_diff_up        integer,
    elevation_min         integer,
    elevation_max         integer,
    orientations          text[],
    line_type             text NOT NULL CHECK (line_type IN ('published', 'approximate', 'user')),
    confidence            text CHECK (confidence IN ('high', 'medium', 'low')),
    metrics               jsonb,
    source                text NOT NULL,
    url                   text,
    licence               text NOT NULL,
    attribution           text NOT NULL,
    geom                  geometry(MultiLineString, 4326) NOT NULL,
    updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS route_geom_idx ON route USING gist (geom);

-- GPX tracks uploaded by skiers for the heat layer (Phase 4). Consent and licence are mandatory.
CREATE TABLE IF NOT EXISTS track_upload (
    id          bigserial PRIMARY KEY,
    created_at  timestamptz NOT NULL DEFAULT now(),
    consent     boolean NOT NULL CHECK (consent),
    licence     text NOT NULL CHECK (licence IN ('CC-BY-4.0', 'CC0-1.0')),
    status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
    geom        geometry(MultiLineStringZ, 4326) NOT NULL
);

-- Reports of snow features (kickers, cornices...) that change each season. Moderated, then they expire.
CREATE TABLE IF NOT EXISTS feature_report (
    id          bigserial PRIMARY KEY,
    created_at  timestamptz NOT NULL DEFAULT now(),
    kind        text NOT NULL CHECK (kind IN ('kicker', 'cornice', 'rock_drop', 'wind_lip', 'other')),
    note        text,
    photo_path  text,
    status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
    expires_at  date,
    geom        geometry(Point, 4326) NOT NULL
);
