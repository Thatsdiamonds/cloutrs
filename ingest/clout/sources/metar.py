"""Observasi METAR lewat Iowa Environmental Mesonet (IEM)."""
from __future__ import annotations

import csv
import io
from datetime import UTC, date, datetime, timedelta

from clout.http import Fetcher, FetchError, archive_raw
from clout.records import Obs, bounded, num

URL = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py"
HOST = "mesonet.agron.iastate.edu"
_RAIN = {"RA", "DZ"}


def is_rain(wxcodes: str | None) -> int:
    """1 bila stasiun melaporkan hujan (RA) atau gerimis (DZ) di tempat, berapa pun lebatnya, dengan atau tanpa badai.

    Bukan hujan: guntur tanpa hujan (TS), kejadian di sekitar bandara (VC…), dan hujan yang baru reda (RE…).
    Laporan tanpa kode cuaca berarti tidak ada cuaca yang perlu dilaporkan, jadi dihitung tidak hujan.
    """
    for token in (wxcodes or "").upper().split():
        body = token.lstrip("+-")
        pairs = [body[i:i + 2] for i in range(0, len(body), 2)]     # 'TSRA' → TS, RA
        if pairs[:1] not in (["VC"], ["RE"]) and _RAIN.intersection(pairs):
            return 1
    return 0


def parse_csv(text: str) -> list[Obs]:
    if not text.lstrip().startswith("station,"):
        raise FetchError(f"IEM: respons bukan CSV ({text.strip()[:80]!r})")
    out: list[Obs] = []
    for row in csv.DictReader(io.StringIO(text)):
        try:
            when = datetime.strptime(row["valid"], "%Y-%m-%d %H:%M").replace(tzinfo=UTC)
        except (KeyError, ValueError):
            continue
        wx = (row.get("wxcodes") or "").strip()
        wx = "" if wx == "M" else wx
        tmpf = num(row.get("tmpf"))
        sknt = num(row.get("sknt"))
        p01i = num(row.get("p01i"))
        out.append(
            Obs(
                station=row.get("station", "").strip(),
                observed_at=when,
                t=bounded(None if tmpf is None else (tmpf - 32.0) * 5.0 / 9.0, -20.0, 55.0),
                rh=bounded(row.get("relh"), 0.0, 100.0),
                ws=bounded(None if sknt is None else sknt * 1.852, 0.0, 300.0),
                wd=bounded(row.get("drct"), 0.0, 360.0),
                precip=bounded(None if p01i is None else p01i * 25.4, 0.0, 500.0),
                rain=is_rain(wx),
                raw_wx=wx or None,
            )
        )
    return out


def fetch(fetcher: Fetcher, stations: list[str], start: date, end: date, data_dir, now: datetime) -> list[Obs]:
    """Ambil laporan [start, end] (tanggal UTC, inklusif) untuk beberapa stasiun dalam satu permintaan."""
    stop = end + timedelta(days=1)
    params = [("station", s) for s in stations]
    params += [("data", d) for d in ("tmpf", "relh", "sknt", "drct", "p01i", "wxcodes")]
    params += [
        ("year1", start.year), ("month1", start.month), ("day1", start.day),
        ("year2", stop.year), ("month2", stop.month), ("day2", stop.day),
        ("tz", "Etc/UTC"), ("format", "onlycomma"), ("latlon", "no"), ("missing", "M"),
        ("report_type", 3), ("report_type", 4),
    ]
    raw = fetcher.get(URL, params=params, timeout=120)
    archive_raw(data_dir, "iem", f"metar_{'-'.join(stations)}.csv", raw, now)
    return parse_csv(raw.decode("utf-8", errors="replace"))
