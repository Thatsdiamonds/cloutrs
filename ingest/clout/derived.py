"""Besaran turunan dari suhu, kelembapan, angin, dan kode cuaca. Fungsi murni; NaN berarti tidak ada data.

Kelembapan dan angin belum pernah dicocokkan dengan stasiun, jadi semua hasil di sini (kecuali `is_thunder`, yang hanya
membaca laporan stasiun) belum diverifikasi.
"""
from __future__ import annotations

import numpy as np

from clout import blendmath as bm

KMH_PER_KNOT = 1.852
M_PER_FOOT = 0.3048
# Batas bawah skala Beaufort 1–6 dalam km/jam, diletakkan di antara dua angka knot bulat karena METAR memakai knot bulat.
WIND_EDGES_KMH = tuple(round(knots * KMH_PER_KNOT, 1) for knots in (0.5, 3.5, 6.5, 10.5, 16.5, 21.5))
# METAR melaporkan arah per 10°: sektor 30° selalu memuat tiga arah, sektor 22,5° tidak.
SECTOR_DEG = 30


def dew_point(t: np.ndarray, rh: np.ndarray) -> np.ndarray:
    """Titik embun (°C) dengan rumus Magnus, tetapan Alduchov dan Eskridge (1996)."""
    gamma = np.log(np.where(rh > 0, rh, np.nan) / 100) + 17.625 * t / (243.04 + t)
    return 243.04 * gamma / (17.625 - gamma)


def heat_index(t: np.ndarray, rh: np.ndarray) -> np.ndarray:
    """Indeks panas (°C) menurut NWS: regresi Rothfusz beserta koreksinya, rumus sederhana Steadman di bawah 80 °F."""
    f = t * 1.8 + 32
    simple = (0.5 * (f + 61 + (f - 68) * 1.2 + rh * 0.094) + f) / 2
    full = (-42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 6.83783e-3 * f**2 - 5.481717e-2 * rh**2
            + 1.22874e-3 * f**2 * rh + 8.5282e-4 * f * rh**2 - 1.99e-6 * f**2 * rh**2)
    dry = (13 - rh) / 4 * np.sqrt(np.clip(17 - np.abs(f - 95), 0, None) / 17)
    humid = (rh - 85) / 10 * (87 - f) / 5
    full = full - np.where((rh < 13) & (f >= 80) & (f <= 112), dry, 0) + np.where((rh > 85) & (f >= 80) & (f <= 87), humid, 0)
    return (np.where(simple >= 80, full, simple) - 32) / 1.8


def mean_wind(ws: np.ndarray, wd: np.ndarray) -> dict[str, np.ndarray]:
    """Vektor angin rata-rata sepanjang sumbu model, tanpa bobot.

    `u` positif bertiup ke timur, `v` ke utara; `dir` = arah asal. `agreement` = panjang rata-rata vektor arah satuan:
    1 bila semua model searah, 0 bila saling meniadakan.
    """
    rad = np.deg2rad(wd)
    u, v = bm.nanmean(-ws * np.sin(rad), axis=0), bm.nanmean(-ws * np.cos(rad), axis=0)
    speed = np.hypot(u, v)
    origin = np.where(speed > 1e-6, (np.rad2deg(np.arctan2(-u, -v)) + 360) % 360, np.nan)
    agreement = np.hypot(bm.nanmean(np.sin(rad), axis=0), bm.nanmean(np.cos(rad), axis=0))
    return {"u": u, "v": v, "speed": speed, "dir": origin, "agreement": agreement}


def wind_rose(ws: np.ndarray, wd: np.ndarray, start: int, end: int) -> dict:
    """Jumlah kasus per kelas kecepatan × sektor arah. Jumlah semua sel + teduh + arah berubah-ubah = n."""
    ws, wd = np.ravel(ws), np.ravel(wd)
    known = np.isfinite(ws)
    calm = known & (ws < WIND_EDGES_KMH[0])
    steady = known & ~calm & np.isfinite(wd)
    n_sectors = 360 // SECTOR_DEG
    counts = np.zeros((len(WIND_EDGES_KMH), n_sectors), dtype=int)
    speed_class = np.searchsorted(WIND_EDGES_KMH, ws[steady], side="right") - 1
    sector = ((wd[steady] + SECTOR_DEG / 2) // SECTOR_DEG).astype(int) % n_sectors
    np.add.at(counts, (speed_class, sector), 1)
    return {"from": start, "to": end, "sectors": list(range(0, 360, SECTOR_DEG)), "edges_kmh": list(WIND_EDGES_KMH),
            "counts": counts.tolist(), "calm": int(calm.sum()), "variable": int((known & ~calm & ~steady).sum()), "n": int(known.sum())}


def sky_base_m(sky: str | None) -> float | None:
    """Dasar lapisan awan terendah (m) dari notasi METAR 'FEW018 BKN080'; None bila tidak ada lapisan berdasar."""
    bases = [int(layer[-3:]) * 100 * M_PER_FOOT for layer in (sky or "").split() if layer[-3:].isdigit()]
    return min(bases) if bases else None


def is_thunder(wxcodes: str | None) -> int:
    """1 bila stasiun melaporkan guntur (TS) di tempat; di sekitar bandara (VC…) dan yang baru reda (RE…) tidak dihitung."""
    for token in (wxcodes or "").upper().split():
        body = token.lstrip("+-")
        pairs = [body[i:i + 2] for i in range(0, len(body), 2)]
        if pairs[:1] not in (["VC"], ["RE"]) and "TS" in pairs:
            return 1
    return 0


def in_ring(ring: list[list[float]], lat: float, lon: float) -> bool:
    """Apakah titik ada di dalam cincin [lon, lat] (hitung perpotongan garis)."""
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside
