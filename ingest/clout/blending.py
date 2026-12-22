"""Menyetel dan menerapkan blend: koreksi bias, bobot, peluang hujan terkalibrasi, dan keyakinan.

Kode yang sama dipakai untuk blend live, hindcast walk-forward, dan backtest, supaya angka yang
dilaporkan benar-benar menggambarkan apa yang dijalankan.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from clout import blendmath as bm
from clout.config import RAIN_3H_MM, RAIN_DAILY_MM
from clout.dataset import Grid, Truth, block_sums, day_sums, events, window_sums

WINDOW_DAYS = 30        # jendela latih bergulir
MIN_TRAIN_DAYS = 10     # di bawah ini: bobot rata, tanpa koreksi bias
TEMP_POWER = 1.0        # bobot suhu ∝ 1/MAE^power
MIN_T_PAIRS = 72        # pasangan suhu minimal agar model diberi bobot
MIN_RAIN_DAYS = 8
MIN_RAIN_BLOCKS = 40
MIN_OFFICIAL_BLOCKS = 6 # blok BMKG minimal per hari agar kategori harian dipakai; sebanding untuk sisa hari
MIN_DAY_MODELS = 2      # model berprakiraan lengkap minimal agar peluang harian ditampilkan

# Keyakinan (heuristik v0, divalidasi di backtest): 0,6 × kesepakatan + 0,4 × rekam jejak
CONF_HIGH, CONF_MID = 0.66, 0.40
AGREEMENT_WEIGHT, HISTORY_WEIGHT = 0.6, 0.4
BORROWED_FACTOR = 0.5   # rekam jejak yang dipinjam dari lokasi lain hanya dihitung separuh
# Ubah ke 'validated' hanya setelah label terbukti membedakan pada semua lead di backtest, dan bertahan saat datanya bertambah.
CONFIDENCE_STATUS = "experimental"
SPREAD_ZERO_C = 2.0     # sebaran antarmodel yang dianggap "tidak sepakat sama sekali"
MAE_ZERO_C = 2.0
BRIER_ZERO = 0.25       # Brier prakiraan tanpa informasi (selalu 50%)


def confidence_label(value: float | None) -> str | None:
    if value is None or not np.isfinite(value):
        return None
    return "tinggi" if value >= CONF_HIGH else "sedang" if value >= CONF_MID else "rendah"


@dataclass
class Params:
    basis: str                  # 'verified' | 'borrowed' | 'equal'
    models: list[str]
    n_days: int
    bias: np.ndarray            # (M, 24)
    w_t: np.ndarray             # (M,)
    w_r3: np.ndarray            # (M+1,) pemilih = model + sumber resmi (BMKG) di indeks terakhir
    w_rd: np.ndarray            # (M+1,)
    cal3: dict
    cald: dict
    mae_t: np.ndarray           # (M,) MAE suhu setelah koreksi bias, dalam jendela
    hist_t_mae: float           # rekam jejak blend dalam jendela latih
    hist_bs3: float
    hist_bsd: float

    def to_json(self) -> dict:
        def arr(a):
            return [None if not np.isfinite(v) else round(float(v), 4) for v in np.asarray(a).ravel()]

        def val(v):
            return None if not np.isfinite(v) else round(float(v), 4)

        return {
            "basis": self.basis, "models": self.models, "n_days": self.n_days,
            "bias": [arr(row) for row in self.bias], "w_t": arr(self.w_t), "w_r3": arr(self.w_r3), "w_rd": arr(self.w_rd),
            "cal3": self.cal3, "cald": self.cald, "mae_t": arr(self.mae_t),
            "hist_t_mae": val(self.hist_t_mae), "hist_bs3": val(self.hist_bs3), "hist_bsd": val(self.hist_bsd),
        }

    def borrowed(self) -> Params:
        """Versi pinjaman untuk lokasi tanpa stasiun: bobot dan kalibrasi dipakai, koreksi bias tidak."""
        return Params("borrowed", self.models, self.n_days, np.zeros_like(self.bias), self.w_t, self.w_r3, self.w_rd,
                      self.cal3, self.cald, self.mae_t, self.hist_t_mae, self.hist_bs3, self.hist_bsd)


def equal_params(models: list[str]) -> Params:
    m = len(models)
    w = np.full(m, 1.0 / m) if m else np.zeros(0)
    voters = np.append(w, 0.0)
    nan = float("nan")
    return Params("equal", list(models), 0, np.zeros((m, 24)), w, voters, voters.copy(),
                  dict(bm.IDENTITY_CAL), dict(bm.IDENTITY_CAL), np.full(m, nan), nan, nan, nan)


def official_day(cat3: np.ndarray) -> np.ndarray:
    """(D, blok) → (D,): hujan menurut sumber resmi bila ada blok yang hujan; NaN bila blok yang terisi terlalu sedikit."""
    need = -(-MIN_OFFICIAL_BLOCKS * cat3.shape[1] // 8)
    return np.where(np.isfinite(cat3).sum(axis=1) >= need, (np.nansum(cat3, axis=1) > 0).astype(float), np.nan)


def voters(P: np.ndarray, cat3: np.ndarray | None) -> tuple[np.ndarray, np.ndarray]:
    """Kejadian hujan per pemilih: (M+1, D, 8) dan (M+1, D). Baris terakhir = sumber resmi."""
    e3 = events(block_sums(P), RAIN_3H_MM)
    ed = events(day_sums(P), RAIN_DAILY_MM)
    D = P.shape[1]
    if cat3 is None:
        cat3 = np.full((D, 8), np.nan)
    return np.concatenate([e3, cat3[None]], axis=0), np.concatenate([ed, official_day(cat3)[None]], axis=0)


def _fallback(w: np.ndarray, usable: np.ndarray) -> np.ndarray:
    return w if w.sum() > 0 else bm.normalize(usable.astype(float))


def fit(grid: Grid, truth: Truth, sl: slice) -> Params:
    """Setel parameter dari hari-hari dalam `sl`. Tidak menyentuh data di luar irisan itu."""
    T, P = grid.T[:, sl], grid.P[:, sl]
    To, O3, Od = truth.To[sl], truth.O3[sl], truth.Od[sl]
    M = len(grid.models)
    n_days = int((np.isfinite(To).any(axis=1) | np.isfinite(Od)).sum())
    if n_days < MIN_TRAIN_DAYS or M == 0:
        return equal_params(grid.models)

    bias = bm.hourly_bias(T, To)
    Tc = T - bias[:, None, :]
    mae_t, n_t = bm.mae(Tc, To)
    has_t = np.isfinite(T).reshape(M, -1).any(axis=1)
    w_t = _fallback(bm.inverse_error_weights(mae_t, n_t, MIN_T_PAIRS, TEMP_POWER), has_t)

    e3, ed = voters(P, None if grid.cat3 is None else grid.cat3[sl])
    is_model = np.append(np.isfinite(P).reshape(M, -1).any(axis=1), False)
    bs3, n3 = bm.brier(e3, O3)
    bsd, nd = bm.brier(ed, Od)
    w_r3 = _fallback(bm.skill_weights(bs3, n3, bm.base_rate(O3), MIN_RAIN_BLOCKS), is_model)
    w_rd = _fallback(bm.skill_weights(bsd, nd, bm.base_rate(Od), MIN_RAIN_DAYS), is_model)

    p3_raw, pd_raw = bm.vote(e3, w_r3), bm.vote(ed, w_rd)
    cal3, cald = bm.fit_calibration(p3_raw, O3), bm.fit_calibration(pd_raw, Od)
    p3 = bm.apply_calibration(p3_raw, cal3)
    t_blend = bm.wmean(Tc, w_t)
    hist_t = bm.mae(t_blend[None], To)[0][0]
    hist3 = bm.brier(p3[None], O3)[0][0]
    histd = bm.brier(within_blocks(bm.apply_calibration(pd_raw, cald), p3)[None], Od)[0][0]
    return Params("verified", list(grid.models), n_days, bias, w_t, w_r3, w_rd, cal3, cald, mae_t,
                  float(hist_t), float(hist3), float(histd))


@dataclass
class Blend:
    t: np.ndarray           # (D, 24)
    t_spread: np.ndarray    # (D, 24)
    n_models: np.ndarray    # (D, 24)
    precip: np.ndarray      # (D, 24)
    precip3: np.ndarray     # (D, 8)
    precipd: np.ndarray     # (D,)
    p3: np.ndarray          # (D, 8) peluang hujan tercatat di stasiun per blok; pada bobot rata: porsi model yang hujan
    pd: np.ndarray          # (D,)  peluang hujan tercatat di stasiun per hari; pada bobot rata: porsi model yang hujan
    agree_d: np.ndarray     # (D,)  porsi model (tak berbobot) yang memprakirakan hujan harian
    n_vote_d: np.ndarray    # (D,)  jumlah model yang ikut memilih harian
    conf: np.ndarray        # (D, 24)
    conf3: np.ndarray       # (D, 8)
    confd: np.ndarray       # (D,)


@dataclass
class DayOutlook:
    """Angka hujan harian dari satu rentang blok 3 jam yang sama untuk semua hari: (D,) tiap kolom."""
    p: np.ndarray           # peluang hujan tercatat di stasiun; pada bobot rata: porsi model yang memprakirakan hujan
    precip: np.ndarray
    agree: np.ndarray       # porsi model (tak berbobot) yang memprakirakan hujan di rentang itu
    n_vote: np.ndarray      # jumlah model yang prakiraannya cukup lengkap di rentang itu
    conf: np.ndarray


def within_blocks(p: np.ndarray, blocks: np.ndarray) -> np.ndarray:
    """Jaga peluang satu rentang (…) di antara peluang blok tertinggi dan jumlah peluang blok-bloknya (…, blok).

    Hujan di satu blok berarti hujan di rentangnya, dan rentang tidak bisa lebih mungkin hujan daripada jumlah
    blok-bloknya. Batas atas hanya berlaku bila semua bloknya diketahui; NaN pada `p` tetap NaN.
    """
    known = np.isfinite(blocks)
    lowest = np.where(known, blocks, 0.0).max(axis=-1)
    highest = np.where(known.all(axis=-1), np.where(known, blocks, 0.0).sum(axis=-1), 1.0)
    return np.maximum(np.minimum(p, highest), lowest)


def day_outlook(params: Params, P: np.ndarray, cat3: np.ndarray | None, p3: np.ndarray, start_block: int = 0) -> DayOutlook:
    """Peluang hujan tiap hari dari blok `start_block` sampai pukul 24.00: P (M, D, 24), cat3 (D, 8), p3 (D, 8).

    Suara model dihitung dari jumlah hujan di rentang itu saja, lalu memakai bobot dan kalibrasi harian. Kalibrasi khusus
    untuk sisa hari tidak dipakai: di luar sampel (4 stasiun, jam mulai 03 sampai 21) tidak terbukti lebih baik.

    Peluang yang dikalibrasi dijaga oleh `within_blocks`, sehingga bila tinggal satu blok angkanya sama dengan peluang
    blok itu. Batasnya menjaga angka harian dan angka per blok tidak saling bertentangan; skor Brier-nya setara dengan
    atau tanpa batas. Pada bobot rata tidak ada batas: angkanya porsi model yang mencapai ambang harian dan harus tetap cocok
    dengan kalimat "k dari n model", sedangkan porsi per blok memakai ambang takaran yang lebih rendah.
    """
    M, D = P.shape[:2]
    if cat3 is None:
        cat3 = np.full((D, 8), np.nan)
    amount = window_sums(P[..., 3 * start_block:])
    votes = events(amount, RAIN_DAILY_MM)
    said = official_day(cat3[:, start_block:])
    p = bm.apply_calibration(bm.vote(np.concatenate([votes, said[None]], axis=0), params.w_rd), params.cald)
    if params.basis != "equal":
        p = within_blocks(p, p3[:, start_block:])
    return DayOutlook(p, bm.wmean(amount, params.w_rd[:M]), bm.wmean(votes, np.ones(M)), np.isfinite(votes).sum(axis=0),
                      _daily_confidence(p, params))


def _history_term(value: float, zero: float, basis: str) -> float:
    if basis == "equal" or not np.isfinite(value):
        return 0.0
    term = float(np.clip(1.0 - value / zero, 0.0, 1.0))
    return term * BORROWED_FACTOR if basis == "borrowed" else term


def _daily_confidence(pd: np.ndarray, params: Params) -> np.ndarray:
    history = _history_term(params.hist_bsd, BRIER_ZERO, params.basis)
    return np.where(np.isfinite(pd), AGREEMENT_WEIGHT * np.abs(2 * pd - 1) + HISTORY_WEIGHT * history, np.nan)


def apply(params: Params, T: np.ndarray, P: np.ndarray, cat3: np.ndarray | None) -> Blend:
    """Terapkan parameter ke prakiraan (M, D, 24)."""
    M = T.shape[0]
    Tc = T - params.bias[:, None, :]
    t = bm.wmean(Tc, params.w_t)
    spread = bm.wstd(Tc, params.w_t)
    n_models = bm.count_models(Tc, params.w_t)

    p3 = bm.apply_calibration(bm.vote(voters(P, cat3)[0], params.w_r3), params.cal3)
    day = day_outlook(params, P, cat3, p3)
    wr3 = params.w_r3[:M]

    h_t = _history_term(params.hist_t_mae, MAE_ZERO_C, params.basis)
    h_3 = _history_term(params.hist_bs3, BRIER_ZERO, params.basis)
    agree_t = np.where(np.isfinite(spread), np.clip(1.0 - spread / SPREAD_ZERO_C, 0.0, 1.0), 0.0)
    conf_t = np.where(np.isfinite(t), AGREEMENT_WEIGHT * agree_t + HISTORY_WEIGHT * h_t, np.nan)
    conf3 = np.where(np.isfinite(p3), AGREEMENT_WEIGHT * np.abs(2 * p3 - 1) + HISTORY_WEIGHT * h_3, np.nan)
    conf3_h = np.repeat(conf3, 3, axis=-1)
    conf = np.where(np.isfinite(conf_t) & np.isfinite(conf3_h), 0.5 * conf_t + 0.5 * conf3_h,
                    np.where(np.isfinite(conf_t), conf_t, conf3_h))
    return Blend(t, spread, n_models, bm.wmean(P, wr3), bm.wmean(block_sums(P), wr3), day.precip,
                 p3, day.p, day.agree, day.n_vote, conf, conf3, day.conf)


@dataclass
class Hindcast:
    """Blend untuk tiap hari lampau, disetel hanya dari hari-hari sebelumnya."""
    blend: Blend
    ens: Blend                  # pembanding: rata-rata sederhana semua model, tanpa koreksi apa pun
    clim3: np.ndarray           # (D, 8) porsi hujan tiap blok jam dari jendela latih, lihat blendmath.block_climatology
    climd: np.ndarray           # (D,) porsi hari hujan dari jendela latih
    trained: np.ndarray         # (D,) bool: parameter hasil setel (bukan bobot rata)


def _stack(parts: list[Blend]) -> Blend:
    return Blend(*[np.concatenate([getattr(p, f) for p in parts], axis=0) for f in Blend.__dataclass_fields__])


def walk_forward(grid: Grid, truth: Truth, window: int = WINDOW_DAYS, min_train: int = MIN_TRAIN_DAYS, gap: int = 0) -> Hindcast:
    """Blend tiap hari i disetel dari hari [i-gap-window, i-gap).

    gap = lead dalam hari: prakiraan untuk hari i yang terbit `gap` hari sebelumnya hanya boleh memakai
    observasi yang sudah lengkap saat itu, sama seperti saat sistem berjalan sungguhan.
    """
    D = len(grid.days)
    eq = equal_params(grid.models)
    blends, enses = [], []
    clim3, climd, trained = np.full((D, 8), np.nan), np.full(D, np.nan), np.zeros(D, dtype=bool)
    for i in range(D):
        hi = max(0, i - gap)
        lo = max(0, hi - window)
        train = slice(lo, hi)
        params = fit(grid, truth, train) if hi - lo >= min_train else eq
        trained[i] = params.basis == "verified"
        if trained[i]:
            clim3[i], climd[i] = bm.block_climatology(truth.O3[train]), bm.base_rate(truth.Od[train])
        day = slice(i, i + 1)
        cat = None if grid.cat3 is None else grid.cat3[day]
        blends.append(apply(params, grid.T[:, day], grid.P[:, day], cat))
        enses.append(apply(eq, grid.T[:, day], grid.P[:, day], None))
    if not D:
        empty = apply(eq, grid.T, grid.P, None)
        return Hindcast(empty, empty, clim3, climd, trained)
    return Hindcast(_stack(blends), _stack(enses), clim3, climd, trained)


def _r(value, digits: int = 3):
    if value is None:
        return None
    value = float(value)
    return round(value, digits) if np.isfinite(value) else None


def _temp_scores(fc: np.ndarray, obs: np.ndarray) -> dict:
    err = fc - obs
    ok = np.isfinite(err)
    n = int(ok.sum())
    if not n:
        return {"n_hours": 0, "t_mae": None, "t_bias": None, "t_mae_debiased": None}
    e = err[ok]
    return {"n_hours": n, "t_mae": _r(np.abs(e).mean()), "t_bias": _r(e.mean()), "t_mae_debiased": _r(np.abs(e - e.mean()).mean())}


def _rain_scores(prob3: np.ndarray, o3: np.ndarray, probd: np.ndarray, od: np.ndarray) -> dict:
    cd, c3 = bm.contingency(probd, od), bm.contingency(prob3, o3)
    bsd, _ = bm.brier(probd[None], od)
    bs3, _ = bm.brier(prob3[None], o3)
    return {
        "n_days": cd["n"], "rain_csi_daily": _r(cd["csi"]), "rain_pod_daily": _r(cd["pod"]), "rain_far_daily": _r(cd["far"]),
        "rain_acc_daily": _r(cd["acc"]), "rain_brier_daily": _r(bsd[0], 4),
        "n_blocks": c3["n"], "rain_csi_3h": _r(c3["csi"]), "rain_brier_3h": _r(bs3[0], 4),
    }


_EMPTY_T = {"n_hours": 0, "t_mae": None, "t_bias": None, "t_mae_debiased": None}
_EMPTY_R = {"n_days": 0, "rain_csi_daily": None, "rain_pod_daily": None, "rain_far_daily": None, "rain_acc_daily": None,
            "rain_brier_daily": None, "n_blocks": 0, "rain_csi_3h": None, "rain_brier_3h": None}


def score_rows(grid: Grid, truth: Truth, hind: Hindcast, sl: slice, blend_only_trained: bool = True) -> dict[str, dict]:
    """Skor tiap sumber pada hari-hari dalam `sl`: model, sumber resmi, blend, dan pembanding."""
    To, O3, Od = truth.To[sl], truth.O3[sl], truth.Od[sl]
    e3, ed = voters(grid.P[:, sl], None if grid.cat3 is None else grid.cat3[sl])
    rows: dict[str, dict] = {}
    for m, code in enumerate(grid.models):
        rows[code] = {**_temp_scores(grid.T[m, sl], To), **_rain_scores(e3[m], O3, ed[m], Od)}
    if np.isfinite(e3[-1]).any():
        rows["bmkg"] = {**_EMPTY_T, **_rain_scores(e3[-1], O3, ed[-1], Od)}

    keep = hind.trained[sl] if blend_only_trained else np.ones_like(hind.trained[sl])
    mask_h, mask_3 = keep[:, None], keep[:, None]

    def masked(a, mask):
        return np.where(mask, a, np.nan)

    for code, b in (("blend", hind.blend), ("ens_mean", hind.ens)):
        rows[code] = {
            **_temp_scores(masked(b.t[sl], mask_h), To),
            **_rain_scores(masked(b.p3[sl], mask_3), O3, masked(b.pd[sl], keep), Od),
        }
    rows["climatology"] = {**_EMPTY_T, **_rain_scores(hind.clim3[sl], O3, hind.climd[sl], Od)}
    return rows
