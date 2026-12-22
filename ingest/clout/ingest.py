"""Orkestrasi pengambilan data. Setiap sumber terisolasi: satu gagal, yang lain tetap jalan.

Tiap langkah mengembalikan `problems` (nama sumber → sebab) untuk dilaporkan di terminal atau log terjadwal.
"""
from __future__ import annotations

import logging
import time
from datetime import UTC, date, datetime, timedelta

import psycopg

from clout import store
from clout.config import Settings
from clout.coverage import resolve_settings
from clout.db import Ids, load_ids
from clout.freshness import ALERTS_KEY, ALERTS_LABEL, Run, screen
from clout.http import Fetcher, reason
from clout.sources import bmkg, bmkg_alerts, metar, openmeteo

log = logging.getLogger("clout.ingest")


def _fetcher(settings: Settings) -> Fetcher:
    return Fetcher(
        settings.user_agent,
        min_interval={
            "www.bmkg.go.id": settings.bmkg_min_interval_s,
            "api.bmkg.go.id": settings.bmkg_min_interval_s,
            metar.HOST: 2.0,
            "previous-runs-api.open-meteo.com": 1.0,
        },
    )


def ingest_models(conn: psycopg.Connection, settings: Settings, ids: Ids, fetcher: Fetcher, now: datetime) -> dict:
    models = list(settings.models)
    try:
        runs, errors = openmeteo.fetch_forecast(fetcher, list(settings.locations), models, settings.data_dir, now)
    except Exception as exc:  # noqa: BLE001 - sumber apa pun tidak boleh menghentikan siklus
        conn.rollback()
        for m in models:
            store.mark_status(conn, m.code, m.label, "model", now, reason(exc))
        conn.commit()
        log.warning("Open-Meteo gagal: %s", exc)
        return {"ok": False, "usable": [], "error": reason(exc), "problems": {m.label: reason(exc) for m in models}}
    saved = same = 0
    failed: dict[str, str] = dict(errors)
    latest: dict[str, Run] = {}
    for run in runs:
        try:
            if run.issued_est and run.points:
                last = store.last_run(conn, ids, run.source, run.location, run.points[0].valid_at)
                run = openmeteo.settle_issue_time(run, *last) if last else run
            result = store.save_run(conn, ids, run)
            conn.commit()
            saved += result == "saved"
            same += result == "same"
            if run.source not in latest or run.issued_at > latest[run.source].issued:
                latest[run.source] = Run(run.issued_at, run.issued_est)
        except Exception as exc:
            conn.rollback()
            failed[run.source] = reason(exc)
            log.exception("gagal menyimpan run %s/%s", run.source, run.location)
    for m in models:
        store.mark_status(conn, m.code, m.label, "model", now, failed.get(m.code))
    conn.commit()
    # Prakiraan yang macet bukan kegagalan mengambil; di payload statusnya ditentukan ulang dari umur run tersimpan.
    old = screen(settings.models, latest, now).reasons
    label = {m.code: m.label for m in models}
    return {"ok": not failed, "usable": [m.code for m in models if m.code in latest], "saved": saved, "same": same, "errors": failed,
            "problems": {label[code]: why for code, why in {**old, **failed}.items()}}


def ingest_bmkg(conn: psycopg.Connection, settings: Settings, ids: Ids, fetcher: Fetcher, now: datetime) -> dict:
    targets = [loc for loc in settings.locations if loc.adm4]
    src = settings.source("bmkg")
    saved = 0
    errors: dict[str, str] = {}
    for loc in targets:
        try:
            run = bmkg.fetch(fetcher, loc, settings.bmkg_url_template, settings.data_dir, now)
            saved += store.save_run(conn, ids, run) == "saved"
            conn.commit()
        except Exception as exc:  # noqa: BLE001
            conn.rollback()
            errors[loc.code] = reason(exc)
            log.warning("BMKG %s gagal: %s", loc.code, exc)
    error = None
    if targets and len(errors) == len(targets):
        error = next(iter(errors.values()))
    elif errors:
        error = f"{len(errors)} dari {len(targets)} lokasi gagal"
    store.mark_status(conn, src.code, src.label, "official", now, error)
    conn.commit()
    return {"ok": not errors, "saved": saved, "errors": errors, "problems": {src.label: error} if error else {}}


