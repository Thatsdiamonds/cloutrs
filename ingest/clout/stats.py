"""Statistik untuk laporan uji: apakah selisih skor dua prakiraan nyata, dan pada kasus mana keduanya dibandingkan.

Fungsi murni di atas array numpy. Sumbu terakhir selalu hari kalender berurutan; NaN = hari tanpa nilai.

Galat prakiraan antarhari saling berkaitan (satu pola cuaca bertahan beberapa hari), jadi hari tidak boleh dianggap
sampel yang berdiri sendiri. Karena itu ada dua uji yang memperhitungkan kaitan antarhari, dan selisih baru disebut
signifikan bila keduanya sepakat.
"""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import numpy as np

BLOCK_DAYS = 7          # panjang blok bootstrap
MIN_DAYS = 14           # dua blok; di bawah ini tidak ada putusan
BOOTSTRAP_N = 4000
ALPHA = 0.05
MIN_COVERAGE = 0.8      # porsi kasus yang harus dimiliki satu sumber agar ikut menentukan kasus bersama

BETTER, WORSE = "lebih baik (signifikan)", "lebih buruk (signifikan)"
UNPROVEN, TOO_FEW = "belum terbukti berbeda", "data kurang"
VERDICTS = (BETTER, UNPROVEN, WORSE, TOO_FEW)

NAN = float("nan")


@dataclass(frozen=True)
class Comparison:
    """Selisih skor harian berpasangan (yang diuji − pembanding); negatif = yang diuji lebih baik."""
    mean: float = NAN
    lo: float = NAN         # selang 95% bootstrap blok
    hi: float = NAN
    p: float = NAN          # nilai p Diebold-Mariano, dua sisi
    n_days: int = 0

    @property
    def verdict(self) -> str:
        if not all(math.isfinite(v) for v in (self.mean, self.lo, self.hi, self.p)):
            return TOO_FEW
        if self.p < ALPHA and self.hi < 0:
            return BETTER
        if self.p < ALPHA and self.lo > 0:
            return WORSE
        return UNPROVEN


@dataclass(frozen=True)
class RateGap:
    """Selisih dua proporsi (a − b) dan selang 95% bootstrap blok."""
    gap: float
    lo: float
    hi: float
    n_a: int
    n_b: int


