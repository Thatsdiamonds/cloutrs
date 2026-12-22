"""Peringatan dini cuaca BMKG (RSS + CAP 1.2), disaring ke provinsi cakupan Clout."""
from __future__ import annotations

import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from clout.http import Fetcher, FetchError, reason

FEED_URL = "https://www.bmkg.go.id/alerts/nowcast/id"
PROVINCES = ("Jawa Timur", "Jawa Tengah", "Yogyakarta")
MAX_DETAILS = 12            # peringatan BARU yang dibaca per siklus; sisanya giliran siklus berikutnya
MAX_LIFE = timedelta(hours=6)   # untuk peringatan tanpa waktu berakhir: dua kali masa berlaku terpanjang yang tercatat (3 jam)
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


@dataclass(slots=True)
class Header:
    """Bagian CAP yang menentukan nasib peringatan: jenis pesan dan peringatan yang dirujuknya."""
    cap_id: str
    msg_type: str = "Alert"
    sent: datetime | None = None
    references: list[tuple[str, datetime | None]] = field(default_factory=list)   # (identifier, sent)


@dataclass(slots=True)
class FeedResult:
    alerts: list[Alert] = field(default_factory=list)
    errors: dict[str, str] = field(default_factory=dict)    # tautan CAP → sebab gagal dibaca
    waiting: int = 0                                        # peringatan baru yang belum kebagian giliran

    @property
    def problem(self) -> str | None:
        """Kalimat pendek bila ada peringatan yang belum terbaca; selama itu 'tidak ada peringatan' belum bisa dikatakan."""
        unread = len(self.errors) + self.waiting
        return f"{unread} dari {len(self.alerts) + unread} peringatan baru belum terbaca" if unread else None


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
        return dt.astimezone(UTC) if dt.tzinfo else dt.replace(tzinfo=UTC)
    except (ValueError, OverflowError):         # OverflowError: tanggal di ujung kalender
        return None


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


def _header(root: ET.Element) -> Header:
    refs = []
    for item in (root.findtext(f"{_CAP}references") or "").split():
        parts = item.split(",")                 # 'pengirim,identifier,sent'
        if len(parts) == 3:
            refs.append((parts[1], _time(parts[2])))
    return Header(
        cap_id=(root.findtext(f"{_CAP}identifier") or "").strip(),
        msg_type=(root.findtext(f"{_CAP}msgType") or "").strip() or "Alert",
        sent=_time(root.findtext(f"{_CAP}sent")), references=refs,
    )


def read_header(raw: str | None) -> Header:
    """Header dari CAP yang tersimpan. Isi yang tidak terbaca dianggap peringatan biasa supaya tidak hilang dari layar."""
    try:
        return _header(_root(raw or ""))
    except FetchError:
        return Header("")


def read_certainty(raw: str | None) -> str | None:
    """Tingkat kepastian (CAP `certainty`) dari CAP yang tersimpan; None bila tidak ada atau tidak terbaca."""
    try:
        value = _root(raw or "").findtext(f"{_CAP}info/{_CAP}certainty")
    except FetchError:
        return None
    return (value or "").strip() or None


def _refers_to(ref: tuple[str, datetime | None], alert: Header) -> bool:
    """Identifier BMKG memuat jam berkas dibuka (…2026.12.22.15.33.008 menjadi …16.33.008), jadi tidak tetap.

    Bila tidak persis sama, dipakai bagian yang tetap: kode provinsi, nomor urut, dan waktu kirim. Waktu kirim yang
    berbeda berarti pesan lain, walau identifier-nya sama: pembaruan boleh memakai identifier yang digantikannya.
    """
    ref_id, sent = ref
    if sent is not None and alert.sent is not None and sent != alert.sent:
        return False
    if ref_id == alert.cap_id:
        return True
    return sent is not None and sent == alert.sent and ref_id.split(".")[-2:] == alert.cap_id.split(".")[-2:]


def ended_references(headers: list[Header]) -> list[tuple[str, datetime | None]]:
    """Rujukan yang diakhiri: Cancel membatalkan dan Update menggantikan peringatan yang dirujuknya.

    Rujukan ke identifier milik pesan itu sendiri dilewati: isi lamanya sudah tertimpa saat pesan baru disimpan.
    """
    return [ref for h in headers if h.msg_type in ("Cancel", "Update") for ref in h.references if ref[0] != h.cap_id]


def is_active(alert: Header, onset: datetime | None, expires: datetime | None, fetched_at: datetime,
              ended: list[tuple[str, datetime | None]], now: datetime) -> bool:
    """Apakah peringatan tersimpan masih boleh ditampilkan sebagai peringatan aktif."""
    if alert.msg_type not in ("Alert", "Update"):
        return False
    if any(_refers_to(ref, alert) for ref in ended):
        return False
    return (expires or (onset or alert.sent or fetched_at) + MAX_LIFE) > now


def parse_cap(text: str, source_url: str | None = None) -> Alert:
    root = _root(text)
    header = _header(root)
    cap_id = header.cap_id
    info = root.find(f"{_CAP}info")
    if cap_id and info is None and header.msg_type == "Cancel":     # pembatalan boleh tanpa blok info
        return Alert(cap_id, "", "", None, None, None, None, None, source_url=source_url, raw=text)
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


def fetch(fetcher: Fetcher, known_urls: set[str], now: datetime) -> FeedResult:
    """Ambil feed, lalu detail CAP hanya untuk peringatan yang belum tersimpan.

    Tautan yang sudah dikenal dibuang sebelum batas per siklus dipakai, supaya tidak menghabiskan jatah yang baru.
    Bila yang baru melebihi batas, titik mulainya digeser tiap jam: berkas yang terus gagal dibaca tidak boleh
    menghalangi peringatan sah di belakangnya. Galat apa pun pada satu berkas tidak menghentikan berkas lain.
    """
    feed = fetcher.get(FEED_URL, retries=2).decode("utf-8", errors="replace")
    new = [link for link in dict.fromkeys(link for _, link in parse_feed(feed)) if link not in known_urls]
    out = FeedResult(waiting=max(0, len(new) - MAX_DETAILS))
    if out.waiting:
        start = int(now.timestamp()) // 3600 * MAX_DETAILS % len(new)
        new = new[start:] + new[:start]
    for link in new[:MAX_DETAILS]:
        try:
            out.alerts.append(parse_cap(fetcher.get(link, retries=1).decode("utf-8", errors="replace"), link))
        except Exception as exc:  # noqa: BLE001
            out.errors[link] = reason(exc)
    return out
