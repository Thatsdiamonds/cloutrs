"""Memuat data dari DB menjadi kisi (hari lokal × 24 slot jam) untuk verifikasi dan blend.

Slot k pada hari d = waktu berlaku d 00:00 WIB + (k+1) jam, yaitu jam yang berakhir pada saat itu.
Dengan begitu hujan harian = jumlah 24 slot, dan blok 3 jam ke-j = slot 3j..3j+2.
"""
from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

import numpy as np
import psycopg

from clout.config import MAX_LEAD_H, RAIN_3H_MM, RAIN_DAILY_MM, WIB
from clout.sources.metar import is_rain

MIN_HOURS_PER_DAY = 22      # jam prakiraan minimal agar jumlah harian dipakai
MIN_REPORTS_PER_DAY = 20    # laporan METAR minimal agar hari dinilai
MIN_REPORTS_PER_BLOCK = 2

# Urutan pilihan entri sumber resmi menurut jam ke- dalam blok 3 jam: jam ke-1, lalu ke-2, lalu awal blok.
OFFICIAL_HOUR_RANK = {1: 0, 2: 1, 0: 2}


def day_start(day: date) -> datetime:
    return datetime(day.year, day.month, day.day, tzinfo=WIB)


@dataclass(frozen=True)
class OfficialEntry:
    """Satu entri prakiraan sumber resmi (BMKG) yang punya kategori hujan."""
    valid_at: datetime
    issued_at: datetime
    rain: int
    wx: str | None = None
    values: dict[str, float | None] = field(default_factory=dict)     # t, rh, precip, ws, wd, tcc


@dataclass
class Grid:
    """Prakiraan untuk beberapa hari lokal berurutan."""
    days: list[date]
    models: list[str]
    T: np.ndarray                 # (M, D, 24) suhu
    P: np.ndarray                 # (M, D, 24) hujan per jam
    X: dict[str, np.ndarray] = field(default_factory=dict)   # variabel lain: rh, ws, wd, tcc → (M, D, 24)
    B: np.ndarray | None = None   # (M, D, 24) lead bucket tiap nilai (hanya kisi live)
    cat3: np.ndarray | None = None  # (D, 8) kategori hujan sumber resmi (BMKG) per blok
    wx3: list[list[str | None]] | None = None                # (D, 8) deskripsi cuaca BMKG
    issued: dict[str, datetime] = field(default_factory=dict)
    official: dict[tuple[int, int], OfficialEntry] = field(default_factory=dict)    # (hari, blok) → entri asal cat3 dan wx3

    @property
    def times(self) -> np.ndarray:
        """(D, 24) waktu berlaku sebagai epoch detik."""
        base = np.array([int(day_start(d).timestamp()) for d in self.days], dtype=np.int64)
        return base[:, None] + (np.arange(24, dtype=np.int64)[None, :] + 1) * 3600

    @property
    def block_starts(self) -> np.ndarray:
        base = np.array([int(day_start(d).timestamp()) for d in self.days], dtype=np.int64)
        return base[:, None] + np.arange(8, dtype=np.int64)[None, :] * 10800


@dataclass
class Truth:
    """Observasi pada kisi yang sama. Hujan = ada laporan hujan atau gerimis di stasiun; takarannya (mm) tidak dilaporkan."""
    To: np.ndarray                # (D, 24) suhu pada waktu berlaku
    O3: np.ndarray                # (D, 8) hujan tercatat per blok 3 jam (0/1/NaN)
    Od: np.ndarray                # (D,) hujan tercatat per hari (0/1/NaN)


def block_sums(P: np.ndarray) -> np.ndarray:
    """(…, D, 24) → (…, D, 8); NaN bila ada jam yang kosong dalam blok."""
    shaped = P.reshape(P.shape[:-1] + (8, 3))
    return shaped.sum(axis=-1)      # NaN menjalar dengan sendirinya


