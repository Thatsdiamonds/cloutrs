"""Peringatan dini cuaca BMKG (RSS + CAP 1.2), disaring ke provinsi cakupan Clout."""
from __future__ import annotations

import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import UTC, datetime

from clout.http import Fetcher, FetchError

FEED_URL = "https://www.bmkg.go.id/alerts/nowcast/id"
PROVINCES = ("Jawa Timur", "Jawa Tengah", "Yogyakarta")
MAX_DETAILS = 12
_CAP = "{urn:oasis:names:tc:emergency:cap:1.2}"


@dataclass(slots=True)
class Alert:
    cap_id: str
    event: str
    headline: str
    description: str | None
    severity: str | None
    urgency: str | None
    onset: datetime | None
    expires: datetime | None
    areas: list[str] = field(default_factory=list)
    polygons: list[list[list[float]]] = field(default_factory=list)   # cincin [lon, lat]
    source_url: str | None = None
    raw: str | None = None


def _root(text: str) -> ET.Element:
    if "<!DOCTYPE" in text or "<!ENTITY" in text:
        raise FetchError("XML berisi DOCTYPE/ENTITY, ditolak")
    try:
        return ET.fromstring(text)
    except ET.ParseError as exc:
        raise FetchError(f"XML rusak ({exc})") from exc


def parse_feed(text: str) -> list[tuple[str, str]]:
    """(judul, tautan CAP) untuk item yang menyebut provinsi cakupan."""
    out = []
    for item in _root(text).iter("item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        if link.startswith("https://") and any(p.lower() in title.lower() for p in PROVINCES):
            out.append((title, link))
    return out


def _time(text: str | None) -> datetime | None:
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.strip())
    except ValueError:
        return None
    return dt.astimezone(UTC) if dt.tzinfo else dt.replace(tzinfo=UTC)


def _ring(text: str) -> list[list[float]]:
    """CAP menulis 'lat,lon lat,lon ...'; keluaran [lon, lat]."""
    ring = []
    for pair in text.split():
        try:
            lat, lon = (float(x) for x in pair.split(",")[:2])
        except ValueError:
            continue
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            ring.append([round(lon, 3), round(lat, 3)])
    return ring if len(ring) >= 4 else []


def parse_cap(text: str, source_url: str | None = None) -> Alert:
    root = _root(text)
    cap_id = (root.findtext(f"{_CAP}identifier") or "").strip()
    info = root.find(f"{_CAP}info")
    if not cap_id or info is None:
        raise FetchError("CAP tanpa identifier atau info")

    def get(tag: str) -> str | None:
        value = info.findtext(f"{_CAP}{tag}")
        return value.strip() if value and value.strip() else None

    areas, polygons = [], []
    for area in info.iter(f"{_CAP}area"):
        desc = (area.findtext(f"{_CAP}areaDesc") or "").strip()
        if desc:
            areas.append(desc)
        for poly in area.iter(f"{_CAP}polygon"):
            ring = _ring(poly.text or "")
            if ring:
                polygons.append(ring)
    return Alert(
        cap_id=cap_id, event=get("event") or "", headline=get("headline") or "", description=get("description"),
        severity=get("severity"), urgency=get("urgency"), onset=_time(get("onset") or get("effective")),
        expires=_time(get("expires")), areas=areas, polygons=polygons, source_url=source_url, raw=text,
    )


def fetch(fetcher: Fetcher, known_urls: set[str]) -> list[Alert]:
    """Ambil feed, lalu detail CAP hanya untuk peringatan yang belum tersimpan."""
    feed = fetcher.get(FEED_URL, retries=2).decode("utf-8", errors="replace")
    alerts = []
    for _, link in parse_feed(feed)[:MAX_DETAILS]:
        if link in known_urls:
            continue
        try:
            alerts.append(parse_cap(fetcher.get(link, retries=1).decode("utf-8", errors="replace"), link))
        except FetchError:
            continue
    return alerts
