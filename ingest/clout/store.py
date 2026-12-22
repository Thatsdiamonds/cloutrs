"""Menulis rekaman kanonik ke Postgres. Semua operasi idempoten (aman diulang)."""
from __future__ import annotations

import json
from datetime import datetime

import psycopg

from clout.db import Ids
from clout.records import BackfillSeries, FcPoint, FcRun, Obs

_FV_FIELDS = ("t", "rh", "precip", "ws", "wd", "tcc", "rain", "wx", "pmsl", "gust", "vis", "cape", "lcc", "mcc", "hcc")
_FV_COLS = "source_id, location_id, valid_at, lead_bucket, lead_h, run_id, " + ", ".join(_FV_FIELDS)
_WHOLE = {"lcc", "mcc", "hcc"}                      # kolom smallint
_OBS_FIELDS = ("t", "rh", "ws", "wd", "precip", "rain", "raw_wx", "qnh", "gust", "vis", "sky")
# Kolom yang diisi belakangan untuk baris yang sudah ada; yang sudah terisi tidak pernah diganti.
_FILL_FORECAST = ("pmsl", "gust", "vis", "cape")
_FILL_OBS = ("qnh", "gust", "vis", "sky")


def _fv_values(p: FcPoint) -> tuple:
    return tuple(round(v) if name in _WHOLE and (v := getattr(p, name)) is not None else getattr(p, name) for name in _FV_FIELDS)


def _set(fields: tuple[str, ...]) -> str:
    return ", ".join(f"{c} = EXCLUDED.{c}" for c in fields)


def _stage(cur: psycopg.Cursor, rows: list[tuple]) -> None:
    cur.execute("CREATE TEMP TABLE IF NOT EXISTS _fv (LIKE forecast_values INCLUDING DEFAULTS)")
    cur.execute("TRUNCATE _fv")
    with cur.copy(f"COPY _fv ({_FV_COLS}) FROM STDIN") as copy:
        for row in rows:
            copy.write_row(row)
    cur.execute("SELECT clout_ensure_partitions(min(valid_at), max(valid_at)) FROM _fv")


def last_run(conn: psycopg.Connection, ids: Ids, source: str, location: str, since: datetime) -> tuple[datetime, bool, dict] | None:
    """Run terakhir satu sumber di satu lokasi: (waktu terbit, diperkirakan?, {waktu berlaku ≥ since: nilai})."""
    sid, lid = ids.source[source], ids.location[location]
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, issued_at, issued_est FROM forecast_runs WHERE source_id = %s AND location_id = %s "
            "ORDER BY fetched_at DESC LIMIT 1",
            (sid, lid),
        )
        row = cur.fetchone()
        if row is None:
            return None
        cur.execute(
            "SELECT valid_at, t, rh, precip, ws, wd, tcc FROM forecast_values "
            "WHERE source_id = %s AND location_id = %s AND valid_at >= %s AND run_id = %s",
            (sid, lid, since, row[0]),
        )
        return row[1], row[2], {valid_at: tuple(values) for valid_at, *values in cur.fetchall()}