def circular_blocks(n_days: int, rng: np.random.Generator, n: int = BOOTSTRAP_N, block: int = BLOCK_DAYS) -> np.ndarray:
    """(n, n_days) indeks hari: potongan `block` hari berurutan yang disambung; akhir deret menyambung ke awal."""
    starts = rng.integers(0, n_days, size=(n, -(-n_days // block)))
    return ((starts[:, :, None] + np.arange(block)) % n_days).reshape(n, -1)[:, :n_days]


def _ratio(num: np.ndarray, den: np.ndarray) -> np.ndarray:
    return np.divide(num, den, out=np.full(np.shape(num), np.nan), where=den > 0)


def _interval(samples: np.ndarray) -> tuple[float, float]:
    """Selang 95%. NaN bila lebih dari 5% ulangan tidak punya data sama sekali."""
    ok = np.isfinite(samples)
    if ok.mean() < 0.95:
        return NAN, NAN
    lo, hi = np.percentile(samples[ok], [2.5, 97.5])
    return float(lo), float(hi)


def student_t_p(t: float, df: int) -> float:
    """Nilai p dua sisi sebaran Student t, lewat integral numerik (x = √df · tan θ)."""
    theta = np.linspace(math.atan(abs(t) / math.sqrt(df)), math.pi / 2, 4001)
    const = math.exp(math.lgamma((df + 1) / 2) - math.lgamma(df / 2)) / math.sqrt(math.pi)
    return min(1.0, 2.0 * const * float(np.trapezoid(np.cos(theta) ** (df - 1), theta)))


def diebold_mariano(diff: np.ndarray, h: int) -> tuple[float, float]:
    """Statistik Diebold-Mariano dengan koreksi sampel kecil Harvey-Leybourne-Newbold dan nilai p Student t.

    h = jarak prakiraan dalam langkah hari: kaitan sampai h − 1 hari diperhitungkan. Hari kosong tidak menyumbang
    apa pun, tetapi jarak hari di sekitarnya tetap jarak kalender. Taksiran ragam yang biasa bisa bernilai negatif bila
    hari berurutan berkaitan terbalik; saat itu dipakai bobot Bartlett, yang tidak pernah negatif. (NaN, NaN) bila
    ragamnya tetap nol, misalnya selisih yang sama persis setiap hari.
    """
    ok = np.isfinite(diff)
    n = int(ok.sum())
    if n <= h:
        return NAN, NAN
    mean = float(diff[ok].mean())
    e = np.where(ok, diff - mean, 0.0)
    lags = [float(e[k:] @ e[:-k]) for k in range(1, h)]
    own = float(e @ e)
    var = (own + 2.0 * sum(lags)) / n**2
    if var <= 0:
        var = (own + 2.0 * sum((1 - k / h) * c for k, c in enumerate(lags, 1))) / n**2
    if own / n <= 1e-18 or var <= 0:
        return NAN, NAN
    t = mean / math.sqrt(var) * math.sqrt((n + 1 - 2 * h + h * (h - 1) / n) / n)
    return t, student_t_p(t, n - 1)


def compare(diff: np.ndarray, h: int, rng: np.random.Generator) -> Comparison:
    """Uji selisih skor harian berpasangan dengan bootstrap blok 7 hari dan Diebold-Mariano."""
    ok = np.isfinite(diff)
    n = int(ok.sum())
    if n < MIN_DAYS:
        return Comparison(n_days=n)
    _, p = diebold_mariano(diff, h)
    idx = circular_blocks(diff.size, rng)
    lo, hi = _interval(_ratio(np.where(ok, diff, 0.0)[idx].sum(axis=1), ok[idx].sum(axis=1)))
    return Comparison(float(diff[ok].mean()), lo, hi, p, n)


def rate(hit: np.ndarray, member: np.ndarray, rng: np.random.Generator) -> tuple[int, float, float, float]:
    """(jumlah, proporsi, batas bawah, batas atas) untuk kasus anggota. Deret (K, D) diacak bersama menurut harinya."""
    n = int(member.sum())
    if not n:
        return 0, NAN, NAN, NAN
    good, size = (hit & member).sum(axis=0), member.sum(axis=0)
    idx = circular_blocks(size.size, rng)
    return n, float(good.sum() / n), *_interval(_ratio(good[idx].sum(axis=1).astype(float), size[idx].sum(axis=1)))


def rate_gap(hit: np.ndarray, a: np.ndarray, b: np.ndarray, rng: np.random.Generator) -> RateGap:
    """Beda proporsi kelompok a dan b; keduanya diacak dengan hari yang sama. NaN bila salah satunya terlalu kecil."""
    n_a, n_b = int(a.sum()), int(b.sum())
    if min(n_a, n_b) < MIN_DAYS:
        return RateGap(NAN, NAN, NAN, n_a, n_b)
    idx = circular_blocks(hit.shape[-1], rng)

    def share(member: np.ndarray) -> np.ndarray:
        good, size = (hit & member).sum(axis=0), member.sum(axis=0)
        return _ratio(good[idx].sum(axis=1).astype(float), size[idx].sum(axis=1))

    return RateGap(float(hit[a].mean() - hit[b].mean()), *_interval(share(a) - share(b)), n_a, n_b)


def shared_cases(required: Sequence[np.ndarray], optional: Mapping[str, np.ndarray]) -> tuple[np.ndarray, list[str]]:
    """Kasus yang dimiliki semua sumber yang dibandingkan: (topeng, kode sumber opsional yang ikut).

    `required` (observasi, gabungan, pembanding tetap) selalu wajib ada. Sumber opsional yang bolong terlalu banyak
    dikeluarkan dari perbandingan, supaya satu model yang lama mati tidak menghapus kasus milik semua yang lain.
    """
    mask = np.logical_and.reduce([np.isfinite(a) for a in required])
    need = MIN_COVERAGE * mask.sum()
    present = {code: np.isfinite(a) & mask for code, a in optional.items()}
    kept = [code for code, ok in present.items() if ok.sum() >= need and ok.any()]
    return np.logical_and.reduce([mask, *(present[code] for code in kept)]), kept
