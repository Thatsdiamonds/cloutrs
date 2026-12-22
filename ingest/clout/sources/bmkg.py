"""Prakiraan BMKG per kelurahan (adm4): 3 jam-an, 3 hari, kategori cuaca tanpa curah hujan wajib."""
from __future__ import annotations

import json
from datetime import UTC, datetime

from clout.config import MAX_LEAD_H, Location
from clout.http import Fetcher, FetchError, archive_raw, content_hash
from clout.records import FcPoint, FcRun, bounded

# Kode cuaca BMKG yang berarti hujan (ringan, sedang, lebat, lokal, petir)
RAIN_CODES = {60, 61, 63, 65, 80, 95, 97}
_RAIN_WORDS = ("hujan", "petir", "gerimis")


def _parse_dt(text) -> datetime | None:
    if not isinstance(text, str):
        return None
    try:
        dt = datetime.fromisoformat(text.strip().replace(" ", "T"))
    except ValueError:
        return None
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _entries(node):
    """Telusuri struktur bersarang dan hasilkan setiap entri yang punya utc_datetime."""
    if isinstance(node, dict):
        if "utc_datetime" in node:
            yield node
        else:
            for value in node.values():
                yield from _entries(value)
    elif isinstance(node, list):
        for item in node:
            yield from _entries(item)


def rain_category(code, desc) -> int | None:
    try:
        if int(code) in RAIN_CODES:
            return 1
    except (TypeError, ValueError):
        code = None
    if isinstance(desc, str) and desc.strip():
        return 1 if any(w in desc.lower() for w in _RAIN_WORDS) else 0
    return None if code is None else 0


def parse(payload: dict, location: str, fetched_at: datetime, raw_key: str | None = None) -> FcRun:
    points: list[FcPoint] = []
    analysis: datetime | None = None
    seen: set[datetime] = set()
    for e in _entries(payload.get("data", payload)):
        valid = _parse_dt(e.get("utc_datetime"))
        if valid is None or valid in seen:
            continue
        seen.add(valid)
        a = _parse_dt(e.get("analysis_date"))
        if a is not None and (analysis is None or a > analysis):
            analysis = a
        desc = e.get("weather_desc")
        points.append(
            FcPoint(
                valid_at=valid,
                t=bounded(e.get("t"), -20.0, 55.0),
                rh=bounded(e.get("hu"), 0.0, 100.0),
                precip=bounded(e.get("tp"), 0.0, 500.0),      # tidak selalu ada
                ws=bounded(e.get("ws"), 0.0, 300.0),
                wd=bounded(e.get("wd_deg"), 0.0, 360.0),
                tcc=bounded(e.get("tcc"), 0.0, 100.0),
                rain=rain_category(e.get("weather"), desc),
                wx=desc.strip() if isinstance(desc, str) and desc.strip() else None,
            )
        )
    if not points:
        raise FetchError("BMKG: tidak ada entri prakiraan dalam respons")
    points.sort(key=lambda p: p.valid_at)
    issued_at = analysis or fetched_at.replace(minute=0, second=0, microsecond=0)
    points = [p for p in points if 0 <= (p.valid_at - issued_at).total_seconds() / 3600 < MAX_LEAD_H]
    if not points:
        raise FetchError("BMKG: semua entri di luar rentang lead")
    digest = content_hash(json.dumps([[p.valid_at.isoformat(), p.t, p.rh, p.tcc, p.ws, p.rain, p.wx] for p in points]))
    return FcRun("bmkg", location, issued_at, analysis is None, fetched_at, digest, points, raw_key)


def fetch(fetcher: Fetcher, loc: Location, url_template: str, data_dir, now: datetime) -> FcRun:
    if not loc.adm4:
        raise FetchError("lokasi tidak punya kode adm4")
    raw = fetcher.get(url_template.format(adm4=loc.adm4), retries=2)
    raw_key = archive_raw(data_dir, "bmkg", f"{loc.code}.json", raw, now)
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise FetchError(f"BMKG: JSON rusak ({exc})") from exc
    if not isinstance(payload, dict):
        raise FetchError("BMKG: bentuk respons tidak dikenal")
    return parse(payload, loc.code, now, raw_key)