def ingest_metar(conn: psycopg.Connection, settings: Settings, fetcher: Fetcher, now: datetime, days_back: int = 2) -> dict:
    stations = sorted({plan.station for plan in resolve_settings(settings).plans.values() if plan.station})
    known = {s.icao for s in settings.stations}
    label = {s.icao: s.status_label for s in settings.stations}
    today = now.astimezone(UTC).date()
    try:
        obs = metar.fetch(fetcher, stations, today - timedelta(days=days_back), today, settings.data_dir, now)
        n = store.save_obs(conn, known, obs)
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        conn.rollback()
        for s in stations:
            store.mark_status(conn, f"metar:{s}", label[s], "observation", now, reason(exc))
        conn.commit()
        log.warning("METAR gagal: %s", exc)
        return {"ok": False, "error": reason(exc), "problems": {label[s]: reason(exc) for s in stations}}
    fresh_after = now - timedelta(hours=3)
    latest: dict[str, datetime] = {}
    for o in obs:
        if o.station not in latest or o.observed_at > latest[o.station]:
            latest[o.station] = o.observed_at
    quiet = {}
    for s in stations:
        last = latest.get(s)
        err = None if last and last >= fresh_after else "tidak ada laporan dalam 3 jam terakhir"
        if err:
            quiet[s] = err
        store.mark_status(conn, f"metar:{s}", label[s], "observation", now, err)
    conn.commit()
    return {"ok": not quiet, "rows": n, "errors": quiet, "problems": {label[s]: err for s, err in quiet.items()}}


def ingest_alerts(conn: psycopg.Connection, fetcher: Fetcher, now: datetime) -> dict:
    """Peringatan yang terbaca disimpan dulu; yang gagal lalu dicatat sebagai galat sumber, bukan dilewati diam-diam."""
    key, label = ALERTS_KEY, ALERTS_LABEL
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT source_url FROM alerts WHERE fetched_at > now() - interval '3 days'")
            known = {r[0] for r in cur.fetchall() if r[0]}
        found = bmkg_alerts.fetch(fetcher, known, now)
        saved = store.save_alerts(conn, found.alerts)
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        conn.rollback()
        store.mark_status(conn, key, label, "official", now, reason(exc))
        conn.commit()
        log.warning("peringatan BMKG gagal: %s", exc)
        return {"ok": False, "error": reason(exc), "problems": {label: reason(exc)}}
    for link, why in found.errors.items():
        log.warning("peringatan BMKG %s gagal dibaca: %s", link, why)
    store.mark_status(conn, key, label, "official", now, found.problem)
    conn.commit()
    return {"ok": found.problem is None, "new": saved, "errors": found.errors, "problems": {label: found.problem} if found.problem else {}}


def run_ingest(conn: psycopg.Connection, settings: Settings, now: datetime | None = None) -> dict:
    """Satu siklus pengambilan dari semua sumber."""
    now = now or datetime.now(UTC)
    ids = load_ids(conn)
    with _fetcher(settings) as fetcher:
        return {
            "models": ingest_models(conn, settings, ids, fetcher, now),
            "bmkg": ingest_bmkg(conn, settings, ids, fetcher, now),
            "alerts": ingest_alerts(conn, fetcher, now),
            "metar": ingest_metar(conn, settings, fetcher, now),
        }


def run_backfill(conn: psycopg.Connection, settings: Settings, days: int = 75, now: datetime | None = None,
                 only: set[str] | None = None, extra_only: bool = False) -> dict:
    """Isi prakiraan lampau (Previous Runs API) dan observasi METAR supaya verifikasi langsung punya data.

    `extra_only` hanya melengkapi kolom tambahan yang masih kosong pada baris yang sudah ada (tekanan, hembusan, jarak
    pandang, CAPE; di stasiun juga awan), tanpa menambah baris atau mengganti nilai.
    """
    now = now or datetime.now(UTC)
    ids = load_ids(conn)
    today = now.date()
    start: date = today - timedelta(days=days)
    out: dict = {"forecast_rows": 0, "obs_rows": 0, "errors": {}}
    with _fetcher(settings) as fetcher:
        targets = [loc for loc in settings.locations if not only or loc.code in only]
        for loc in targets:
            try:
                series = openmeteo.fetch_previous_runs(fetcher, loc, list(settings.models), start, today, settings.data_dir, now, extra_only)
                out["forecast_rows"] += (store.fill_backfill if extra_only else store.save_backfill)(conn, ids, series)
                conn.commit()
                log.info("backfill prakiraan %s: %d deret", loc.code, len(series))
            except Exception as exc:  # noqa: BLE001
                conn.rollback()
                out["errors"][f"prakiraan:{loc.code}"] = reason(exc)
                log.warning("backfill prakiraan %s gagal: %s", loc.code, exc)
        known = {s.icao for s in settings.stations}
        plans = resolve_settings(settings).plans
        for icao in sorted({plans[loc.code].station for loc in targets if plans[loc.code].station}):
            try:
                obs = metar.fetch(fetcher, [icao], start - timedelta(days=1), today, settings.data_dir, now)
                out["obs_rows"] += (store.fill_obs if extra_only else store.save_obs)(conn, known, obs)
                conn.commit()
                log.info("backfill METAR %s: %d laporan", icao, len(obs))
            except Exception as exc:  # noqa: BLE001
                conn.rollback()
                out["errors"][f"metar:{icao}"] = reason(exc)
                log.warning("backfill METAR %s gagal: %s", icao, exc)
            time.sleep(1.0)
    return out
