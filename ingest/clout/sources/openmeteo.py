"""Open-Meteo: prakiraan model global (live) dan Previous Runs API (backfill)."""
from __future__ import annotations

import json
import math
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

from clout.config import MAX_LEAD_H, Location, Source
from clout.http import Fetcher, FetchError, archive_raw, content_hash
from clout.records import BackfillSeries, FcPoint, FcRun, bounded

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
PREVIOUS_URL = "https://previous-runs-api.open-meteo.com/v1/forecast"
META_URL = "https://api.open-meteo.com/data/{dir}/static/meta.json"

# nama variabel Open-Meteo -> (field kanonik, batas bawah, batas atas)
VARS = {
    "temperature_2m": ("t", -20.0, 55.0),
    "relative_humidity_2m": ("rh", 0.0, 100.0),
    "precipitation": ("precip", 0.0, 500.0),
    "wind_speed_10m": ("ws", 0.0, 300.0),
    "wind_direction_10m": ("wd", 0.0, 360.0),
    "cloud_cover": ("tcc", 0.0, 100.0),
    # Tidak semua model punya: AIFS tanpa hembusan dan CAPE, jarak pandang hanya dari tiga model. Yang tidak ada tetap kosong.
    "pressure_msl": ("pmsl", 850.0, 1100.0),
    "wind_gusts_10m": ("gust", 0.0, 400.0),
    "visibility": ("vis", 0.0, 500_000.0),
    "cape": ("cape", 0.0, 20_000.0),
    "cloud_cover_low": ("lcc", 0.0, 100.0),
    "cloud_cover_mid": ("mcc", 0.0, 100.0),
    "cloud_cover_high": ("hcc", 0.0, 100.0),
}
BACKFILL_VARS = ("temperature_2m", "precipitation")
BACKFILL_EXTRA_VARS = ("pressure_msl", "wind_gusts_10m", "visibility", "cape")      # arsipnya tidak punya awan per lapisan
VALUE_FIELDS = ("t", "rh", "precip", "ws", "wd", "tcc")     # penentu "isi sama": variabel tambahan bisa kosong pada baris lama
DIGEST_FIELDS = tuple(name for name, _, _ in VARS.values())
SAME_VALUE_TOL = 0.01       # nilai di DB disimpan 4 byte; perubahan terkecil dari Open-Meteo 0,1


def _parse_time(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


def _as_list(payload) -> list[dict]:
    if isinstance(payload, dict):
        if payload.get("error"):
            raise FetchError(f"Open-Meteo: {payload.get('reason', 'galat')}")
        return [payload]
    if isinstance(payload, list):
        return payload
    raise FetchError("Open-Meteo: bentuk respons tidak dikenal")


def _series(hourly: dict, var: str, model: str, single_model: bool) -> list:
    key = f"{var}_{model}"
    if key in hourly:
        return hourly[key]
    if single_model and var in hourly:
        return hourly[var]
    return []


def fetch_run_times(fetcher: Fetcher, models: list[Source]) -> dict[str, datetime]:
    """Waktu inisialisasi run terbaru per model. Model tanpa meta tidak ada di hasil."""
    out: dict[str, datetime] = {}
    for m in models:
        if not m.meta_dir:
            continue
        try:
            meta = json.loads(fetcher.get(META_URL.format(dir=m.meta_dir), retries=1, timeout=15))
            out[m.code] = datetime.fromtimestamp(int(meta["last_run_initialisation_time"]), UTC)
        except (FetchError, ValueError, KeyError, TypeError):
            continue
    return out


def estimate_issued(fetched_at: datetime) -> datetime:
    """Perkiraan waktu terbit bila meta tidak tersedia: siklus 6 jam, tersedia ~5 jam kemudian."""
    base = fetched_at.astimezone(UTC) - timedelta(hours=5)
    return base.replace(hour=base.hour - base.hour % 6, minute=0, second=0, microsecond=0)


def _last_hour(issued_at: datetime, now: datetime) -> datetime:
    """Jam berlaku terakhir (tidak termasuk) yang disimpan: 72 jam sejak model dijalankan.

    Prakiraan yang macet tetap disimpan sedikit lebih jauh dari itu, mengikuti jam dinding. Dengan begitu isinya masih bisa
    dicocokkan pada pengambilan berikutnya dan tidak pernah terbaca sebagai prakiraan baru, berapa lama pun macetnya.
    Jam yang jaraknya sudah 72 jam atau lebih tidak dipakai gabungan (lihat dataset.load_forecast). Kelonggaran 6 jam
    membuat model yang terbit sedikit terlambat tidak ikut kena.
    """
    return max(issued_at, estimate_issued(now) - timedelta(hours=6)) + timedelta(hours=MAX_LEAD_H)


def _digest(points: list[FcPoint]) -> str:
    return content_hash(json.dumps([[p.valid_at.isoformat(), *(getattr(p, name) for name in DIGEST_FIELDS)] for p in points]))


def same_values(points: list[FcPoint], stored: dict[datetime, tuple]) -> bool:
    """Apakah semua nilai pada jam berlaku yang sama persis sama dengan yang sudah tersimpan.

    Biasanya puluhan jam yang dicocokkan; jam bersama yang sedikit hanya terjadi setelah pengambilan lama terhenti.
    Itu tetap dipakai: pada pergantian run sungguhan hanya ±10% jam yang keenam variabelnya sama (arsip 22 Des 2026), dan
    bila keliru waktu terbitnya hanya tertahan sampai run berikutnya. Tanpa jam bersama tidak ada yang bisa
    disimpulkan (False).
    """
    shared = [(p, stored[p.valid_at]) for p in points if p.valid_at in stored]
    if not shared:
        return False
    for p, old in shared:
        for name, before in zip(VALUE_FIELDS, old, strict=True):
            after = getattr(p, name)
            if after is None or before is None:
                if after is not before:
                    return False
            elif not math.isclose(after, before, rel_tol=0.0, abs_tol=SAME_VALUE_TOL):
                return False
    return True


def settle_issue_time(run: FcRun, issued_at: datetime, issued_est: bool, stored: dict[datetime, tuple]) -> FcRun:
    """Perbaiki waktu terbit yang hanya diperkirakan dengan membandingkannya dengan run terakhir yang tersimpan.

    Isi yang identik berarti run yang sama, jadi waktu terbitnya tidak boleh ikut maju bersama jam dinding. Isi yang
    berubah boleh memakai perkiraan, tetapi tidak lebih tua daripada run yang sudah tersimpan.
    """
    if not run.issued_est:
        return run
    if same_values(run.points, stored):
        est = issued_est
    elif run.issued_at < issued_at:
        est = True
    else:
        return run
    last = _last_hour(issued_at, run.fetched_at)
    points = [p for p in run.points if issued_at <= p.valid_at < last]
    return replace(run, issued_at=issued_at, issued_est=est, points=points, content_hash=_digest(points))


def fetch_forecast(
    fetcher: Fetcher, locations: list[Location], models: list[Source], data_dir, now: datetime
) -> tuple[list[FcRun], dict[str, str]]:
    """Satu panggilan untuk semua lokasi × model.

    Mengembalikan (daftar run, galat per kode model). Model yang tidak punya data dicatat galatnya,
    model lain tetap diproses.
    """
    params = {
        "latitude": ",".join(f"{loc.lat:.4f}" for loc in locations),
        "longitude": ",".join(f"{loc.lon:.4f}" for loc in locations),
        "hourly": ",".join(VARS),
        "models": ",".join(m.code for m in models),
        "forecast_days": 4,
        "timezone": "UTC",
    }
    raw = fetcher.get(FORECAST_URL, params=params)
    raw_key = archive_raw(data_dir, "open-meteo", "forecast.json", raw, now)
    try:
        blocks = _as_list(json.loads(raw))
    except ValueError as exc:
        raise FetchError(f"Open-Meteo: JSON rusak ({exc})") from exc
    if len(blocks) != len(locations):
        raise FetchError(f"Open-Meteo: {len(blocks)} blok untuk {len(locations)} lokasi")

    issued = fetch_run_times(fetcher, models)
    runs: list[FcRun] = []
    errors: dict[str, str] = {}
    for loc, block in zip(locations, blocks):
        hourly = block.get("hourly") or {}
        times = [_parse_time(t) for t in hourly.get("time", [])]
        for m in models:
            issued_at = issued.get(m.code)
            est = issued_at is None
            if issued_at is None:
                issued_at = estimate_issued(now)
            last = _last_hour(issued_at, now)
            cols = {field: (_series(hourly, var, m.code, len(models) == 1), lo, hi) for var, (field, lo, hi) in VARS.items()}
            points: list[FcPoint] = []
            for i, valid in enumerate(times):
                if not issued_at <= valid < last:
                    continue
                vals = {f: (bounded(col[i], lo, hi) if i < len(col) else None) for f, (col, lo, hi) in cols.items()}
                if vals["t"] is None and vals["precip"] is None:
                    continue
                points.append(FcPoint(valid_at=valid, **vals))
            if not points:
                errors[m.code] = "tidak ada data"
                continue
            runs.append(FcRun(m.code, loc.code, issued_at, est, now, _digest(points), points, raw_key))
    return runs, errors


def fetch_previous_runs(
    fetcher: Fetcher, loc: Location, models: list[Source], start: date, end: date, data_dir, now: datetime, extra_only: bool = False,
) -> list[BackfillSeries]:
    """Prakiraan lampau per lead: variabel polos = run terakhir (bucket 0), previous_dayN = bucket N.

    `extra_only` hanya meminta variabel tambahan, untuk melengkapi arsip yang suhu dan hujannya sudah tersimpan.
    """
    needed = BACKFILL_EXTRA_VARS if extra_only else BACKFILL_VARS       # jam tanpa satu pun dari ini dilewati
    wanted = BACKFILL_EXTRA_VARS if extra_only else (*BACKFILL_VARS, *BACKFILL_EXTRA_VARS)
    hourly = []
    for var in wanted:
        hourly += [var, f"{var}_previous_day1", f"{var}_previous_day2"]
    params = {
        "latitude": f"{loc.lat:.4f}",
        "longitude": f"{loc.lon:.4f}",
        "hourly": ",".join(hourly),
        "models": ",".join(m.code for m in models),
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "timezone": "UTC",
    }
    raw = fetcher.get(PREVIOUS_URL, params=params, timeout=90)
    archive_raw(data_dir, "open-meteo", f"previous_{loc.code}.json", raw, now)
    block = _as_list(json.loads(raw))[0]
    data = block.get("hourly") or {}
    times = [_parse_time(t) for t in data.get("time", [])]
    cutoff = now.replace(minute=0, second=0, microsecond=0)
    out: list[BackfillSeries] = []
    for m in models:
        for bucket, suffix in ((0, ""), (1, "_previous_day1"), (2, "_previous_day2")):
            cols = {var: _series(data, f"{var}{suffix}", m.code, len(models) == 1) for var in wanted}
            series = BackfillSeries(m.code, loc.code, bucket)
            for i, valid in enumerate(times):
                if valid >= cutoff:
                    break
                vals = {var: bounded(col[i], *VARS[var][1:]) if i < len(col) else None for var, col in cols.items()}
                if all(vals[var] is None for var in needed):
                    continue
                series.points.append(FcPoint(valid_at=valid, **{VARS[var][0]: v for var, v in vals.items()}))
            if series.points:
                out.append(series)
    return out
