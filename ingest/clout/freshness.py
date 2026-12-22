"""Umur data: kapan sebuah sumber dianggap tertinggal, dan model mana yang masih boleh ikut gabungan.

Dua hal yang berbeda diperiksa di sini:
- umur pengambilan: kapan server kita terakhir berhasil membaca sumber itu;
- umur prakiraan: kapan model cuacanya dijalankan. Penyedia bisa terus menjawab dengan prakiraan lama.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta

import numpy as np

from clout import blendmath as bm
from clout import text
from clout.blending import MIN_DAY_MODELS, Params
from clout.config import Source

# Umur pengambilan terakhir yang berhasil agar sebuah sumber masih disebut 'ok'. Siklus berjalan tiap jam dan status
# dihitung tepat setelah pengambilan, jadi sumber yang memang jarang terbit tidak ikut tertandai.
#   prakiraan dan stasiun: 3 jam = dua siklus terlewat; laporan stasiun yang lebih tua juga tidak lagi disebut "sekarang".
#   peringatan dini      : 90 menit = satu siklus terlewat; peringatan BMKG biasanya hanya berlaku 2–3 jam.
FETCH_MAX_AGE = {"model": timedelta(hours=3), "official": timedelta(hours=3), "observation": timedelta(hours=3)}
ALERTS_KEY = "bmkg_alerts"
ALERTS_LABEL = "Peringatan dini BMKG"
ALERTS_MAX_AGE = timedelta(minutes=90)


def fetch_max_age(key: str, role: str) -> timedelta:
    return ALERTS_MAX_AGE if key == ALERTS_KEY else FETCH_MAX_AGE.get(role, timedelta(hours=3))


def hours_ago(age: timedelta, approx: bool = False) -> str:
    """'30 jam lalu', 'sekitar 30 jam lalu', '95 menit lalu'."""
    minutes = age.total_seconds() / 60
    value = f"{text.num(minutes)} menit lalu" if minutes < 120 else f"{text.num(minutes / 60)} jam lalu"
    return f"sekitar {value}" if approx else value


@dataclass(frozen=True)
class Run:
    """Prakiraan terbaru yang tersimpan untuk satu model."""
    issued: datetime
    estimated: bool = False


@dataclass(frozen=True)
class Screen:
    """Hasil pemeriksaan umur prakiraan semua model."""
    reasons: dict[str, str] = field(default_factory=dict)   # kode model tertinggal → sebab siap tampil
    dropped: frozenset[str] = frozenset()                   # model yang tidak ikut gabungan


def screen(models: tuple[Source, ...], runs: dict[str, Run], now: datetime) -> Screen:
    """Tandai model yang prakiraannya terlalu lama, dan keluarkan yang melewati batas kedua.

    Model hanya dikeluarkan bila sisanya cukup untuk membuat gabungan. Kalau hampir semua model tertinggal, semuanya
    tetap dipakai; keadaan itu dinyatakan lewat status sumber, bukan dengan mengosongkan prakiraan.
    """
    known = [m for m in models if m.code in runs]
    age = {m.code: now - runs[m.code].issued for m in known}
    stale = [m for m in known if age[m.code] > timedelta(hours=m.stale_after_h)]
    old = {m.code for m in stale if age[m.code] > timedelta(hours=m.drop_after_h)}
    dropped = frozenset(old) if len(known) - len(old) >= MIN_DAY_MODELS else frozenset()
    reasons = {}
    for m in stale:
        reasons[m.code] = f"prakiraan terakhirnya dibuat {hours_ago(age[m.code], runs[m.code].estimated)}"
        if m.code in dropped:
            reasons[m.code] += ", jadi tidak ikut gabungan"
    return Screen(reasons, dropped)


def without(params: Params, dropped: frozenset[str]) -> Params:
    """Parameter dengan bobot model yang dikeluarkan dijadikan nol dan sisanya dinormalkan ulang."""
    out = np.array([code in dropped for code in params.models], dtype=bool)
    if not out.any():
        return params

    def reweigh(w: np.ndarray) -> np.ndarray:
        kept = np.array(w, dtype=float)
        kept[:out.size][out] = 0.0
        if kept.sum() <= 0:                       # semua bobot ada pada model yang dikeluarkan
            kept[:out.size] = ~out
        return bm.normalize(kept)

    return replace(params, w_t=reweigh(params.w_t), w_r3=reweigh(params.w_r3), w_rd=reweigh(params.w_rd))


def majority_beyond(buckets: np.ndarray, bucket: int) -> np.ndarray:
    """(M, D, 24) → (D, 24): lebih dari separuh model yang punya data sudah mencapai lead bucket itu.

    Bukan nilai tertinggi: satu model yang macet tidak boleh memindahkan semua model lain ke parameter lead lebih jauh.
    """
    have = np.isfinite(buckets)
    return 2 * (have & (np.nan_to_num(buckets, nan=-1.0) >= bucket)).sum(axis=0) > have.sum(axis=0)