def min_hours(n_hours: int) -> int:
    """Jam prakiraan minimal untuk rentang `n_hours` jam, sebanding dengan syarat satu hari penuh (22 dari 24)."""
    return -(-MIN_HOURS_PER_DAY * n_hours // 24)


def window_sums(P: np.ndarray) -> np.ndarray:
    """(…, jam) → (…): jumlah satu rentang jam; NaN bila jam yang terisi kurang dari `min_hours`."""
    enough = np.isfinite(P).sum(axis=-1) >= min_hours(P.shape[-1])
    return np.where(enough, np.nansum(P, axis=-1), np.nan)


def day_sums(P: np.ndarray) -> np.ndarray:
    """(…, D, 24) → (…, D); butuh minimal MIN_HOURS_PER_DAY jam."""
    return window_sums(P)


def events(amount: np.ndarray, threshold: float) -> np.ndarray:
    return np.where(np.isfinite(amount), (amount >= threshold).astype(float), np.nan)


def rain_events(P: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Kejadian hujan menurut prakiraan: (blok 3 jam, harian)."""
    return events(block_sums(P), RAIN_3H_MM), events(day_sums(P), RAIN_DAILY_MM)


def _slot(valid_at: datetime, first: datetime, n_days: int) -> tuple[int, int] | None:
    hours = (valid_at - first).total_seconds() / 3600 - 1
    if hours < 0 or hours != int(hours):
        return None
    d, k = divmod(int(hours), 24)
    return (d, k) if d < n_days else None


def reduce_official(entries: Iterable[OfficialEntry], first: datetime, n_days: int) -> dict[tuple[int, int], OfficialEntry]:
    """Satu entri sumber resmi untuk tiap blok 3 jam WIB: (hari, blok) → entri.

    1. Hanya terbitan terbaru yang punya entri di blok itu yang dipakai, menurut waktu terbit.
    2. Di antara entri terbitan itu dipilih jam ke-1 dalam blok, lalu jam ke-2, lalu awal blok. Laporan stasiun yang
       dicocokkan dengan blok tersebar dari awal blok sampai 2,5 jam sesudahnya, jadi jam ke-1 paling dekat ke tengahnya.

    BMKG mengirim satu entri per 3 jam dan jamnya bergeser antarpengambilan, sehingga satu terbitan bisa menyimpan entri
    dari beberapa pengambilan. Waktu ambil tiap entri tidak tersimpan (yang ada hanya waktu ambil terakhir per
    terbitan) dan semuanya berasal dari analisis yang sama, jadi entri-entri itu diperlakukan setara. Aturan "hujan bila
    ada satu yang hujan" sengaja tidak dipakai: hasilnya makin basah setiap kali pengambilan bertambah.
    """
    def rank(e: OfficialEntry) -> tuple:
        return -e.issued_at.timestamp(), OFFICIAL_HOUR_RANK[int((e.valid_at - first).total_seconds() // 3600) % 3], e.valid_at

    out: dict[tuple[int, int], OfficialEntry] = {}
    for e in entries:
        d, h = divmod(int((e.valid_at - first).total_seconds() // 3600), 24)
        if not 0 <= d < n_days:
            continue
        kept = out.get((d, h // 3))
        if kept is None or rank(e) < rank(kept):
            out[(d, h // 3)] = e
    return out


def _load_official(
    conn: psycopg.Connection, location_id: int, official_id: int, first: datetime, n_days: int, bucket: int | None,
) -> dict[tuple[int, int], OfficialEntry]:
    sql = (
        "SELECT valid_at, lead_h, rain, wx, t, rh, precip, ws, wd, tcc FROM forecast_values "
        "WHERE location_id = %s AND source_id = %s AND valid_at >= %s AND valid_at < %s AND rain IS NOT NULL"
    )
    args: list = [location_id, official_id, first, first + timedelta(days=n_days)]
    if bucket is not None:
        sql += " AND lead_bucket = %s"
        args.append(bucket)
    with conn.cursor() as cur:
        cur.execute(sql + " ORDER BY valid_at, lead_h", args)
        return reduce_official(
            (OfficialEntry(valid_at, valid_at - timedelta(hours=lead_h), int(rain), wx, dict(zip(("t", "rh", "precip", "ws", "wd", "tcc"), rest)))
             for valid_at, lead_h, rain, wx, *rest in cur),
            first, n_days)


def load_forecast(
    conn: psycopg.Connection, location_id: int, source_ids: dict[str, int], days: list[date], bucket: int | None,
    official_id: int | None = None,
) -> Grid:
    """bucket=None → nilai paling baru untuk tiap waktu berlaku (bucket terkecil yang ada), untuk kisi live.

    Nilai berjarak 72 jam atau lebih hanya tersimpan untuk mengenali model yang macet dan tidak pernah dimuat.

    Sumber resmi (`official_id`) diringkas per blok oleh `reduce_official`, sama untuk kisi live dan kisi verifikasi.
    """
    models = list(source_ids)
    M, D = len(models), len(days)
    T = np.full((M, D, 24), np.nan)
    P = np.full((M, D, 24), np.nan)
    X = {v: np.full((M, D, 24), np.nan) for v in ("rh", "ws", "wd", "tcc")}
    B = np.full((M, D, 24), np.nan)
    cat3 = np.full((D, 8), np.nan)
    wx3: list[list[str | None]] = [[None] * 8 for _ in range(D)]
    if not D:
        return Grid(days, models, T, P, X, B, cat3, wx3)
    first = day_start(days[0])
    last = day_start(days[-1]) + timedelta(days=1)
    index = {sid: i for i, sid in enumerate(source_ids.values())}
    where = "location_id = %s AND source_id = ANY(%s) AND valid_at > %s AND valid_at <= %s"
    args: list = [location_id, list(index), first, last]
    if bucket is None:
        sql = (
            "SELECT DISTINCT ON (source_id, valid_at) source_id, valid_at, t, precip, rh, ws, wd, tcc, lead_bucket "
            f"FROM forecast_values WHERE {where} AND lead_h < %s ORDER BY source_id, valid_at, lead_bucket"
        )
        args.append(MAX_LEAD_H)
    else:
        sql = (
            f"SELECT source_id, valid_at, t, precip, rh, ws, wd, tcc, lead_bucket FROM forecast_values WHERE {where} "
            "AND lead_bucket = %s ORDER BY source_id, valid_at"
        )
        args.append(bucket)
    with conn.cursor() as cur:
        cur.execute(sql, args)
        for sid, valid_at, t, precip, rh, ws, wd, tcc, lb in cur:
            slot = _slot(valid_at, first, D)
            if slot is None:
                continue
            m, (d, k) = index[sid], slot
            if t is not None:
                T[m, d, k] = t
            if precip is not None:
                P[m, d, k] = precip
            for name, val in (("rh", rh), ("ws", ws), ("wd", wd), ("tcc", tcc)):
                if val is not None:
                    X[name][m, d, k] = val
            B[m, d, k] = lb
    official = _load_official(conn, location_id, official_id, first, D, bucket) if official_id else {}
    for (d, j), entry in official.items():
        cat3[d, j], wx3[d][j] = entry.rain, entry.wx
    return Grid(days, models, T, P, X, B, cat3, wx3, official=official)


def observed_rain(stored: int | None, raw_wx: str | None) -> int | None:
    """Hujan tercatat untuk satu baris `observations`, dihitung dari kode cuaca mentahnya.

    Kolom `rain` hanya menandai apakah laporannya memuat pengamatan cuaca: isinya bisa berasal dari definisi hujan yang
    lebih lama, sedangkan kode mentah tidak berubah.
    """
    return None if stored is None else is_rain(raw_wx)


def load_truth(conn: psycopg.Connection, station: str | None, days: list[date]) -> Truth:
    D = len(days)
    To = np.full((D, 24), np.nan)
    O3 = np.full((D, 8), np.nan)
    Od = np.full(D, np.nan)
    if not station or not D:
        return Truth(To, O3, Od)
    first = day_start(days[0])
    last = day_start(days[-1]) + timedelta(days=1)
    n3 = np.zeros((D, 8), dtype=int)
    r3 = np.zeros((D, 8), dtype=int)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT observed_at, t, rain, raw_wx FROM observations WHERE station = %s AND observed_at >= %s AND observed_at <= %s ORDER BY observed_at",
            (station, first, last),
        )
        for observed_at, t, stored, raw_wx in cur:
            rain = observed_rain(stored, raw_wx)
            if t is not None and observed_at.minute == 0:
                slot = _slot(observed_at, first, D)
                if slot is not None:
                    To[slot] = t
            off = (observed_at - first).total_seconds() / 3600
            d, h = divmod(int(off), 24)
            if 0 <= off and d < D and rain is not None:
                n3[d, h // 3] += 1
                r3[d, h // 3] += rain
    O3 = np.where(n3 >= MIN_REPORTS_PER_BLOCK, (r3 > 0).astype(float), np.nan)
    Od = np.where(n3.sum(axis=1) >= MIN_REPORTS_PER_DAY, (r3.sum(axis=1) > 0).astype(float), np.nan)
    return Truth(To, O3, Od)


def local_days(first: date, last: date) -> list[date]:
    return [first + timedelta(days=i) for i in range((last - first).days + 1)]