def save_run(conn: psycopg.Connection, ids: Ids, run: FcRun) -> str:
    """Simpan satu run. Mengembalikan 'same' bila isinya sama dengan run terakhir, selain itu 'saved'."""
    sid, lid = ids.source[run.source], ids.location[run.location]
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, content_hash FROM forecast_runs WHERE source_id = %s AND location_id = %s "
            "ORDER BY fetched_at DESC LIMIT 1",
            (sid, lid),
        )
        last = cur.fetchone()
        if last and last[1] == run.content_hash:
            cur.execute("UPDATE forecast_runs SET fetched_at = %s WHERE id = %s", (run.fetched_at, last[0]))
            return "same"
        cur.execute(
            "INSERT INTO forecast_runs (source_id, location_id, issued_at, issued_est, fetched_at, content_hash, r2_key, n_values) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (source_id, location_id, issued_at) DO UPDATE SET issued_est = EXCLUDED.issued_est, "
            "fetched_at = EXCLUDED.fetched_at, content_hash = EXCLUDED.content_hash, r2_key = EXCLUDED.r2_key, "
            "n_values = EXCLUDED.n_values RETURNING id",
            (sid, lid, run.issued_at, run.issued_est, run.fetched_at, run.content_hash, run.raw_key, len(run.points)),
        )
        run_id = cur.fetchone()[0]
        rows = []
        for p in run.points:
            lead = int((p.valid_at - run.issued_at).total_seconds() // 3600)
            rows.append((sid, lid, p.valid_at, lead // 24, lead, run_id, *_fv_values(p)))
        _stage(cur, rows)
        # Run lebih baru (lead lebih kecil) menimpa baris dalam bucket yang sama; baris backfill selalu ditimpa.
        cur.execute(
            f"INSERT INTO forecast_values ({_FV_COLS}) SELECT {_FV_COLS} FROM _fv "
            "ON CONFLICT (source_id, location_id, valid_at, lead_bucket) DO UPDATE SET "
            f"lead_h = EXCLUDED.lead_h, run_id = EXCLUDED.run_id, {_set(_FV_FIELDS)} "
            "WHERE forecast_values.run_id IS NULL OR EXCLUDED.lead_h <= forecast_values.lead_h"
        )
    return "saved"


# lead nominal untuk baris backfill: run terakhir sebelum kejadian, ~1 hari, ~2 hari sebelumnya
_BACKFILL_LEAD = {0: 6, 1: 30, 2: 54}


def _backfill_rows(ids: Ids, series: list[BackfillSeries]) -> list[tuple]:
    return [(ids.source[s.source], ids.location[s.location], p.valid_at, s.lead_bucket, _BACKFILL_LEAD[s.lead_bucket], None, *_fv_values(p))
            for s in series for p in s.points]


def save_backfill(conn: psycopg.Connection, ids: Ids, series: list[BackfillSeries]) -> int:
    """Simpan prakiraan lampau. Tidak pernah menimpa baris dari run live."""
    rows = _backfill_rows(ids, series)
    if not rows:
        return 0
    with conn.cursor() as cur:
        _stage(cur, rows)
        cur.execute(
            f"INSERT INTO forecast_values ({_FV_COLS}) SELECT {_FV_COLS} FROM _fv "
            "ON CONFLICT (source_id, location_id, valid_at, lead_bucket) DO UPDATE SET "
            + ", ".join(f"{c} = COALESCE(EXCLUDED.{c}, forecast_values.{c})" for c in ("t", "precip", *_FILL_FORECAST))
            + " WHERE forecast_values.run_id IS NULL"
        )
    return len(rows)


def _fill(cur: psycopg.Cursor, table: str, staged: str, keys: tuple[str, ...], fields: tuple[str, ...], only: str = "") -> int:
    """Isi kolom yang masih kosong dari tabel sementara; mengembalikan jumlah baris yang berubah (0 bila diulang)."""
    cur.execute(
        f"UPDATE {table} v SET " + ", ".join(f"{c} = COALESCE(v.{c}, n.{c})" for c in fields)
        + f" FROM {staged} n WHERE " + " AND ".join(f"v.{k} = n.{k}" for k in keys) + only
        + " AND (" + " OR ".join(f"(v.{c} IS NULL AND n.{c} IS NOT NULL)" for c in fields) + ")")
    return cur.rowcount


def fill_backfill(conn: psycopg.Connection, ids: Ids, series: list[BackfillSeries]) -> int:
    """Isi kolom tambahan pada baris arsip yang sudah ada. Baris dari run live tidak disentuh: arsipnya bisa run lain."""
    rows = _backfill_rows(ids, series)
    if not rows:
        return 0
    with conn.cursor() as cur:
        _stage(cur, rows)
        return _fill(cur, "forecast_values", "_fv", ("source_id", "location_id", "valid_at", "lead_bucket"), _FILL_FORECAST,
                     " AND v.run_id IS NULL")


def _stage_obs(cur: psycopg.Cursor, known_stations: set[str], obs: list[Obs]) -> int:
    rows = [(o.station, o.observed_at, *(getattr(o, c) for c in _OBS_FIELDS)) for o in obs if o.station in known_stations]
    cur.execute("CREATE TEMP TABLE IF NOT EXISTS _obs (LIKE observations INCLUDING DEFAULTS)")
    cur.execute("TRUNCATE _obs")
    with cur.copy(f"COPY _obs (station, observed_at, {', '.join(_OBS_FIELDS)}) FROM STDIN") as copy:
        for row in rows:
            copy.write_row(row)
    return len(rows)


def save_obs(conn: psycopg.Connection, known_stations: set[str], obs: list[Obs]) -> int:
    cols = f"station, observed_at, {', '.join(_OBS_FIELDS)}"
    with conn.cursor() as cur:
        n = _stage_obs(cur, known_stations, obs)
        if n:
            cur.execute(f"INSERT INTO observations ({cols}) SELECT DISTINCT ON (station, observed_at) {cols} FROM _obs "
                        f"ON CONFLICT (station, observed_at) DO UPDATE SET {_set(_OBS_FIELDS)}")
    return n


def fill_obs(conn: psycopg.Connection, known_stations: set[str], obs: list[Obs]) -> int:
    """Isi kolom tambahan pada laporan yang sudah tersimpan; laporan yang belum ada tidak ditambahkan."""
    with conn.cursor() as cur:
        return _fill(cur, "observations", "_obs", ("station", "observed_at"), _FILL_OBS) if _stage_obs(cur, known_stations, obs) else 0


def mark_status(conn: psycopg.Connection, key: str, label: str, role: str, at: datetime, error: str | None = None) -> None:
    """Catat hasil satu percobaan pengambilan untuk blok `health`."""
    with conn.cursor() as cur:
        if error is None:
            cur.execute(
                "INSERT INTO source_status (source_key, label, role, last_attempt_at, last_success_at, last_error, consecutive_failures) "
                "VALUES (%s, %s, %s, %s, %s, NULL, 0) ON CONFLICT (source_key) DO UPDATE SET label = EXCLUDED.label, "
                "role = EXCLUDED.role, last_attempt_at = EXCLUDED.last_attempt_at, last_success_at = EXCLUDED.last_success_at, "
                "last_error = NULL, consecutive_failures = 0",
                (key, label, role, at, at),
            )
        else:
            cur.execute(
                "INSERT INTO source_status (source_key, label, role, last_attempt_at, last_error, consecutive_failures) "
                "VALUES (%s, %s, %s, %s, %s, 1) ON CONFLICT (source_key) DO UPDATE SET label = EXCLUDED.label, "
                "role = EXCLUDED.role, last_attempt_at = EXCLUDED.last_attempt_at, last_error = EXCLUDED.last_error, "
                "consecutive_failures = source_status.consecutive_failures + 1",
                (key, label, role, at, error[:200]),
            )


def save_alerts(conn: psycopg.Connection, alerts: list) -> int:
    with conn.cursor() as cur:
        for a in alerts:
            cur.execute(
                "INSERT INTO alerts (cap_id, event, headline, description, area, severity, urgency, onset, expires, polygons, source_url, raw) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (cap_id) DO UPDATE SET event = EXCLUDED.event, "
                "headline = EXCLUDED.headline, description = EXCLUDED.description, area = EXCLUDED.area, severity = EXCLUDED.severity, "
                "urgency = EXCLUDED.urgency, onset = EXCLUDED.onset, expires = EXCLUDED.expires, polygons = EXCLUDED.polygons, "
                "source_url = EXCLUDED.source_url, raw = EXCLUDED.raw, fetched_at = now()",
                (a.cap_id, a.event, a.headline, a.description, "; ".join(a.areas), a.severity, a.urgency, a.onset, a.expires,
                 json.dumps(a.polygons), a.source_url, a.raw),
            )
    return len(alerts)
