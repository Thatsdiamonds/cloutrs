"""Payload `analysis`: rincian yang dihitung pipeline tetapi tidak dimuat payload lain (docs/api-contract.md bagian 3.11).

Fungsi berawalan `load_` membaca database, sisanya fungsi murni di atas array dan baris yang sudah dimuat. Kegagalan di
sini tidak boleh menghalangi prakiraan: `pipeline.build` memanggilnya setelah semua payload lain tersimpan.
"""
from __future__ import annotations

import logging
import warnings
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING

import numpy as np

from clout import backtest, blending, freshness, stats
from clout import blendmath as bm
from clout.blending import Params
from clout.config import MAX_LEAD_H, RAIN_3H_MM, RAIN_DAILY_MM, UTC_OFFSET_S, WIB, Location, Settings
from clout.coverage import NONE, OBSERVED, Plan
from clout.dataset import (
    MIN_HOURS_PER_DAY,
    MIN_REPORTS_PER_BLOCK,
    MIN_REPORTS_PER_DAY,
    Grid,
    day_start,
    day_sums,
    events,
    load_forecast,
    local_days,
    observed_rain,
)
from clout.derived import dew_point, heat_index, in_ring, is_thunder, mean_wind, sky_base_m, wind_rose
from clout.publish import bits, ints, lst, val
from clout.sources import bmkg_alerts
from clout.sources.metar import VIS_CAP_M

if TYPE_CHECKING:
    from clout.pipeline import Live, Verif

log = logging.getLogger("clout.analysis")

LEADS = ("d0", "d1", "d2")
ARCHIVE_DAYS = 90           # deret harian yang tumbuh dipotong di sini supaya ukuran payload tidak ikut tumbuh
PAST_H = 24                 # jam lampau pada deret per jam, sama dengan payload `compare`
MIN_RANGE_HOURS = 12        # jam bersuhu minimal agar suhu min/maks harian ditampilkan, sama dengan `forecast.daily`
RECENT_S = 48 * 3600
MAX_RUNS = 8
ALERT_LOG_DAYS = 30
# Prakiraan yang terbit sebelum ini masih menghitung guntur tanpa hujan sebagai hujan, jadi peluangnya tidak sebanding.
RAIN_DEFINITION_SINCE = datetime(2026, 12, 23, tzinfo=UTC)

EXTRA_VARS = ("pmsl", "gust", "vis", "cape", "lcc", "mcc", "hcc")
COMPARABLE_VARS = tuple(v for v in EXTRA_VARS if v != "cape")      # CAPE tidak pernah diringkas antarmodel: rumusnya berbeda-beda
CHECK_VARS = ("pmsl", "vis")                                       # yang juga dilaporkan stasiun secara rutin
FORECAST_COLUMNS = ("t", "rh", "precip", "ws", "wd", "tcc", "rain", *EXTRA_VARS)
STATION_COLUMNS = ("t", "rh", "ws", "wd", "wx", "qnh", "gust", "vis", "sky")
BASELINES = ("blend", "ens_mean", "climatology")
VERDICT_CODE = {stats.BETTER: "better", stats.WORSE: "worse", stats.UNPROVEN: "unproven", stats.TOO_FEW: "too_few"}


# --------------------------------------------------------------------------- pembantu

def _mat(rows, digits: int = 1) -> list[list]:
    return [lst(row, digits) for row in rows]


def _whole(row) -> list[int | None]:
    return [round(float(x)) if np.isfinite(x) else None for x in np.ravel(row)]


def _ts(when: datetime | None) -> int | None:
    return None if when is None else int(when.timestamp())


