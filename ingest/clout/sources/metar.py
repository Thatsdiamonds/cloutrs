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
KMH_PER_KNOT = 1.852
HPA_PER_INHG = 33.8638866667
M_PER_MILE = 1609.344
VIS_CAP_M = 10_000          # METAR menulis 9999 untuk "10 km atau lebih"; di atas ini tidak ada angkanya
_LAYERS = {"FEW", "SCT", "BKN", "OVC", "VV"}        # VV = langit tertutup, yang dilaporkan jarak pandang tegaknya
_CLEAR = {"NSC", "NCD", "SKC", "CLR"}
_DATA = ("tmpf", "relh", "sknt", "drct", "p01i", "wxcodes", "alti", "vsby", "gust", "skyc1", "skyc2", "skyc3", "skyc4",
         "skyl1", "skyl2", "skyl3", "skyl4", "metar")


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


def qnh_hpa(alti) -> float | None:
    """Altimeter IEM (inHg, dua desimal) → hPa bulat. METAR di sini memuat hPa bulat, dan pembulatan ini mengembalikannya."""
    inches = bounded(alti, 25.0, 32.5)
    return None if inches is None else float(round(inches * HPA_PER_INHG))


def visibility_m(vsby) -> float | None:
    """Jarak pandang IEM (mil, dua desimal) → meter pada langkah METAR: 50 m, lalu 100 m sejak 800 m, 1 km sejak 5 km."""
    miles = bounded(vsby, 0.0, 100.0)
    if miles is None:
        return None
    m = miles * M_PER_MILE
    step = 50 if m < 800 else 100 if m < 5_000 else 1_000
    return float(min(round(m / step) * step, VIS_CAP_M))


def sky_text(row: dict) -> str | None:
    """Lapisan awan dalam notasi METAR, dasar dalam ratusan kaki; '///' = dasarnya tidak dilaporkan.

    NSC, NCD, SKC, CLR, dan CAVOK disimpan apa adanya: masing-masing berarti tidak ada awan penting yang dilaporkan,
    sedangkan None berarti laporannya tidak memuat kelompok awan.
    """
    layers = []
    for i in range(1, 5):
        cover = (row.get(f"skyc{i}") or "").strip().upper()
        if cover in _CLEAR and not layers:
            return cover
        if cover in _LAYERS:
            base = bounded(row.get(f"skyl{i}"), 0.0, 60_000.0)
            layers.append(cover + ("///" if base is None else f"{round(base / 100):03d}"))
    if layers:
        return " ".join(layers)
    return "CAVOK" if "CAVOK" in (row.get("metar") or "").upper().split() else None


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
        gust = num(row.get("gust"))
        out.append(
            Obs(
                station=row.get("station", "").strip(),
                observed_at=when,
                t=bounded(None if tmpf is None else (tmpf - 32.0) * 5.0 / 9.0, -20.0, 55.0),
                rh=bounded(row.get("relh"), 0.0, 100.0),
                ws=bounded(None if sknt is None else sknt * KMH_PER_KNOT, 0.0, 300.0),
                wd=bounded(row.get("drct"), 0.0, 360.0),
                precip=bounded(None if p01i is None else p01i * 25.4, 0.0, 500.0),
                rain=is_rain(wx),
                raw_wx=wx or None,
                qnh=qnh_hpa(row.get("alti")),
                gust=bounded(None if gust is None else gust * KMH_PER_KNOT, 0.0, 400.0),
                vis=visibility_m(row.get("vsby")),
                sky=sky_text(row),
            )
        )
    return out


def fetch(fetcher: Fetcher, stations: list[str], start: date, end: date, data_dir, now: datetime) -> list[Obs]:
    """Ambil laporan [start, end] (tanggal UTC, inklusif) untuk beberapa stasiun dalam satu permintaan."""
    stop = end + timedelta(days=1)
    params = [("station", s) for s in stations]
    params += [("data", d) for d in _DATA]
    params += [
        ("year1", start.year), ("month1", start.month), ("day1", start.day),
        ("year2", stop.year), ("month2", stop.month), ("day2", stop.day),
        ("tz", "Etc/UTC"), ("format", "onlycomma"), ("latlon", "no"), ("missing", "M"),
        ("report_type", 3), ("report_type", 4),
    ]
    raw = fetcher.get(URL, params=params, timeout=120)
    archive_raw(data_dir, "iem", f"metar_{'-'.join(stations)}.csv", raw, now)
    return parse_csv(raw.decode("utf-8", errors="replace"))
