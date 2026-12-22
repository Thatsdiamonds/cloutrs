"""Menyusun envelope dan menulis payload jadi ke DB dan ke disk (cadangan bila DB mati)."""
from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import psycopg

from clout.config import TZ_NAME, UTC_OFFSET_S
from clout.freshness import ALERTS_KEY, ALERTS_LABEL, Screen, fetch_max_age, hours_ago

SCHEMA_VERSION = 1
UPDATE_INTERVAL_S = 3600
STALE_AFTER = timedelta(hours=12)       # sukses terakhir lebih lama dari ini = 'error', bukan 'stale'

ATTRIBUTION = [
    {"name": "BMKG", "url": "https://www.bmkg.go.id", "note": "Prakiraan cuaca dan peringatan dini"},
    {"name": "Open-Meteo", "url": "https://open-meteo.com", "note": "Model global ICON, UKMO, ARPEGE, GFS, ECMWF (CC BY 4.0, non-komersial)"},
    {"name": "Iowa Environmental Mesonet", "url": "https://mesonet.agron.iastate.edu", "note": "Arsip observasi METAR"},
]


def lst(arr, digits: int = 1) -> list:
    """Array numpy → list JSON; NaN menjadi null."""
    out = []
    for v in np.asarray(arr, dtype=float).ravel():
        out.append(round(float(v), digits) if np.isfinite(v) else None)
    return out


def val(v, digits: int = 2):
    if v is None:
        return None
    v = float(v)
    return round(v, digits) if np.isfinite(v) else None


def bits(arr) -> list:
    return [int(v) if np.isfinite(v) else None for v in np.asarray(arr, dtype=float).ravel()]


def ints(arr) -> list[int]:
    return [int(v) for v in np.asarray(arr).ravel()]


def build_health(conn: psycopg.Connection, now: datetime, has_data: bool, labels: dict[str, str] | None = None,
                 models: Screen | None = None) -> dict:
    """Status tiap sumber data.

    `labels` (kunci sumber → nama tampil) menimpa label yang tersimpan saat ingest; `models` = hasil pemeriksaan umur
    prakiraan. Sebuah sumber hanya 'ok' bila pengambilan terakhirnya berhasil, belum lama, dan isinya tidak kedaluwarsa.
    """
    labels, old_runs = labels or {}, models.reasons if models else {}
    with conn.cursor() as cur:
        cur.execute(
            "SELECT source_key, label, role, last_attempt_at, last_success_at, last_error, consecutive_failures "
            "FROM source_status ORDER BY CASE role WHEN 'official' THEN 0 WHEN 'model' THEN 1 ELSE 2 END, source_key"
        )
        rows = cur.fetchall()
    if all(row[0] != ALERTS_KEY for row in rows):
        # Tanpa catatan sama sekali, klien tidak boleh menyimpulkan bahwa tidak ada peringatan.
        rows.append((ALERTS_KEY, ALERTS_LABEL, "official", None, None, "belum pernah diambil", 1))
    sources, models_ok, n_models, bad = [], 0, 0, []
    for key, label, role, attempt, success, error, failures in rows:
        label = labels.get(key, label)
        age = None if success is None else now - success
        if failures == 0 and age is not None and age <= fetch_max_age(key, role):
            state = "stale" if key in old_runs else "ok"
        else:
            state = "stale" if age is not None and age <= STALE_AFTER else "error"
            if failures == 0 and age is not None:
                error = f"pengambilan terakhir yang berhasil {hours_ago(age)}"
        if key in old_runs:                 # galat pengambilan tidak menutupi bahwa isinya sendiri sudah lama
            error = f"{error}; {old_runs[key]}" if error else old_runs[key]
        if role == "model":
            n_models += 1
            models_ok += state == "ok"
        if state != "ok":
            bad.append(label)
        sources.append({
            "id": key, "label": label, "role": role, "state": state,
            "last_success_at": int(success.timestamp()) if success else None,
            "last_attempt_at": int(attempt.timestamp()) if attempt else None,
            "detail": error,
        })
    if not has_data:
        state, message = "empty", "Belum ada data prakiraan."
    elif n_models and models_ok < 2:
        state, message = "stale", "Model cuaca sedang tidak bisa diperbarui; menampilkan data terakhir."
    elif bad:
        state, message = "degraded", "Sebagian sumber data bermasalah: " + ", ".join(bad) + "."
    else:
        state, message = "ok", None
    return {"state": state, "message": message, "sources": sources}


def envelope(kind: str, key: str, data: dict, health: dict, now: datetime) -> dict:
    generated = int(now.timestamp())
    return {
        "schema_version": SCHEMA_VERSION, "kind": kind, "key": key,
        "generated_at": generated, "next_update_at": generated + UPDATE_INTERVAL_S,
        "tz": TZ_NAME, "utc_offset_s": UTC_OFFSET_S,
        "health": health, "attribution": ATTRIBUTION, "data": data,
    }


def payload_path(data_dir: Path, kind: str, key: str) -> Path:
    return data_dir / "payloads" / kind / f"{key or '_'}.json"


def write_payload(conn: psycopg.Connection, data_dir: Path, env: dict) -> None:
    """Tulis ke DB lalu ke disk secara atomik. Payload lama tetap ada bila langkah ini gagal."""
    body = json.dumps(env, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    etag = hashlib.sha1(body.encode("utf-8")).hexdigest()[:20]
    generated = datetime.fromtimestamp(env["generated_at"], UTC)
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO payloads (kind, key, generated_at, etag, body) VALUES (%s, %s, %s, %s, %s) "
            "ON CONFLICT (kind, key) DO UPDATE SET generated_at = EXCLUDED.generated_at, etag = EXCLUDED.etag, body = EXCLUDED.body",
            (env["kind"], env["key"], generated, etag, body),
        )
    path = payload_path(data_dir, env["kind"], env["key"])
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(body, encoding="utf-8")
    tmp.replace(path)
