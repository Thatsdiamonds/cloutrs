"""Koneksi, migrasi, dan seed konfigurasi ke Postgres."""
from __future__ import annotations

from dataclasses import dataclass

import psycopg

from clout.config import ROOT, Settings

MIGRATIONS_DIR = ROOT / "db" / "migrations"


def connect(settings: Settings, **kwargs) -> psycopg.Connection:
    return psycopg.connect(settings.database_url, connect_timeout=10, **kwargs)


def migrate(conn: psycopg.Connection) -> list[str]:
    """Terapkan berkas .sql yang belum dijalankan, berurutan. Mengembalikan nama yang baru diterapkan."""
    with conn.cursor() as cur:
        cur.execute("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())")
        cur.execute("SELECT name FROM schema_migrations")
        done = {r[0] for r in cur.fetchall()}
    conn.commit()
    applied = []
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.name in done:
            continue
        with conn.cursor() as cur:
            cur.execute(path.read_text(encoding="utf-8"))
            cur.execute("INSERT INTO schema_migrations (name) VALUES (%s)", (path.name,))
        conn.commit()
        applied.append(path.name)
    return applied


def seed(conn: psycopg.Connection, settings: Settings) -> None:
    """Sinkronkan stasiun, lokasi, dan sumber dari config/clout.toml. Yang hilang dari config dinonaktifkan."""
    with conn.cursor() as cur:
        for s in settings.stations:
            cur.execute(
                "INSERT INTO stations (icao, name, lat, lon) VALUES (%s, %s, %s, %s) "
                "ON CONFLICT (icao) DO UPDATE SET name = EXCLUDED.name, lat = EXCLUDED.lat, lon = EXCLUDED.lon",
                (s.icao, s.name, s.lat, s.lon),
            )
        for i, loc in enumerate(settings.locations):
            cur.execute(
                "INSERT INTO locations (code, name, region, adm4_bmkg, lat, lon, station, weights_from, sort, active) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, true) "
                "ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, region = EXCLUDED.region, "
                "adm4_bmkg = EXCLUDED.adm4_bmkg, lat = EXCLUDED.lat, lon = EXCLUDED.lon, station = EXCLUDED.station, "
                "weights_from = EXCLUDED.weights_from, sort = EXCLUDED.sort, active = true",
                (loc.code, loc.name, loc.region, loc.adm4, loc.lat, loc.lon, loc.station, loc.weights_from, i),
            )
        cur.execute("UPDATE locations SET active = false WHERE code <> ALL(%s)", ([loc.code for loc in settings.locations],))
        for i, s in enumerate(settings.sources):
            cur.execute(
                "INSERT INTO sources (code, provider, model, label, role, tier, resolution_km, meta_dir, sort, active) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, true) "
                "ON CONFLICT (code) DO UPDATE SET provider = EXCLUDED.provider, model = EXCLUDED.model, "
                "label = EXCLUDED.label, role = EXCLUDED.role, tier = EXCLUDED.tier, "
                "resolution_km = EXCLUDED.resolution_km, meta_dir = EXCLUDED.meta_dir, sort = EXCLUDED.sort, active = true",
                (s.code, s.provider, s.code if s.role == "model" else None, s.label, s.role, s.tier, s.resolution_km, s.meta_dir, i),
            )
        cur.execute("UPDATE sources SET active = false WHERE code <> ALL(%s)", ([s.code for s in settings.sources],))
    conn.commit()


@dataclass(frozen=True)
class Ids:
    source: dict[str, int]
    location: dict[str, int]

    @property
    def source_code(self) -> dict[int, str]:
        return {v: k for k, v in self.source.items()}


def load_ids(conn: psycopg.Connection) -> Ids:
    with conn.cursor() as cur:
        cur.execute("SELECT code, id FROM sources")
        sources = dict(cur.fetchall())
        cur.execute("SELECT code, id FROM locations")
        locations = dict(cur.fetchall())
    return Ids(sources, locations)
