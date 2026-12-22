"""Matematika blend: fungsi murni di atas array numpy, tanpa DB dan tanpa I/O.

Konvensi: sumbu pertama = model (M). NaN berarti "tidak ada data" dan selalu diabaikan.
"""
from __future__ import annotations

import warnings
from itertools import pairwise

import numpy as np

SHRINK_CASES = 5.0            # penyusutan bias per jam dan klimatologi per blok: bobot nilai acuan setara sekian kasus
CALIBRATION_STRENGTH = 6.0    # penyusutan kalibrasi ke identitas, setara sekian kasus


def nanmean(a: np.ndarray, axis: int | None = None):
    """np.nanmean yang diam (NaN) bila tidak ada satu nilai pun."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmean(a, axis=axis)


def wmean(x: np.ndarray, w: np.ndarray) -> np.ndarray:
    """Rata-rata berbobot sepanjang sumbu model; bobot dinormalkan ulang di antara model yang punya data."""
    w = np.asarray(w, dtype=float).reshape((-1,) + (1,) * (x.ndim - 1))
    ok = np.isfinite(x) & (w > 0)
    wsum = np.where(ok, w, 0.0).sum(axis=0)
    total = np.where(ok, x * w, 0.0).sum(axis=0)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(wsum > 0, total / wsum, np.nan)


def wstd(x: np.ndarray, w: np.ndarray) -> np.ndarray:
    """Simpangan baku berbobot antarmodel (NaN bila kurang dari 2 model)."""
    mean = wmean(x, w)
    wb = np.asarray(w, dtype=float).reshape((-1,) + (1,) * (x.ndim - 1))
    ok = np.isfinite(x) & (wb > 0)
    wsum = np.where(ok, wb, 0.0).sum(axis=0)
    var = np.where(ok, wb * (x - mean) ** 2, 0.0).sum(axis=0)
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.sqrt(var / wsum)
    return np.where(ok.sum(axis=0) >= 2, out, np.nan)


def count_models(x: np.ndarray, w: np.ndarray) -> np.ndarray:
    wb = np.asarray(w, dtype=float).reshape((-1,) + (1,) * (x.ndim - 1))
    return (np.isfinite(x) & (wb > 0)).sum(axis=0)


def hourly_bias(fc: np.ndarray, obs: np.ndarray, shrink: float = SHRINK_CASES) -> np.ndarray:
    """Bias (prakiraan − observasi) per model per slot jam, disusutkan ke 0 bila sampel sedikit.

    fc: (M, D, 24), obs: (D, 24) → (M, 24)
    """
    err = fc - obs[None]
    ok = np.isfinite(err)
    n = ok.sum(axis=1)
    total = np.where(ok, err, 0.0).sum(axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        mean = np.where(n > 0, total / n, 0.0)
    return mean * (n / (n + shrink))


def mae(fc: np.ndarray, obs: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """MAE per model dan jumlah pasangan. fc: (M, ...), obs: (...)."""
    err = np.abs(fc - obs[None])
    ok = np.isfinite(err)
    n = ok.reshape(ok.shape[0], -1).sum(axis=1)
    total = np.where(ok, err, 0.0).reshape(ok.shape[0], -1).sum(axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(n > 0, total / n, np.nan), n


def normalize(w: np.ndarray) -> np.ndarray:
    w = np.where(np.isfinite(w) & (w > 0), w, 0.0)
    s = w.sum()
    return w / s if s > 0 else w


def inverse_error_weights(err: np.ndarray, n: np.ndarray, min_n: int, power: float = 1.0) -> np.ndarray:
    """Bobot ∝ 1/galat^power. Model dengan sampel < min_n mendapat bobot 0."""
    with np.errstate(invalid="ignore", divide="ignore"):
        w = np.where(np.isfinite(err) & (err > 0) & (n >= min_n), 1.0 / np.maximum(err, 1e-6) ** power, 0.0)
    return normalize(w)


def brier(prob: np.ndarray, obs: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Skor Brier per baris model dan jumlah pasangan. prob: (M, ...), obs: (...)."""
    sq = (prob - obs[None]) ** 2
    ok = np.isfinite(sq)
    n = ok.reshape(ok.shape[0], -1).sum(axis=1)
    total = np.where(ok, sq, 0.0).reshape(ok.shape[0], -1).sum(axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(n > 0, total / n, np.nan), n


def base_rate(obs: np.ndarray) -> float:
    ok = np.isfinite(obs)
    return float(obs[ok].mean()) if ok.any() else float("nan")


def block_climatology(obs: np.ndarray, shrink: float = SHRINK_CASES) -> np.ndarray:
    """(D, 8) → (8,): porsi hujan tiap blok jam, disusutkan ke porsi semua blok bila sampelnya sedikit.

    Hujan di sini punya siklus harian yang kuat, jadi satu angka untuk semua jam terlalu mudah dikalahkan.
    """
    ok = np.isfinite(obs)
    return (np.where(ok, obs, 0.0).sum(axis=0) + shrink * base_rate(obs)) / (ok.sum(axis=0) + shrink)


def skill_weights(bs: np.ndarray, n: np.ndarray, rate: float, min_n: int, floor: float = 0.05) -> np.ndarray:
    """Bobot ∝ skill Brier terhadap klimatologi (minimal `floor`). Bila klimatologi tak informatif → bobot rata."""
    eligible = np.isfinite(bs) & (n >= min_n)
    ref = rate * (1.0 - rate) if np.isfinite(rate) else float("nan")
    if not np.isfinite(ref) or ref < 1e-3:
        return normalize(np.where(eligible, 1.0, 0.0))
    skill = 1.0 - bs / ref
    return normalize(np.where(eligible, np.maximum(skill, floor), 0.0))


def vote(events: np.ndarray, w: np.ndarray) -> np.ndarray:
    """Porsi berbobot model yang memprakirakan kejadian. events: (M, ...) berisi 0/1/NaN."""
    return wmean(events, w)


CAL_EDGES = (0.0, 0.2, 0.4, 0.6, 0.8, 1.0)


def fit_calibration(prob: np.ndarray, obs: np.ndarray, strength: float = CALIBRATION_STRENGTH) -> dict:
    """Kalibrasi per kelompok peluang, disusutkan ke identitas dan dipaksa monoton naik (PAVA)."""
    ok = np.isfinite(prob) & np.isfinite(obs)
    p, o = prob[ok], obs[ok]
    xs, ys, ws = [], [], []
    for lo, hi in pairwise(CAL_EDGES):
        last = hi >= 1.0
        sel = (p >= lo) & ((p <= hi) if last else (p < hi))
        n = int(sel.sum())
        x = float(p[sel].mean()) if n else (lo + hi) / 2
        y = (float(o[sel].sum()) + strength * x) / (n + strength)
        xs.append(x), ys.append(y), ws.append(n + strength)
    # pool-adjacent-violators
    blocks = [[y, w, 1] for y, w in zip(ys, ws)]
    i = 0
    while i < len(blocks) - 1:
        if blocks[i][0] > blocks[i + 1][0] + 1e-12:
            y1, w1, c1 = blocks[i]
            y2, w2, c2 = blocks[i + 1]
            blocks[i : i + 2] = [[(y1 * w1 + y2 * w2) / (w1 + w2), w1 + w2, c1 + c2]]
            i = max(i - 1, 0)
        else:
            i += 1
    mono = [b[0] for b in blocks for _ in range(b[2])]
    return {"x": [round(v, 4) for v in xs], "y": [round(v, 4) for v in mono], "n": int(ok.sum())}


IDENTITY_CAL = {"x": [0.0, 1.0], "y": [0.0, 1.0], "n": 0}


def apply_calibration(prob: np.ndarray, cal: dict, lo: float = 0.02, hi: float = 0.98) -> np.ndarray:
    """Petakan peluang mentah lewat tabel kalibrasi (datar di luar titik terluar)."""
    out = np.interp(np.nan_to_num(prob, nan=0.0), cal["x"], cal["y"])
    return np.where(np.isfinite(prob), np.clip(out, lo, hi), np.nan)


def contingency(pred: np.ndarray, obs: np.ndarray) -> dict:
    """Skor kategori untuk prakiraan 0/1."""
    ok = np.isfinite(pred) & np.isfinite(obs)
    p, o = pred[ok] >= 0.5, obs[ok] >= 0.5
    hits, misses = int((p & o).sum()), int((~p & o).sum())
    fa, cn = int((p & ~o).sum()), int((~p & ~o).sum())
    n = hits + misses + fa + cn

    def ratio(a, b):
        return a / b if b else None

    return {
        "n": n,
        "csi": ratio(hits, hits + misses + fa),
        "pod": ratio(hits, hits + misses),
        "far": ratio(fa, hits + fa),
        "acc": ratio(hits + cn, n),
    }


def circular_mean_deg(x: np.ndarray) -> np.ndarray:
    """Rata-rata arah (derajat) sepanjang sumbu model."""
    rad = np.deg2rad(x)
    ok = np.isfinite(rad)
    s = np.where(ok, np.sin(rad), 0.0).sum(axis=0)
    c = np.where(ok, np.cos(rad), 0.0).sum(axis=0)
    out = (np.rad2deg(np.arctan2(s, c)) + 360.0) % 360.0
    return np.where(ok.any(axis=0), out, np.nan)
