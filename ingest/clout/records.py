"""Bentuk kanonik: semua sumber dinormalisasi ke rekaman ini sebelum disimpan.

Satuan: t degC, rh %, precip mm (akumulasi jam yang berakhir di valid_at), ws km/jam, wd derajat, tcc %.
Tambahan, kosong bila sumbernya tidak punya: pmsl dan qnh hPa, gust km/jam (tertinggi selama jam yang berakhir di
valid_at), vis m, cape J/kg, awan rendah/menengah/tinggi (lcc, mcc, hcc) %, sky = lapisan awan dalam notasi METAR.
Waktu selalu timezone-aware UTC.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime


@dataclass(slots=True)
class FcPoint:
    valid_at: datetime
    t: float | None = None
    rh: float | None = None
    precip: float | None = None
    ws: float | None = None
    wd: float | None = None
    tcc: float | None = None
    rain: int | None = None      # kategori hujan 0/1, hanya untuk sumber kategori (BMKG)
    wx: str | None = None
    pmsl: float | None = None
    gust: float | None = None
    vis: float | None = None
    cape: float | None = None
    lcc: float | None = None
    mcc: float | None = None
    hcc: float | None = None


@dataclass(slots=True)
class FcRun:
    source: str                  # kode sumber
    location: str                # kode lokasi
    issued_at: datetime
    issued_est: bool
    fetched_at: datetime
    content_hash: str
    points: list[FcPoint] = field(default_factory=list)
    raw_key: str | None = None


@dataclass(slots=True)
class BackfillSeries:
    """Nilai prakiraan lampau untuk satu lead bucket (dari Previous Runs API)."""
    source: str
    location: str
    lead_bucket: int
    points: list[FcPoint] = field(default_factory=list)


@dataclass(slots=True)
class Obs:
    station: str
    observed_at: datetime
    t: float | None = None
    rh: float | None = None
    ws: float | None = None
    wd: float | None = None
    precip: float | None = None
    rain: int | None = None
    raw_wx: str | None = None
    qnh: float | None = None
    gust: float | None = None    # kosong = stasiun tidak menulis hembusan, bukan nol
    vis: float | None = None     # 10000 = "10 km atau lebih"
    sky: str | None = None


def num(value) -> float | None:
    """Angka aman: None untuk kosong, teks 'M', NaN, atau nilai yang tidak masuk akal."""
    if value is None or isinstance(value, bool):
        return None
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f):
        return None
    return f


def bounded(value, lo: float, hi: float) -> float | None:
    """Seperti num(), tetapi nilai di luar rentang fisik dianggap kosong."""
    f = num(value)
    if f is None or f < lo or f > hi:
        return None
    return f