def _quiet(reduce: Callable, a: np.ndarray, axis: int) -> np.ndarray:
    """Fungsi nan… numpy tanpa peringatan bila satu irisan kosong; hasilnya NaN."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return reduce(a, axis=axis)


def per_day(a: np.ndarray, reduce: Callable, min_hours: int = MIN_HOURS_PER_DAY) -> np.ndarray:
    """(…, D, 24) → (…, D): ringkasan harian; NaN bila jam yang terisi kurang dari `min_hours`."""
    return np.where(np.isfinite(a).sum(axis=-1) >= min_hours, _quiet(reduce, a, -1), np.nan)


def _iso(days: Sequence[date]) -> list[str]:
    return [d.isoformat() for d in days]


def _lead_codes(use2: np.ndarray, has: np.ndarray) -> list[int | None]:
    return [None if not h else 2 if two else 1 for two, h in zip(use2, has)]


# --------------------------------------------------------------------------- keterangan metode dan sumber

def method_data() -> dict:
    return {
        "window_days": blending.WINDOW_DAYS, "min_train_days": blending.MIN_TRAIN_DAYS, "rain_block_mm": RAIN_3H_MM,
        "rain_day_mm": RAIN_DAILY_MM, "min_hours_day": MIN_HOURS_PER_DAY, "min_reports_day": MIN_REPORTS_PER_DAY,
        "min_reports_block": MIN_REPORTS_PER_BLOCK, "bias_shrink": bm.SHRINK_CASES, "calibration_strength": bm.CALIBRATION_STRENGTH,
        "bootstrap_block_days": stats.BLOCK_DAYS, "bootstrap_n": stats.BOOTSTRAP_N, "alpha": stats.ALPHA,
        "confidence": {
            "status": blending.CONFIDENCE_STATUS, "high": blending.CONF_HIGH, "mid": blending.CONF_MID,
            "agreement_weight": blending.AGREEMENT_WEIGHT, "history_weight": blending.HISTORY_WEIGHT,
            "spread_zero_c": blending.SPREAD_ZERO_C, "mae_zero_c": blending.MAE_ZERO_C, "brier_zero": blending.BRIER_ZERO,
            "borrowed_factor": blending.BORROWED_FACTOR,
        },
    }


def sources_data(settings: Settings, loc: Location, params: Params, failures: dict[str, int]) -> list[dict]:
    """`params` = parameter yang sedang dipakai, sudah tanpa model yang dikeluarkan karena terlalu lama."""
    used = {c for c, w in zip(params.models, params.w_t) if w > 0} | {c for c, w in zip([*params.models, "bmkg"], params.w_rd) if w > 0}
    out = []
    for s in settings.sources:
        if s.role != "model" and not (s.code == "bmkg" and loc.adm4):
            continue
        model = s.role == "model"
        out.append({
            "id": s.code, "label": s.label, "role": s.role, "provider": s.provider, "tier": s.tier, "resolution_km": s.resolution_km,
            "in_blend": s.code in used, "stale_after_h": s.stale_after_h if model else None,
            "drop_after_h": s.drop_after_h if model else None, "consecutive_failures": failures.get(s.code, 0),
        })
    return sorted(out, key=lambda row: row["role"] != "model")


# --------------------------------------------------------------------------- prakiraan yang sedang berlaku

def model_stats(x: np.ndarray, digits: int) -> dict:
    """Statistik antarmodel tanpa bobot, (M, jam) → per jam; sebaran hanya bila sedikitnya dua model."""
    n = np.isfinite(x).sum(axis=0)

    def spread(reduce: Callable, d: int = digits) -> list:
        return lst(np.where(n >= 2, _quiet(reduce, x, 0), np.nan), d)

    return {"n": ints(n), "min": spread(np.nanmin), "max": spread(np.nanmax), "median": spread(np.nanmedian),
            "mean": lst(bm.nanmean(x, axis=0), digits), "sd": spread(np.nanstd, 2)}


def _shown_hours(live: Live) -> np.ndarray:
    """Indeks jam pada kisi live yang ikut deret per jam: 24 jam lalu sampai 72 jam ke depan."""
    times = live.grid.times.ravel()
    return np.flatnonzero((times >= live.hour_ts - PAST_H * 3600) & (times <= live.hour_ts + MAX_LEAD_H * 3600))


def hourly_data(live: Live, used: Grid, p1: Params, p2: Params, corrected: bool) -> dict:
    """`used` = kisi tanpa model yang dikeluarkan; matriks per model memakai kisi lengkap seperti payload `compare`."""
    shown, times, sel = live.grid, live.grid.times.ravel(), _shown_hours(live)
    axis, m = times[sel], len(shown.models)

    def cut(a: np.ndarray) -> np.ndarray:
        return a.reshape(m, -1)[:, sel]

    def humid(g: Grid, formula: Callable) -> np.ndarray:
        return formula(cut(g.T), cut(g.X["rh"]))

    series = {"t": (cut(used.T), 1), "rh": (cut(used.X["rh"]), 0), "precip": (cut(used.P), 2), "ws": (cut(used.X["ws"]), 1),
              "tcc": (cut(used.X["tcc"]), 0), "dew": (humid(used, dew_point), 1), "heat": (humid(used, heat_index), 1)}
    use2 = freshness.majority_beyond(used.B, 2)
    bias = np.where(use2[None], p2.bias[:, None, :], p1.bias[:, None, :])
    ws, wd = cut(used.X["ws"]), cut(used.X["wd"])
    wind, ahead = mean_wind(ws, wd), axis > live.now_ts
    return {
        "times": ints(axis), "now_index": int(np.argmin(np.abs(axis - live.now_ts))),
        "param_lead": _lead_codes(use2.ravel()[sel], np.isfinite(used.B).any(axis=0).ravel()[sel]),
        "stats": {name: model_stats(x, digits) for name, (x, digits) in series.items()},
        "t_corrected": _mat(cut(shown.T - bias)) if corrected else None,
        "dew": _mat(humid(shown, dew_point)), "heat": _mat(humid(shown, heat_index)),
        "wind": {
            "u": lst(wind["u"]), "v": lst(wind["v"]), "speed": lst(wind["speed"]), "dir": lst(wind["dir"], 0),
            "dir_agreement": lst(wind["agreement"], 2),
            "rose": wind_rose(ws[:, ahead], wd[:, ahead], int(axis[ahead][0]), int(axis[ahead][-1])),
        },
    }


def blocks_data(live: Live, used: Grid, p1: Params, p2: Params, climatology: np.ndarray | None) -> dict:
    """Dari suara model ke peluang terbit, per blok 3 jam. `climatology` = (8,) porsi hujan stasiun menurut jam blok."""
    m = len(used.models)
    e3, _ = blending.voters(used.P, used.cat3)
    use2 = freshness.majority_beyond(used.B, 2)[:, 2::3]        # sama dengan pemilihan parameter di `pipeline.blend_live`
    raw = np.where(use2, bm.vote(e3, p2.w_r3), bm.vote(e3, p1.w_r3)).ravel()
    p3, starts = live.blend.p3.ravel(), used.block_starts.ravel()
    sel = np.flatnonzero((starts + 10800 > live.now_ts) & (starts <= live.hour_ts + MAX_LEAD_H * 3600) & np.isfinite(p3))
    return {
        "times": ints(starts[sel]), "votes_yes": ints(np.nansum(e3[:m], axis=0).ravel()[sel]),
        "votes_n": ints(np.isfinite(e3[:m]).sum(axis=0).ravel()[sel]), "raw": lst(raw[sel], 2), "rain_prob": lst(p3[sel], 2),
        "climatology": None if climatology is None else lst(climatology[sel % 8], 2),
        "param_lead": [2 if two else 1 for two in use2.ravel()[sel]],
    }


def daily_data(live: Live, used: Grid, rated: bool) -> dict:
    """Angka sehari penuh mulai hari ini, juga untuk hari ini. `rated=False` = lokasi tanpa label keyakinan."""
    g, b = live.grid, live.blend
    filled = np.flatnonzero(np.isfinite(g.T).any(axis=(0, 2)))
    days = slice(live.today_index, max(live.today_index, int(filled[-1]) + 1) if filled.size else live.today_index)
    T, X = g.T[:, days], {k: v[:, days] for k, v in g.X.items()}
    _, ed = blending.voters(used.P[:, days], None)
    votes = ed[:len(g.models)]
    enough = b.n_vote_d[days] >= blending.MIN_DAY_MODELS       # syarat yang sama dengan `forecast.daily`

    def shown(a: np.ndarray, keep: bool = True) -> np.ndarray:
        return np.where(enough & keep, a[days], np.nan)

    return {
        "dates": _iso(g.days[days]), "hours": [ints(row) for row in np.isfinite(T).sum(axis=-1)],
        "t_min": _mat(per_day(T, np.nanmin, MIN_RANGE_HOURS)), "t_max": _mat(per_day(T, np.nanmax, MIN_RANGE_HOURS)),
        "precip": _mat(day_sums(g.P[:, days])),
        "ws_mean": _mat(per_day(X["ws"], np.nanmean)), "ws_max": _mat(per_day(X["ws"], np.nanmax)),
        "rh_mean": _mat(per_day(X["rh"], np.nanmean), 0), "tcc_mean": _mat(per_day(X["tcc"], np.nanmean), 0),
        "dew_mean": _mat(per_day(dew_point(T, X["rh"]), np.nanmean)), "heat_max": _mat(per_day(heat_index(T, X["rh"]), np.nanmax)),
        "blend": {
            "t_min": lst(per_day(b.t[days], np.nanmin, MIN_RANGE_HOURS)), "t_max": lst(per_day(b.t[days], np.nanmax, MIN_RANGE_HOURS)),
            "precip": lst(shown(b.precipd)), "rain_prob": lst(shown(b.pd), 2), "votes_yes": ints(np.nansum(votes, axis=0)),
            "votes_n": ints(np.isfinite(votes).sum(axis=0)), "confidence": lst(shown(b.confd, rated), 2),
        },
    }


# --------------------------------------------------------------------------- prakiraan lampau

def load_archive(conn, lid: int, model_ids: dict[str, int], own: dict[int, Verif] | None, now: datetime) -> list[Grid]:
    """Prakiraan 'd0', 'd1', 'd2' untuk paling banyak 90 hari terakhir, hari ini, dan dua hari berikutnya.

    `own` = verifikasi lokasi ini sendiri bila ada: hari lampaunya sudah dimuat di situ dan tidak diambil lagi.
    """
    today = now.astimezone(WIB).date()
    ahead = local_days(today, today + timedelta(days=2))
    if own is None:
        days = [*backtest.history_days(conn, lid, now)[-ARCHIVE_DAYS:], *ahead]
        return [load_forecast(conn, lid, model_ids, days, bucket) for bucket in range(3)]
    out = []
    for bucket in range(3):
        past, tail = own[bucket].grid, load_forecast(conn, lid, model_ids, ahead, bucket)
        out.append(Grid([*past.days[-ARCHIVE_DAYS:], *ahead], tail.models, np.concatenate([past.T[:, -ARCHIVE_DAYS:], tail.T], axis=1),
                        np.concatenate([past.P[:, -ARCHIVE_DAYS:], tail.P], axis=1)))
    return out


def archive_data(grids: list[Grid], today: date) -> dict:
    """`grids` urut 'd0', 'd1', 'd2' pada hari yang sama. Perubahan dihitung dari hari lampau yang utuh saja."""
    days = grids[0].days
    n_past = sum(d < today for d in days)
    past = slice(max(0, n_past - blending.WINDOW_DAYS), n_past)
    m = len(grids[0].models)

    def rains(g: Grid) -> np.ndarray:
        return events(day_sums(g.P[:, past]), RAIN_DAILY_MM)

    change = []
    for a, b in ((2, 1), (1, 0)):
        dt = np.abs(grids[b].T[:, past] - grids[a].T[:, past]).reshape(m, -1)
        flips = np.abs(rains(grids[b]) - rains(grids[a]))
        change.append({
            "from": LEADS[a], "to": LEADS[b], "t_abs": lst(bm.nanmean(dt, axis=1), 2), "n_hours": ints(np.isfinite(dt).sum(axis=1)),
            "rain_flips": ints(np.nansum(flips, axis=1)), "n_days": ints(np.isfinite(flips).sum(axis=1)),
        })
    return {
        "dates": _iso(days),
        "leads": [{"lead": lead, "t_min": _mat(per_day(g.T, np.nanmin)), "t_max": _mat(per_day(g.T, np.nanmax)),
                   "precip": _mat(day_sums(g.P))} for lead, g in zip(LEADS, grids)],
        "change": change,
    }


def load_published(conn, lid: int, axis: list[int], today: date) -> tuple[list[tuple], list[tuple]]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT valid_at, lead_bucket, issued_at, t, precip, rain_prob FROM blends "
            "WHERE location_id = %s AND NOT hindcast AND lead_bucket <= 2 AND valid_at BETWEEN %s AND %s",
            (lid, datetime.fromtimestamp(axis[0], UTC), datetime.fromtimestamp(axis[-1], UTC)))
        hourly = cur.fetchall()
        cur.execute(
            "SELECT day, lead_bucket, t_min, t_max, precip, rain_prob FROM blend_daily "
            "WHERE location_id = %s AND NOT hindcast AND lead_bucket <= 2 AND day >= %s ORDER BY day, lead_bucket",
            (lid, today - timedelta(days=ARCHIVE_DAYS)))
        return hourly, cur.fetchall()


def published_data(hourly: list[tuple], daily: list[tuple], axis: list[int]) -> dict:
    """Angka gabungan yang benar-benar terbit. Peluang dari definisi hujan lama dikosongkan."""
    at = {t: i for i, t in enumerate(axis)}
    out = {k: [[None] * len(axis) for _ in LEADS] for k in ("t", "precip", "rain_prob")}
    for valid_at, lead, issued_at, t, precip, prob in hourly:
        i = at.get(int(valid_at.timestamp()))
        if i is None:
            continue
        out["t"][lead][i], out["precip"][lead][i] = val(t, 1), val(precip, 2)
        out["rain_prob"][lead][i] = val(prob, 2) if issued_at >= RAIN_DEFINITION_SINCE else None
    since = RAIN_DEFINITION_SINCE.date()        # angka harian tidak menyimpan waktu terbit: dipakai tanggal dikurangi lead
    return {"leads": list(LEADS), "hourly": out, "daily": [
        {"date": day.isoformat(), "lead": LEADS[lead], "t_min": val(t_min, 1), "t_max": val(t_max, 1), "precip": val(precip, 1),
         "rain_prob": val(prob, 2) if day - timedelta(days=lead) >= since else None}
        for day, lead, t_min, t_max, precip, prob in daily]}


# --------------------------------------------------------------------------- verifikasi

def contingency_counts(prob: np.ndarray, obs: np.ndarray) -> dict:
    """Tabel kontingensi hujan/tidak; peluang ≥ 50% dihitung sebagai tebakan hujan."""
    ok = np.isfinite(prob) & np.isfinite(obs)
    said, wet = prob[ok] >= 0.5, obs[ok] >= 0.5
    hits, misses = int((said & wet).sum()), int((~said & wet).sum())
    false_alarms, dry = int((said & ~wet).sum()), int((~said & ~wet).sum())
    n = hits + misses + false_alarms + dry
    lucky = (hits + misses) * (hits + false_alarms) / n if n else 0.0      # kena yang diharapkan dari tebakan acak
    room = hits + misses + false_alarms - lucky
    return {
        "n": n, "hits": hits, "misses": misses, "false_alarms": false_alarms, "correct_negatives": dry,
        "freq_bias": val((hits + false_alarms) / (hits + misses)) if hits + misses else None,
        "ets": val((hits - lucky) / room) if room > 0 else None,
    }


def calibration_bins(raw: np.ndarray, obs: np.ndarray, cal: dict) -> list[dict]:
    """Kelompok yang dipakai `blendmath.fit_calibration`, beserta jumlah kasus dan kejadiannya."""
    ok = np.isfinite(raw) & np.isfinite(obs)
    out = []
    for i, (lo, hi) in enumerate(zip(bm.CAL_EDGES, bm.CAL_EDGES[1:])):
        member = ok & (raw >= lo) & ((raw <= hi) if hi >= 1 else (raw < hi))
        n = int(member.sum())
        out.append({"lo": lo, "hi": hi, "n": n, "observed": val(obs[member].mean(), 3) if n else None,
                    "x": round(cal["x"][i], 3), "y": round(cal["y"][i], 3)})
    return out


def _skill(score: float | None, reference: float | None) -> float | None:
    return val(1 - score / reference) if score is not None and reference else None


def lead_data(bucket: int, v: Verif, dropped: frozenset[str]) -> dict:
    """Parameter dan skor satu jarak prakiraan di jendela latihnya."""
    w, hind, models = v.window, v.hind, v.grid.models
    params, tuned = freshness.without(v.params, dropped), v.params.basis == "verified"
    T, To, O3, Od = v.grid.T[:, w], v.truth.To[w], v.truth.O3[w], v.truth.Od[w]
    e3, ed = blending.voters(v.grid.P[:, w], None if v.grid.cat3 is None else v.grid.cat3[w])
    none, days = np.full_like(To, np.nan), v.grid.days[w]

    def trained(a: np.ndarray) -> np.ndarray:       # hari yang gabungannya masih berbobot rata tidak ikut dinilai
        return np.where(hind.trained[w].reshape((-1,) + (1,) * (a.ndim - 1)), a[w], np.nan)

    forecasts = {code: (trained(b.t), trained(b.p3), trained(b.pd)) for code, b in (("blend", hind.blend), ("ens_mean", hind.ens))}
    forecasts["climatology"] = (none, hind.clim3[w], hind.climd[w])
    forecasts |= {code: (T[i], e3[i], ed[i]) for i, code in enumerate(models)}
    if "bmkg" in v.rows:
        forecasts["bmkg"] = (none, e3[-1], ed[-1])
    scores = []
    for code, (t, p3, pd) in forecasts.items():
        err = (t - To)[np.isfinite(t - To)]
        row, ref = v.rows[code], v.rows["climatology"]
        scores.append({
            "id": code, "n_hours": int(err.size), "t_rmse": val(np.sqrt((err**2).mean())) if err.size else None,
            "t_err_q": lst(np.percentile(err, [5, 25, 50, 75, 95]), 2) if err.size else None,
            "daily": contingency_counts(pd, Od), "block": contingency_counts(p3, O3),
            "bss_daily": _skill(row["rain_brier_daily"], ref["rain_brier_daily"]),
            "bss_block": _skill(row["rain_brier_3h"], ref["rain_brier_3h"]),
        })
    return {
        "lead": LEADS[bucket], "in_use": bucket > 0, "tuned": tuned, "window_from": days[0].isoformat(), "window_to": days[-1].isoformat(),
        "n_days": int((np.isfinite(To).any(axis=1) | np.isfinite(Od)).sum()), "voter_ids": [*models, "bmkg"],
        "weights": {"t": lst(params.w_t, 3), "rain_block": lst(params.w_r3, 3), "rain_daily": lst(params.w_rd, 3)},
        "t_mae_fit": lst(params.mae_t, 2),
        "blend_fit": {"t_mae": val(params.hist_t_mae), "brier_block": val(params.hist_bs3, 3), "brier_daily": val(params.hist_bsd, 3)},
        "rain_rate": {"block": val(bm.base_rate(O3)), "daily": val(bm.base_rate(Od)), "by_block": lst(bm.nanmean(O3, axis=0), 2)},
        "bias": _mat(params.bias, 2), "bias_n": [ints(row) for row in np.isfinite(T - To).sum(axis=1)],
        # kalibrasi disetel dari suara semua model, jadi kelompoknya memakai bobot sebelum ada model yang dikeluarkan
        "calibration": {"block": calibration_bins(bm.vote(e3, v.params.w_r3), O3, params.cal3),
                        "daily": calibration_bins(bm.vote(ed, v.params.w_rd), Od, params.cald)} if tuned else None,
        "scores": scores,
    }


def rolling_mean(values: np.ndarray, window: int) -> np.ndarray:
    """(S, D[, K]) → (S, D − window + 1): rata-rata semua kasus dalam tiap jendela `window` hari; NaN bila kosong."""
    if values.ndim == 2:
        values = values[..., None]
    n_days = values.shape[1]
    if n_days < window:
        return np.full((len(values), 0), np.nan)
    total = np.pad(np.nansum(values, axis=-1).cumsum(axis=1), ((0, 0), (1, 0)))
    count = np.pad(np.isfinite(values).sum(axis=-1).cumsum(axis=1), ((0, 0), (1, 0)))
    n = count[:, window:] - count[:, :-window]
    return np.divide(total[:, window:] - total[:, :-window], n, out=np.full(n.shape, np.nan), where=n > 0)


def evaluation_data(bucket: int, v: Verif, result: backtest.Evaluation) -> dict:
    """Uji keunggulan dan pola galat dari semua hari uji di luar sampel."""
    hind, models, m = v.hind, v.grid.models, len(v.grid.models)
    test = slice(int(np.flatnonzero(hind.trained)[0]), len(v.grid.days))
    on, days = hind.trained[test], v.grid.days[test]
    # Hari yang parameternya tidak tersetel bukan hari uji, sama seperti di `backtest.evaluate`.
    To = np.where(on[:, None], v.truth.To[test], np.nan)
    O3 = np.where(on[:, None], v.truth.O3[test], np.nan)
    Od = np.where(on, v.truth.Od[test], np.nan)
    e3, ed = blending.voters(v.grid.P[:, test], None)
    err = np.stack([hind.blend.t[test], hind.ens.t[test], backtest.temp_climatology(v.truth, bucket)[test], *v.grid.T[:, test]]) - To
    p3 = np.stack([hind.blend.p3[test], hind.ens.p3[test], hind.clim3[test], *e3[:m]])
    pd = np.stack([hind.blend.pd[test], hind.ens.pd[test], hind.climd[test], *ed[:m]])

    shared = np.isfinite(p3[:3]).all(axis=0) & np.isfinite(O3)
    wet = np.where(shared, O3, np.nan)
    brier = bm.nanmean((p3[:3] - wet) ** 2, axis=1)
    last = slice(max(0, len(days) - ARCHIVE_DAYS), len(days))
    window = blending.WINDOW_DAYS
    keep = slice(-ARCHIVE_DAYS, None)

    def rolling(values: np.ndarray, digits: int = 3) -> list[list]:
        return _mat(rolling_mean(values, window)[:, keep], digits)

    scored = (np.isfinite(pd[:1]) & np.isfinite(Od)).astype(float)
    return {
        "lead": LEADS[bucket], "n_test": result.n_test, "from": result.first.isoformat(), "to": result.last.isoformat(),
        "rain_days": result.rain_days, "obs_days": result.obs_days,
        "tests": [{"metric": t.metric, "against": t.kind, "id": t.code, "diff": val(t.result.mean, 3), "lo": val(t.result.lo, 3),
                   "hi": val(t.result.hi, 3), "p": val(t.result.p, 4), "n_days": t.result.n_days, "verdict": VERDICT_CODE[t.result.verdict]}
                  for t in result.tests],
        "left_out": result.left_out, "ids": [*BASELINES, *models],
        "by_hour": {"mae": _mat(bm.nanmean(np.abs(err), axis=1), 2), "bias": _mat(bm.nanmean(err, axis=1), 2),
                    "n": [ints(row) for row in np.isfinite(err).sum(axis=1)]},
        "by_block": {"n": ints(shared.sum(axis=0)), "observed": lst(bm.nanmean(wet, axis=0), 2),
                     "mean_prob": lst(bm.nanmean(np.where(shared, p3[0], np.nan), axis=0), 2),
                     "brier": {code: lst(brier[i], 3) for i, code in enumerate(BASELINES)}},
        "by_day": {
            "dates": _iso(days[last]), "n_hours": ints(np.isfinite(err[0, last]).sum(axis=1)),
            "t_mae": _mat(bm.nanmean(np.abs(err[:, last]), axis=2), 2), "rain_obs": bits(Od[last]),
            "rain_prob": {code: lst(np.where(on, pd[i], np.nan)[last], 2) for i, code in enumerate(BASELINES)},
            "rain_model": [bits(row[last]) for row in ed[:m]],
        },
        "rolling": {"dates": _iso(days[window - 1:][keep]),
                    "n_days": ints(np.nan_to_num(rolling_mean(scored, window)[0, keep] * window).round()),
                    "t_mae": rolling(np.abs(err)), "brier_daily": rolling((pd - Od) ** 2), "brier_3h": rolling((p3 - O3) ** 2)},
    }


def reliability_data(scope: str, evaluations: list[dict[int, backtest.Evaluation]]) -> list[dict]:
    """Seberapa sering hujan tercatat pada tiap kelompok peluang; 'd1' dan 'd2' digabung. Satu isi per stasiun."""
    ready = [e for e in evaluations if all(x.n_test for x in e.values())]
    if not ready:
        return []
    rng, out = np.random.default_rng(backtest.SEED), []
    for kind in ("daily", "block"):
        calls = [c for e in ready for x in e.values() for c in ([x.daily] if kind == "daily" else x.blocks)]
        bins = []
        for lo, hi, mean, (n, share, ci_lo, ci_hi) in backtest.reliability(backtest.pool(calls), backtest.RELIABILITY_EDGES, rng):
            # Bootstrap dari kejadian yang selalu atau tidak pernah terjadi memberi selang selebar nol, yang menyesatkan.
            sound = n >= stats.MIN_DAYS and 0 < share < 1
            bins.append({"lo": lo, "hi": hi, "n": n, "mean_prob": val(mean), "observed": val(share),
                         "ci_lo": val(ci_lo) if sound else None, "ci_hi": val(ci_hi) if sound else None})
        out.append({"scope": scope, "kind": kind, "leads": ["d1", "d2"], "n_stations": len(ready),
                    "from": min(c.days[0] for c in calls).isoformat(), "to": max(c.days[-1] for c in calls).isoformat(), "bins": bins})
    return out


def error_correlation(T: np.ndarray, To: np.ndarray) -> dict | None:
    """Korelasi galat suhu antarmodel setelah galat rata-rata tiap jam dibuang, pada jam yang dimiliki semua model.

    Model yang datanya terlalu bolong tidak ikut (barisnya null), supaya tidak menghapus jam milik model lain.
    """
    err = T - To
    err = (err - bm.nanmean(err, axis=1)[:, None, :]).reshape(len(T), -1)
    mask, kept = stats.shared_cases([To.ravel()], {str(i): row for i, row in enumerate(err)})
    if len(kept) < 2 or mask.sum() < 3:
        return None
    index = [int(k) for k in kept]
    r = np.full((len(T), len(T)), np.nan)
    with np.errstate(invalid="ignore", divide="ignore"):
        r[np.ix_(index, index)] = np.corrcoef(err[index][:, mask])
    return {"n_hours": int(mask.sum()), "r": _mat(r, 2)}


def verification_block(verif: dict[int, Verif], evaluations: dict[int, backtest.Evaluation], everywhere: list[dict],
                       dropped: frozenset[str]) -> dict:
    """Bagian `verification` yang sama untuk semua lokasi yang memakai verifikasi ini."""
    here = reliability_data("here", [evaluations])
    return {
        "leads": [lead_data(bucket, verif[bucket], dropped) for bucket in range(3)],
        "evaluation": [evaluation_data(bucket, verif[bucket], result) for bucket, result in evaluations.items() if result.n_test],
        "reliability": [*here, *everywhere] if here else [],
        "error_corr": error_correlation(verif[1].grid.T, verif[1].truth.To),
    }


# --------------------------------------------------------------------------- stasiun

def load_station(conn, icao: str) -> list[tuple]:
    with conn.cursor() as cur:
        cur.execute("SELECT observed_at, t, rh, ws, wd, rain, raw_wx, qnh, gust, vis, sky FROM observations WHERE station = %s ORDER BY observed_at", (icao,))
        return cur.fetchall()


def station_data(rows: list[tuple], icao: str, name: str, now: datetime) -> dict | None:
    """Pola harian dari laporan stasiun: baris (waktu, t, rh, ws, wd, rain, raw_wx, …) urut waktu."""
    if not rows:
        return None
    local = [r[0].astimezone(WIB) for r in rows]
    at = np.array([int(r[0].timestamp()) for r in rows])
    t, rh, ws, wd = np.array([[np.nan if x is None else x for x in r[1:5]] for r in rows], dtype=float).T
    rain = [observed_rain(r[5], r[6]) for r in rows]
    wet = np.array([x == 1 for x in rain])
    thunder = np.array([is_thunder(r[6]) == 1 for r in rows])
    hour, day = np.array([x.hour for x in local]), np.array([x.toordinal() for x in local])

    def n_days(member: np.ndarray) -> int:
        return int(np.unique(day[member]).size)

    def agg(reduce: Callable, values: np.ndarray, member: np.ndarray, digits: int = 1) -> float | None:
        x = values[member & np.isfinite(values)]
        return val(reduce(x), digits) if x.size else None

    hours = [hour == h for h in range(24)]
    by_hour = {
        "n_reports": [int(s.sum()) for s in hours], "n_days": [n_days(s) for s in hours], "t_mean": [agg(np.mean, t, s) for s in hours],
        "t_min": [agg(np.min, t, s) for s in hours], "t_max": [agg(np.max, t, s) for s in hours],
        "rh_mean": [agg(np.mean, rh, s, 0) for s in hours], "ws_mean": [agg(np.mean, ws, s) for s in hours],
        "rain_days": [n_days(s & wet) for s in hours], "thunder_days": [n_days(s & thunder) for s in hours],
    }

    values, per = np.unique(day, return_counts=True)
    reports = dict(zip(values.tolist(), per.tolist()))
    whole = np.isin(day, [d for d, n in reports.items() if n >= MIN_REPORTS_PER_DAY])
    month = np.array([f"{x:%Y-%m}" for x in local])
    by_month = []
    for name_m in sorted(set(month.tolist())):
        s = whole & (month == name_m)
        by_month.append({"month": name_m, "n_days": n_days(s), "rain_days": n_days(s & wet), "thunder_days": n_days(s & thunder),
                         "t_mean": agg(np.mean, t, s), "t_min": agg(np.min, t, s), "t_max": agg(np.max, t, s)})

    calendar = local_days(local[0].date(), local[-1].date())[-ARCHIVE_DAYS:]        # hari tanpa laporan tetap punya baris
    members = [whole & (day == d.toordinal()) for d in calendar]
    counted = [reports.get(d.toordinal(), 0) for d in calendar]

    def total(flags: np.ndarray) -> list[int | None]:
        return [int(flags[s].sum()) if s.any() else None for s in members]

    days = {
        "dates": _iso(calendar), "n_reports": counted, "t_min": [agg(np.min, t, s) for s in members],
        "t_max": [agg(np.max, t, s) for s in members], "rh_mean": [agg(np.mean, rh, s, 0) for s in members],
        "ws_max": [agg(np.max, ws, s) for s in members], "rain_reports": total(wet), "thunder_reports": total(thunder),
    }

    routine = np.array([x.minute in (0, 30) for x in local])
    span = at[routine] if routine.any() else at
    codes = Counter(r[6] for r in rows if r[6])
    recent = np.flatnonzero(at >= int(now.timestamp()) - RECENT_S)
    return {
        "icao": icao, "name": name, "from": int(at[0]), "to": int(at[-1]), "n_reports": len(rows), "n_days": len(reports),
        "by_hour": by_hour, "by_month": by_month, "days": days,
        "rose": wind_rose(ws[routine], wd[routine], int(span[0]), int(span[-1])),
        "codes": [{"code": code, "n": n, "rain": observed_rain(1, code)} for code, n in codes.most_common()],
        "recent": {
            "times": ints(at[recent]), "t": lst(t[recent]), "rh": lst(rh[recent], 0), "dew": lst(dew_point(t, rh)[recent]),
            "heat": lst(heat_index(t, rh)[recent]), "ws": lst(ws[recent]), "wd": lst(wd[recent], 0),
            "wx": [rows[i][6] or None for i in recent], "rain": [rain[i] for i in recent],
        },
    }


# --------------------------------------------------------------------------- variabel tambahan

def load_extra(conn, lid: int, model_ids: dict[str, int], days: list[date]) -> dict[str, np.ndarray]:
    """Variabel tambahan tiap model, (M, D, 24): baris yang sama dengan yang dipakai kisi live `dataset.load_forecast`."""
    out = {v: np.full((len(model_ids), len(days), 24), np.nan) for v in EXTRA_VARS}
    first, index = day_start(days[0]), {sid: i for i, sid in enumerate(model_ids.values())}
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT DISTINCT ON (source_id, valid_at) source_id, valid_at, {', '.join(EXTRA_VARS)} FROM forecast_values "
            "WHERE location_id = %s AND source_id = ANY(%s) AND valid_at > %s AND valid_at <= %s AND lead_h < %s "
            "ORDER BY source_id, valid_at, lead_bucket",
            (lid, list(index), first, first + timedelta(days=len(days)), MAX_LEAD_H))
        for sid, valid_at, *values in cur.fetchall():
            d, k = divmod(int((valid_at - first).total_seconds()) // 3600 - 1, 24)
            for name, x in zip(EXTRA_VARS, values, strict=True):
                if x is not None:
                    out[name][index[sid], d, k] = x
    return out


def extra_hourly(values: dict[str, np.ndarray], sel: np.ndarray, in_use: np.ndarray) -> dict:
    """`sel` = indeks jam `hourly.times`; `in_use` = model yang tidak dikeluarkan karena terlalu lama."""
    cut = {name: x.reshape(len(x), -1)[:, sel] for name, x in values.items()}
    digits = {"pmsl": 1, "gust": 1}
    return {**{name: _mat(x) if name in digits else [_whole(row) for row in x] for name, x in cut.items()},
            "stats": {name: model_stats(np.where(in_use[:, None], cut[name], np.nan), digits.get(name, 0)) for name in COMPARABLE_VARS}}


def extra_daily(values: dict[str, np.ndarray], days: slice) -> dict:
    """Ringkasan sehari penuh; syarat jamnya sama dengan `daily`."""
    def per(name: str, reduce: Callable) -> np.ndarray:
        return per_day(values[name][:, days], reduce)

    return {"pmsl_mean": _mat(per("pmsl", np.nanmean)), "gust_max": _mat(per("gust", np.nanmax)),
            **{f"{name}_{kind}": [_whole(row) for row in per(name, reduce)] for name, kind, reduce in (
                ("vis", "min", np.nanmin), ("cape", "max", np.nanmax), ("lcc", "mean", np.nanmean), ("mcc", "mean", np.nanmean),
                ("hcc", "mean", np.nanmean))}}


def extra_station(rows: list[tuple], station: dict) -> dict:
    """Tekanan, hembusan, jarak pandang, dan awan dari laporan yang sama dengan `station_data` (hasilnya = `station`)."""
    local = [r[0].astimezone(WIB) for r in rows]
    qnh, gust, vis = np.array([[np.nan if x is None else x for x in r[7:10]] for r in rows], dtype=float).T
    hour, day = np.array([x.hour for x in local]), np.array([x.date().isoformat() for x in local])
    enough = [n >= MIN_REPORTS_PER_DAY for n in station["days"]["n_reports"]]
    hours, days = [hour == h for h in range(24)], [(day == d) & ok for d, ok in zip(station["days"]["dates"], enough)]

    def each(reduce: Callable, values: np.ndarray, members: list[np.ndarray]) -> np.ndarray:
        kept = [values[m & np.isfinite(values)] for m in members]
        return np.array([reduce(x) if x.size else np.nan for x in kept])

    recent = rows[len(rows) - len(station["recent"]["times"]):]
    start = len(rows) - len(recent)
    return {
        "by_hour": {"qnh_mean": lst(each(np.mean, qnh, hours)), "vis_n": [int(np.isfinite(vis[m]).sum()) for m in hours],
                    "vis_below": [int((vis[m] < VIS_CAP_M).sum()) for m in hours]},
        "days": {"qnh_mean": lst(each(np.mean, qnh, days)), "vis_min": _whole(each(np.min, vis, days))},
        "recent": {"qnh": _whole(qnh[start:]), "gust": lst(gust[start:]), "vis": _whole(vis[start:]), "sky": [r[10] for r in recent],
                   "base_m": _whole([np.nan if (base := sky_base_m(r[10])) is None else base for r in recent])},
    }


def load_pairs(conn, lid: int, icao: str, model_ids: dict[str, int]) -> list[tuple]:
    """Prakiraan dan laporan stasiun pada jam bulat yang sama: per model × lead satu baris (model, lead, lalu lima deret
    sejajar: waktu epoch, pmsl, qnh, jarak pandang model, jarak pandang stasiun)."""
    code = {sid: c for c, sid in model_ids.items()}
    with conn.cursor() as cur:
        cur.execute(
            "SELECT v.source_id, v.lead_bucket, array_agg(extract(epoch FROM v.valid_at)::float8), array_agg(v.pmsl), array_agg(o.qnh), "
            "array_agg(v.vis), array_agg(o.vis) FROM forecast_values v JOIN observations o ON o.observed_at = v.valid_at AND o.station = %s "
            "WHERE v.location_id = %s AND v.source_id = ANY(%s) AND v.lead_bucket <= 2 "
            "AND ((v.pmsl IS NOT NULL AND o.qnh IS NOT NULL) OR (v.vis IS NOT NULL AND o.vis IS NOT NULL)) GROUP BY 1, 2",
            (icao, lid, list(code)))
        return [(code[sid], *rest) for sid, *rest in cur.fetchall()]


def extra_check(pairs: list[tuple], model_ids: Sequence[str], icao: str, elevation_m: float | None) -> dict | None:
    """Galat mentah tekanan dan jarak pandang tiap model terhadap stasiun. Tidak ada parameter yang disetel dari data ini.

    Jarak pandang model dipotong pada batas METAR (10 km) sebelum dibandingkan; `mae_cap` = galat bila selalu ditebak
    10 km. Angka galat dikosongkan selama harinya kurang dari `min_days`.
    """
    if not pairs:
        return None
    series = {(code, lead): np.array(columns, dtype=float) for code, lead, *columns in pairs}      # None → NaN
    rows = []
    for name, column in zip(CHECK_VARS, (1, 3), strict=True):
        capped, digits = name == "vis", 0 if name == "vis" else 2
        for lead, code in ((lead, code) for lead in range(len(LEADS)) for code in model_ids if (code, lead) in series):
            at, forecast, seen = series[code, lead][[0, column, column + 1]]
            both = np.isfinite(forecast) & np.isfinite(seen)
            if not both.any():
                continue
            forecast, seen = np.minimum(forecast[both], VIS_CAP_M) if capped else forecast[both], seen[both]
            n_days = np.unique((at[both] + UTC_OFFSET_S) // 86400).size
            sound = n_days >= stats.MIN_DAYS
            rows.append({
                "var": name, "lead": LEADS[lead], "id": code, "n_hours": int(both.sum()), "n_days": int(n_days),
                "bias": val((forecast - seen).mean(), digits) if sound else None, "mae": val(np.abs(forecast - seen).mean(), digits) if sound else None,
                "n_below": int((seen < VIS_CAP_M).sum()) if capped else None,
                "mae_cap": val((VIS_CAP_M - seen).mean(), digits) if capped and sound else None,
            })
    return {"station": icao, "elevation_m": elevation_m, "from": int(min(x[0].min() for x in series.values())),
            "to": int(max(x[0].max() for x in series.values())), "min_days": stats.MIN_DAYS, "rows": rows}


def extra_data(values: dict[str, np.ndarray], live: Live, n_days: int, in_use: np.ndarray, station: dict | None, check: dict | None) -> dict:
    return {
        "vis_cap_m": VIS_CAP_M, "hourly": extra_hourly(values, _shown_hours(live), in_use),
        "daily": extra_daily(values, slice(live.today_index, live.today_index + n_days)), "station": station, "check": check,
    }


# --------------------------------------------------------------------------- peringatan dini

@dataclass(frozen=True)
class StoredAlert:
    """Satu peringatan tersimpan. Pesan pembatalan ikut dimuat karena menentukan status peringatan lain."""
    header: bmkg_alerts.Header
    certainty: str | None
    cap_id: str
    event: str | None
    headline: str | None
    severity: str | None
    urgency: str | None
    onset: datetime | None
    expires: datetime | None
    polygons: list | None
    fetched_at: datetime


def load_alerts(conn, now: datetime) -> tuple[datetime | None, list[StoredAlert]]:
    """(peringatan pertama yang tersimpan, peringatan 30 hari terakhir)."""
    with conn.cursor() as cur:
        cur.execute("SELECT min(fetched_at) FROM alerts")
        since = (cur.fetchone() or (None,))[0]
        # Daftar wilayah dibuang dari CAP mentah sebelum dikirim: itu hampir seluruh isinya dan tidak dipakai di sini.
        cur.execute(
            "SELECT regexp_replace(raw, '<area>.*</area>', ''), cap_id, event, headline, severity, urgency, onset, expires, polygons, "
            "fetched_at FROM alerts WHERE fetched_at > %s ORDER BY coalesce(onset, fetched_at) DESC",
            (now - timedelta(days=ALERT_LOG_DAYS),))
        return since, [StoredAlert(bmkg_alerts.read_header(raw), bmkg_alerts.read_certainty(raw), *rest) for raw, *rest in cur.fetchall()]


def alert_log_data(since: datetime | None, alerts: list[StoredAlert], lat: float, lon: float, now: datetime) -> dict:
    ended = bmkg_alerts.ended_references([a.header for a in alerts])
    issued = [a for a in alerts if a.header.msg_type != "Cancel"]
    items = [{
        "id": a.cap_id, "event": a.event or "", "headline": a.headline or "", "severity": a.severity, "urgency": a.urgency,
        "certainty": a.certainty, "sent": _ts(a.header.sent), "onset": _ts(a.onset), "expires": _ts(a.expires),
        "active": bmkg_alerts.is_active(a.header, a.onset, a.expires, a.fetched_at, ended, now),
    } for a in issued if any(in_ring(ring, lat, lon) for ring in a.polygons or [])]
    return {"since": _ts(since), "items": items, "unmapped": sum(not a.polygons for a in issued)}


# --------------------------------------------------------------------------- satu siklus

@dataclass
class Shared:
    """Yang dihitung sekali per siklus untuk semua lokasi."""
    inventory: dict[int, list[dict]]                # id lokasi → baris `inventory.forecasts`
    observations: dict[str, dict]                   # ICAO → `inventory.observations`
    failures: dict[str, int]
    alerts_since: datetime | None
    alerts: list[StoredAlert]
    dropped: frozenset[str]
    evaluations: dict[str, dict[int, backtest.Evaluation]] = field(default_factory=dict)       # lokasi donor → lead → hasil
    everywhere: list[dict] = field(default_factory=list)
    blocks: dict[str, dict] = field(default_factory=dict)                                       # lokasi donor → bagian verifikasi


def _filled(columns: tuple[str, ...], counts: Sequence[int]) -> dict[str, int]:
    return dict(zip(columns, (int(n) for n in counts), strict=True))


def load_shared(conn, plans: dict[str, Plan], verifs: dict[str, dict[int, Verif]], dropped: frozenset[str], now: datetime) -> Shared:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT v.location_id, s.code, v.lead_bucket, v.run_id IS NULL, count(*), min(v.valid_at), max(v.valid_at), "
            + ", ".join(f"count(v.{c})" for c in FORECAST_COLUMNS)
            + " FROM forecast_values v JOIN sources s ON s.id = v.source_id WHERE v.lead_bucket <= 2 "
            "GROUP BY 1, 2, 3, 4, s.sort ORDER BY s.sort, 3, 4")
        inventory: dict[int, list[dict]] = {}
        for lid, code, bucket, backfill, n, first, last, *counts in cur.fetchall():
            inventory.setdefault(lid, []).append({
                "source": code, "lead": LEADS[bucket], "origin": "backfill" if backfill else "live", "rows": int(n),
                "from": _ts(first), "to": _ts(last), "filled": _filled(FORECAST_COLUMNS, counts)})
        cur.execute("SELECT station, count(*), min(observed_at), max(observed_at), count(t), count(rh), count(ws), count(wd), "
                    "count(nullif(raw_wx, '')), count(qnh), count(gust), count(vis), count(sky) FROM observations GROUP BY station")
        observations = {icao: {"station": icao, "rows": int(n), "from": _ts(first), "to": _ts(last), "filled": _filled(STATION_COLUMNS, counts)}
                        for icao, n, first, last, *counts in cur.fetchall()}
        cur.execute("SELECT source_key, consecutive_failures FROM source_status")
        failures = {key: int(n) for key, n in cur.fetchall()}
    shared = Shared(inventory, observations, failures, *load_alerts(conn, now), dropped)
    for code, verif in verifs.items():
        try:
            shared.evaluations[code] = {b: backtest.evaluate(verif[b].grid, verif[b].truth, b, verif[b].hind) for b in backtest.LEADS}
        except Exception:
            log.exception("evaluasi %s gagal", code)        # lokasi yang memakainya dicatat gagal, yang lain tetap jalan
    shared.everywhere = reliability_data("all", [e for code, e in shared.evaluations.items() if plans[code].coverage == OBSERVED])
    return shared


def load_runs(conn, lid: int) -> list[dict]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT code, issued_at, issued_est, fetched_at, n_values FROM ("
            "SELECT s.code, s.sort, r.issued_at, r.issued_est, r.fetched_at, r.n_values, "
            "row_number() OVER (PARTITION BY r.source_id ORDER BY r.issued_at DESC) AS k "
            "FROM forecast_runs r JOIN sources s ON s.id = r.source_id WHERE r.location_id = %s) q "
            "WHERE k <= %s ORDER BY sort, issued_at DESC", (lid, MAX_RUNS))
        return [{"source": code, "issued_at": _ts(issued), "issued_est": bool(est), "fetched_at": _ts(fetched), "n_values": int(n)}
                for code, issued, est, fetched, n in cur.fetchall()]


@dataclass(frozen=True)
class Ready:
    """Hasil satu lokasi dari siklus prakiraan yang dipakai lagi di sini."""
    loc: Location
    lid: int
    plan: Plan
    basis: str                          # dasar skor: 'verified' | 'borrowed' | 'none'
    verif: dict[int, Verif] | None      # milik sendiri atau pinjaman
    own: dict[int, Verif] | None
    live: Live
    used: Grid                          # kisi live tanpa model yang dikeluarkan
    p1: Params
    p2: Params
    notes: dict[str, str | None]


def verification_data(r: Ready, settings: Settings, shared: Shared, corrected: bool) -> dict | None:
    if r.basis == "none" or not r.verif:
        return None
    donor = settings.location(r.plan.donor)
    if donor.code not in shared.evaluations:
        raise RuntimeError(f"evaluasi {donor.code} tidak tersedia")
    if donor.code not in shared.blocks:
        shared.blocks[donor.code] = verification_block(r.verif, shared.evaluations[donor.code], shared.everywhere, shared.dropped)
    station = r.plan.nearest
    return {
        "basis": r.basis,
        "measured_at": {"location_id": donor.code, "location_name": donor.name, "icao": station.icao, "station_name": station.name,
                        "distance_km": round(r.plan.distance_km, 1)},
        "bias_applied": corrected, **shared.blocks[donor.code],
    }


def analysis_data(conn, settings: Settings, r: Ready, shared: Shared, model_ids: dict[str, int], now: datetime) -> dict:
    today, observed = now.astimezone(WIB).date(), r.plan.coverage == OBSERVED
    p1, p2 = (freshness.without(p, shared.dropped) for p in (r.p1, r.p2))
    corrected = r.basis == "verified" and "verified" in (p1.basis, p2.basis)
    climatology = None
    if r.basis != "none" and r.verif:
        climatology = bm.block_climatology(r.verif[1].truth.O3[r.verif[1].window])
    hourly = hourly_data(r.live, r.used, p1, p2, corrected)
    daily = daily_data(r.live, r.used, rated=r.plan.coverage != NONE)
    reports = load_station(conn, r.plan.station) if observed else []
    station = station_data(reports, r.plan.nearest.icao, r.plan.nearest.name, now) if observed else None
    check = extra_check(load_pairs(conn, r.lid, r.plan.station, model_ids), list(model_ids), r.plan.nearest.icao,
                        r.plan.nearest.elevation_m) if observed else None
    extra = extra_data(load_extra(conn, r.lid, model_ids, r.live.grid.days), r.live, len(daily["dates"]),
                       np.array([code not in shared.dropped for code in model_ids]), extra_station(reports, station) if station else None, check)
    return {
        "location_id": r.loc.code, "model_ids": list(model_ids), "method": method_data(),
        "sources": sources_data(settings, r.loc, p1, shared.failures), "runs": load_runs(conn, r.lid),
        "inventory": {"forecasts": shared.inventory.get(r.lid, []),
                      "observations": shared.observations.get(r.plan.station) if observed else None},
        "hourly": hourly, "blocks_3h": blocks_data(r.live, r.used, p1, p2, climatology),
        "daily": daily,
        "archive": archive_data(load_archive(conn, r.lid, model_ids, r.own, now), today),
        "published": published_data(*load_published(conn, r.lid, hourly["times"], today), hourly["times"]),
        "verification": verification_data(r, settings, shared, corrected),
        "station": station, "extra": extra,
        "alert_log": alert_log_data(shared.alerts_since, shared.alerts, r.loc.lat, r.loc.lon, now),
        "notes": r.notes,
    }
