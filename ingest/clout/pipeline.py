"""Satu siklus: verifikasi → parameter blend → blend live → payload jadi untuk API."""
from __future__ import annotations

import json
import logging
import warnings
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

import numpy as np
import psycopg

from clout import blending
from clout import blendmath as bm
from clout.backtest import history_days
from clout.blending import Blend, Params, confidence_label
from clout.config import RAIN_3H_MM, WIB, Location, Settings, distance_km
from clout.dataset import Grid, Truth, block_sums, load_forecast, load_truth, local_days
from clout.db import Ids, load_ids
from clout.publish import bits, build_health, envelope, ints, lst, val, write_payload

log = logging.getLogger("clout.pipeline")

LEADS = {0: ("d0", "Run terakhir sebelum kejadian"), 1: ("d1", "±1 hari sebelumnya"), 2: ("d2", "±2 hari sebelumnya")}
HORIZON_H = 72
PAST_DAYS = 2            # hari lampau yang ikut dimuat untuk grafik perbandingan
HISTORY_DAYS = 60
DAY_NAMES = ("Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu")
MONTHS = ("Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des")


@dataclass
class Verif:
    grid: Grid
    truth: Truth
    hind: blending.Hindcast
    window: slice
    rows: dict[str, dict]
    params: Params


def _nanmax(a: np.ndarray, axis: int) -> np.ndarray:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmax(a, axis=axis)


def _nanmean(a: np.ndarray, axis: int | None = None):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmean(a, axis=axis)


# --------------------------------------------------------------------------- verifikasi

def verify_location(conn, loc: Location, lid: int, model_ids: dict[str, int], bmkg_id: int | None, now: datetime) -> dict[int, Verif]:
    days = history_days(conn, lid, now)
    truth = load_truth(conn, loc.station, days)
    out: dict[int, Verif] = {}
    for bucket in LEADS:
        grid = load_forecast(conn, lid, model_ids, days, bucket, bmkg_id)
        hind = blending.walk_forward(grid, truth, gap=bucket)
        window = slice(max(0, len(days) - blending.WINDOW_DAYS), len(days))
        out[bucket] = Verif(grid, truth, hind, window, blending.score_rows(grid, truth, hind, window), blending.fit(grid, truth, window))
    return out


_METRICS = {
    "t": ("n_hours", {"mae": "t_mae", "bias": "t_bias", "mae_debiased": "t_mae_debiased"}),
    "rain_daily": ("n_days", {"csi": "rain_csi_daily", "pod": "rain_pod_daily", "far": "rain_far_daily", "acc": "rain_acc_daily", "brier": "rain_brier_daily"}),
    "rain_3h": ("n_blocks", {"csi": "rain_csi_3h", "brier": "rain_brier_3h"}),
}


def save_verification(conn, ids: Ids, lid: int, verif: dict[int, Verif]) -> None:
    with conn.cursor() as cur:
        for bucket, v in verif.items():
            if not v.grid.days:
                continue
            window_end = v.grid.days[-1]
            for code, row in v.rows.items():
                sid = ids.source.get(code)
                if sid is None:
                    continue
                for var, (n_key, metrics) in _METRICS.items():
                    for metric, key in metrics.items():
                        cur.execute(
                            "INSERT INTO verification_scores (source_id, location_id, lead_bucket, var, metric, window_end, window_days, value, n) "
                            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (source_id, location_id, lead_bucket, var, metric, window_end) "
                            "DO UPDATE SET value = EXCLUDED.value, n = EXCLUDED.n, window_days = EXCLUDED.window_days",
                            (sid, lid, bucket, var, metric, window_end, blending.WINDOW_DAYS, row[key], row[n_key]),
                        )
        params = {LEADS[b][0]: v.params.to_json() for b, v in verif.items()}
        if verif[1].grid.days:
            cur.execute(
                "INSERT INTO blend_params (location_id, window_end, window_days, params) VALUES (%s, %s, %s, %s) "
                "ON CONFLICT (location_id, window_end) DO UPDATE SET params = EXCLUDED.params, window_days = EXCLUDED.window_days",
                (lid, verif[1].grid.days[-1], blending.WINDOW_DAYS, json.dumps(params)),
            )


# --------------------------------------------------------------------------- blend live

@dataclass
class Live:
    grid: Grid
    blend: Blend
    extra: dict[str, np.ndarray]     # rh, ws, wd, tcc → (D, 24)
    params: Params                   # parameter lead ±1 hari (dipakai juga untuk 0–24 jam)
    today_index: int
    now_ts: int
    hour_ts: int


def _select(use2_h: np.ndarray, b1: Blend, b2: Blend) -> Blend:
    use2_3 = use2_h[:, 2::3]
    use2_d = use2_h.any(axis=1)
    pick = {24: use2_h, 8: use2_3}
    out = {}
    for name in Blend.__dataclass_fields__:
        a1, a2 = getattr(b1, name), getattr(b2, name)
        mask = use2_d if a1.ndim == 1 else pick[a1.shape[1]]
        out[name] = np.where(mask, a2, a1)
    return Blend(**out)


def live_blend(conn, lid: int, model_ids: dict[str, int], bmkg_id: int | None, p1: Params, p2: Params, now: datetime) -> Live:
    today = now.astimezone(WIB).date()
    days = local_days(today - timedelta(days=PAST_DAYS), today + timedelta(days=3))
    grid = load_forecast(conn, lid, model_ids, days, None, bmkg_id)
    now_ts = int(now.timestamp())
    remaining = int((grid.times[PAST_DAYS] > now_ts).sum())
    min_hours = np.full(len(days), 22)
    if remaining >= 3:
        min_hours[PAST_DAYS] = min(22, remaining)
    b1 = blending.apply(p1, grid.T, grid.P, grid.cat3, min_hours)
    b2 = blending.apply(p2, grid.T, grid.P, grid.cat3, min_hours)
    lead = _nanmax(grid.B, axis=0)
    blend = _select(np.nan_to_num(lead, nan=0.0) >= 2, b1, b2)
    ones = np.ones(len(grid.models))
    extra = {v: bm.wmean(grid.X[v], ones) for v in ("rh", "ws", "tcc")}
    extra["wd"] = bm.circular_mean_deg(grid.X["wd"])
    return Live(grid, blend, extra, p1, PAST_DAYS, now_ts, now_ts - now_ts % 3600)


def save_blend(conn, lid: int, live: Live, now: datetime) -> None:
    g, b = live.grid, live.blend
    times = g.times.ravel()
    flat = {k: v.ravel() for k, v in {"t": b.t, "precip": b.precip, "conf": b.conf, "spread": b.t_spread, "n": b.n_models, **live.extra}.items()}
    p3 = np.repeat(b.p3, 3, axis=1).ravel()

    def f(x):
        return float(x) if np.isfinite(x) else None

    rows = []
    for i in np.flatnonzero((times >= live.hour_ts) & np.isfinite(flat["t"])):
        lead = int((times[i] - live.now_ts) // 86400)
        if lead > 2:
            continue
        rows.append((lid, datetime.fromtimestamp(int(times[i]), UTC), max(lead, 0), now, f(flat["t"][i]), f(flat["rh"][i]),
                     f(flat["precip"][i]), f(flat["ws"][i]), f(flat["wd"][i]), f(flat["tcc"][i]), f(p3[i]), f(flat["conf"][i]),
                     f(flat["spread"][i]), int(flat["n"][i])))
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO blends (location_id, valid_at, lead_bucket, issued_at, t, rh, precip, ws, wd, tcc, rain_prob, confidence, t_spread, n_models) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (location_id, valid_at, lead_bucket) DO UPDATE SET "
            "issued_at = EXCLUDED.issued_at, t = EXCLUDED.t, rh = EXCLUDED.rh, precip = EXCLUDED.precip, ws = EXCLUDED.ws, wd = EXCLUDED.wd, "
            "tcc = EXCLUDED.tcc, rain_prob = EXCLUDED.rain_prob, confidence = EXCLUDED.confidence, t_spread = EXCLUDED.t_spread, n_models = EXCLUDED.n_models",
            rows,
        )
        for d in range(live.today_index, len(g.days)):
            if not np.isfinite(b.pd[d]):
                continue
            tmin, tmax = _day_range(b.t[d])
            cur.execute(
                "INSERT INTO blend_daily (location_id, day, lead_bucket, rain_prob, precip, t_min, t_max, confidence) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (location_id, day, lead_bucket) DO UPDATE SET rain_prob = EXCLUDED.rain_prob, "
                "precip = EXCLUDED.precip, t_min = EXCLUDED.t_min, t_max = EXCLUDED.t_max, confidence = EXCLUDED.confidence",
                (lid, g.days[d], d - live.today_index, f(b.pd[d]), f(b.precipd[d]), tmin, tmax, f(b.confd[d])),
            )


# --------------------------------------------------------------------------- teks

def _day_range(t_row: np.ndarray) -> tuple[float | None, float | None]:
    ok = np.isfinite(t_row)
    if ok.sum() < 12:
        return None, None
    return float(t_row[ok].min()), float(t_row[ok].max())


def _clock(ts: int) -> str:
    return f"{datetime.fromtimestamp(ts, WIB):%H.%M}"


def _day_word(day: date, today: date) -> str:
    delta = (day - today).days
    if delta in (0, 1, 2):
        return ("Hari ini", "Besok", "Lusa")[delta]
    return f"{DAY_NAMES[day.weekday()]} {day.day} {MONTHS[day.month - 1]}"


def _rain_phrase(p: float) -> str:
    if p >= 0.8:
        return "hampir pasti hujan"
    if p >= 0.6:
        return "kemungkinan besar hujan"
    if p >= 0.4:
        return "bisa hujan, bisa tidak"
    if p >= 0.2:
        return "kemungkinan kecil hujan"
    return "kemungkinan besar tidak hujan"


def _temp_phrase(tmin, tmax) -> str:
    return "" if tmin is None else f"suhu {tmin:.0f}–{tmax:.0f} °C"


def short_name(loc: Location) -> str:
    return loc.name.split(",")[0].split(" (")[0]


# --------------------------------------------------------------------------- payload per lokasi

def location_json(loc: Location, settings: Settings) -> dict:
    station = None
    if loc.station:
        s = settings.station(loc.station)
        station = {"icao": s.icao, "name": s.name, "lat": s.lat, "lon": s.lon,
                   "distance_km": round(distance_km(loc.lat, loc.lon, s.lat, s.lon), 1)}
    return {"id": loc.code, "name": loc.name, "region": loc.region, "lat": loc.lat, "lon": loc.lon, "adm4": loc.adm4,
            "station": station, "verified": station is not None, "weights_from": None if station else loc.weights_from}


def _weights(params: Params) -> dict:
    t = {code: round(float(w), 3) for code, w in zip(params.models, params.w_t) if w > 0}
    rain = {code: round(float(w), 3) for code, w in zip([*params.models, "bmkg"], params.w_rd) if w > 0}
    return {"basis": params.basis, "window_days": blending.WINDOW_DAYS, "n_days": params.n_days, "t": t, "rain": rain}


def forecast_data(loc: Location, settings: Settings, live: Live, now: datetime) -> dict:
    g, b = live.grid, live.blend
    today = now.astimezone(WIB).date()
    times = g.times.ravel()
    end_ts = live.hour_ts + HORIZON_H * 3600
    t_flat = b.t.ravel()
    idx = np.flatnonzero((times >= live.hour_ts) & (times <= end_ts) & np.isfinite(t_flat))
    sel = slice(int(idx[0]), int(idx[-1]) + 1) if idx.size else slice(0, 0)
    hourly = {
        "times": ints(times[sel]), "t": lst(t_flat[sel]), "rh": lst(live.extra["rh"].ravel()[sel], 0),
        "precip": lst(b.precip.ravel()[sel], 2), "ws": lst(live.extra["ws"].ravel()[sel]), "wd": lst(live.extra["wd"].ravel()[sel], 0),
        "tcc": lst(live.extra["tcc"].ravel()[sel], 0), "rain_prob": lst(np.repeat(b.p3, 3, axis=1).ravel()[sel], 2),
        "confidence": lst(b.conf.ravel()[sel], 2), "t_spread": lst(b.t_spread.ravel()[sel], 2), "n_models": ints(b.n_models.ravel()[sel]),
    }

    starts = g.block_starts.ravel()
    p3, cat3 = b.p3.ravel(), g.cat3.ravel()
    wx3 = [w for row in g.wx3 for w in row]
    bidx = np.flatnonzero((starts + 10800 > live.now_ts) & (starts <= end_ts) & (np.isfinite(p3) | np.isfinite(cat3)))
    bsel = slice(int(bidx[0]), int(bidx[-1]) + 1) if bidx.size else slice(0, 0)
    blocks = {
        "times": ints(starts[bsel]), "rain_prob": lst(p3[bsel], 2), "precip": lst(b.precip3.ravel()[bsel], 2),
        "confidence": lst(b.conf3.ravel()[bsel], 2), "bmkg_rain": bits(cat3[bsel]), "bmkg_desc": wx3[bsel],
    }

    daily = []
    for d in range(live.today_index, len(g.days)):
        tmin, tmax = _day_range(b.t[d])
        p = b.pd[d]
        if not np.isfinite(p) and tmin is None:
            continue
        start = int(g.times[d, 0]) - 3600
        parts = [f"{_rain_phrase(p).capitalize()} ({p:.0%})" if np.isfinite(p) else "Peluang hujan belum bisa dihitung", _temp_phrase(tmin, tmax)]
        daily.append({
            "date": g.days[d].isoformat(), "from": start, "to": start + 86400, "t_min": val(tmin, 1), "t_max": val(tmax, 1),
            "precip": val(b.precipd[d], 1), "rain_prob": val(p), "confidence": val(b.confd[d]),
            "confidence_label": confidence_label(b.confd[d]), "text": "; ".join(x for x in parts if x) + ".",
        })

    return {
        "location": location_json(loc, settings), "summary": _summary(loc, live, today),
        "hourly": hourly, "blocks_3h": blocks, "daily": daily, "weights": _weights(live.params),
    }


def _summary(loc: Location, live: Live, today: date) -> dict:
    g, b = live.grid, live.blend
    d = live.today_index
    local_hour = datetime.fromtimestamp(live.now_ts, WIB).hour
    if local_hour >= 20 or not np.isfinite(b.pd[d]):
        d += 1
    sources = [c for c, w in zip([*live.params.models, "bmkg"], live.params.w_rd) if w > 0]
    if d >= len(g.days) or not np.isfinite(b.pd[d]):
        return {"text": "Data prakiraan belum cukup untuk menarik kesimpulan.", "confidence": None, "confidence_label": None,
                "confidence_status": blending.CONFIDENCE_STATUS, "period_from": live.now_ts, "period_to": live.now_ts, "sources": sources, "bmkg_text": None}
    p = float(b.pd[d])
    start = int(g.times[d, 0]) - 3600
    period_from = max(start, live.hour_ts)
    text = f"{_day_word(g.days[d], today)} di {short_name(loc)} {_rain_phrase(p)} ({p:.0%})"
    starts = g.block_starts[d]
    open_blocks = np.flatnonzero((starts + 10800 > live.now_ts) & np.isfinite(b.p3[d]))
    peak = None
    if open_blocks.size:
        j = int(open_blocks[np.argmax(b.p3[d][open_blocks])])
        if b.p3[d, j] >= 0.4:
            peak = j
            text += f", paling mungkin pukul {_clock(int(starts[j]))}–{_clock(int(starts[j]) + 10800)} WIB"
    tmin, tmax = _day_range(b.t[d])
    if tmin is not None:
        text += f"; {_temp_phrase(tmin, tmax)}"
    label = confidence_label(b.confd[d])
    n = int(b.n_vote_d[d])
    k = round(float(b.agree_d[d]) * n) if n else 0
    text += f". Keyakinan {label}: {k} dari {n} model memprakirakan hujan ≥ 1 mm."
    if live.params.basis != "verified":
        text += " Bobot belum diverifikasi di titik ini." if live.params.basis == "borrowed" else " Bobot masih rata (belum ada verifikasi)."

    bmkg_text = None
    descs = [(int(starts[j]), g.wx3[d][j], g.cat3[d, j]) for j in range(8) if g.wx3[d][j] and starts[j] + 10800 > live.now_ts]
    if descs:
        rainy = [x for x in descs if x[2] == 1]
        if peak is not None and g.wx3[d][peak]:
            bmkg_text = f"BMKG: {g.wx3[d][peak]} pada {_clock(int(starts[peak]))}–{_clock(int(starts[peak]) + 10800)} WIB"
        elif rainy:
            bmkg_text = f"BMKG: {rainy[0][1]} pada {_clock(rainy[0][0])}–{_clock(rainy[0][0] + 10800)} WIB"
        else:
            names = [x[1] for x in descs]
            bmkg_text = f"BMKG: {max(set(names), key=names.count)}"
    return {"text": text, "confidence": val(b.confd[d]), "confidence_label": label,
            "confidence_status": blending.CONFIDENCE_STATUS, "period_from": period_from,
            "period_to": start + 86400, "sources": sources, "bmkg_text": bmkg_text}


def _load_obs(conn, station: str | None, t0: int, t1: int) -> list[tuple]:
    if not station:
        return []
    with conn.cursor() as cur:
        cur.execute(
            "SELECT observed_at, t, rain, rh, ws, wd FROM observations WHERE station = %s AND observed_at >= %s AND observed_at <= %s ORDER BY observed_at",
            (station, datetime.fromtimestamp(t0, UTC), datetime.fromtimestamp(t1, UTC)),
        )
        return [(int(ts.timestamp()), t, rain, rh, ws, wd) for ts, t, rain, rh, ws, wd in cur.fetchall()]


def compare_data(conn, loc: Location, settings: Settings, live: Live, labels: dict[str, str]) -> dict:
    g, b = live.grid, live.blend
    times = g.times.ravel()
    start_ts, end_ts = live.hour_ts - 24 * 3600, live.hour_ts + HORIZON_H * 3600
    idx = np.flatnonzero((times >= start_ts) & (times <= end_ts))
    sel = slice(int(idx[0]), int(idx[-1]) + 1)
    axis = times[sel]
    n = axis.size
    M = len(g.models)
    T, P = g.T.reshape(M, -1)[:, sel], g.P.reshape(M, -1)[:, sel]
    X = {v: g.X[v].reshape(M, -1)[:, sel] for v in ("rh", "ws", "wd", "tcc")}
    none_bits = [None] * n
    in_blend = {c for c, w in zip(live.params.models, live.params.w_t) if w > 0}
    series = [{
        "id": "blend", "label": labels["blend"], "role": "blend", "issued_at": live.now_ts, "in_blend": True,
        "t": lst(b.t.ravel()[sel]), "rh": lst(live.extra["rh"].ravel()[sel], 0), "precip": lst(b.precip.ravel()[sel], 2),
        "ws": lst(live.extra["ws"].ravel()[sel]), "wd": lst(live.extra["wd"].ravel()[sel], 0),
        "tcc": lst(live.extra["tcc"].ravel()[sel], 0), "rain": none_bits,
    }]
    for m, code in enumerate(g.models):
        if not np.isfinite(T[m]).any() and not np.isfinite(P[m]).any():
            continue
        issued = g.issued.get(code)
        series.append({
            "id": code, "label": labels[code], "role": "model", "issued_at": int(issued.timestamp()) if issued else None,
            "in_blend": code in in_blend, "t": lst(T[m]), "rh": lst(X["rh"][m], 0), "precip": lst(P[m], 2),
            "ws": lst(X["ws"][m]), "wd": lst(X["wd"][m], 0), "tcc": lst(X["tcc"][m], 0), "rain": none_bits,
        })

    # BMKG: nilai tiap 3 jam langsung dari tabel (tidak lewat kisi model)
    bmkg = _official_series(conn, loc, axis)
    if bmkg is not None:
        series.append({"id": "bmkg", "label": labels["bmkg"], "role": "official", "in_blend": "bmkg" in _weights(live.params)["rain"], **bmkg})

    obs = _load_obs(conn, loc.station, int(axis[0]) - 3600, live.now_ts)
    if obs:
        pos = {int(t): i for i, t in enumerate(axis)}
        ot, orain = [None] * n, [None] * n
        orh, ows, owd = [None] * n, [None] * n, [None] * n
        for ts, t, rain, rh, ws, wd in obs:
            if ts in pos:
                i = pos[ts]
                ot[i] = None if t is None else round(t, 1)
                orh[i] = None if rh is None else round(rh)
                ows[i] = None if ws is None else round(ws, 1)
                owd[i] = None if wd is None else round(wd)
            slot = pos.get(ts + (-ts) % 3600)          # jam yang berakhir setelah laporan ini
            if slot is not None and rain is not None:
                orain[slot] = max(orain[slot] or 0, int(rain))
        nulls = [None] * n
        series.append({"id": "obs", "label": f"Observasi {loc.station}", "role": "observation", "issued_at": None, "in_blend": False,
                       "t": ot, "rh": orh, "precip": nulls, "ws": ows, "wd": owd, "tcc": nulls, "rain": orain})

    starts = g.block_starts.ravel()
    bidx = np.flatnonzero((starts + 10800 > start_ts) & (starts <= end_ts))
    bsel = slice(int(bidx[0]), int(bidx[-1]) + 1)
    bs = starts[bsel]
    nb = bs.size
    sums = block_sums(g.P).reshape(M, -1)[:, bsel]
    p3 = b.p3.ravel()[bsel]
    rows = [{"id": "blend", "label": labels["blend"], "role": "blend", "precip": lst(b.precip3.ravel()[bsel], 2),
             "rain": bits(np.where(np.isfinite(p3), (p3 >= 0.5).astype(float), np.nan)), "prob": lst(p3, 2)}]
    for m, code in enumerate(g.models):
        if np.isfinite(sums[m]).any():
            rows.append({"id": code, "label": labels[code], "role": "model", "precip": lst(sums[m], 2),
                         "rain": bits(np.where(np.isfinite(sums[m]), (sums[m] >= RAIN_3H_MM).astype(float), np.nan))})
    cat = g.cat3.ravel()[bsel]
    if np.isfinite(cat).any():
        rows.append({"id": "bmkg", "label": labels["bmkg"], "role": "official", "precip": [None] * nb, "rain": bits(cat)})
    if obs:
        flags: list[int | None] = [None] * nb
        first = int(bs[0])
        for ts, _, rain, *_rest in obs:
            j = (ts - first) // 10800
            if 0 <= j < nb and ts >= first and rain is not None:
                flags[j] = max(flags[j] or 0, int(rain))
        rows.append({"id": "obs", "label": f"Observasi {loc.station}", "role": "observation", "precip": [None] * nb, "rain": flags})

    return {
        "location_id": loc.code, "times": ints(axis), "now_index": int(np.argmin(np.abs(axis - live.now_ts))), "series": series,
        "rain_strip": {"threshold_mm": RAIN_3H_MM, "times": ints(bs), "rows": rows},
    }


def _official_series(conn, loc: Location, axis: np.ndarray) -> dict | None:
    if not loc.adm4:
        return None
    n = axis.size
    pos = {int(t): i for i, t in enumerate(axis)}
    cols = {k: [None] * n for k in ("t", "rh", "precip", "ws", "wd", "tcc", "rain")}
    issued = None
    with conn.cursor() as cur:
        cur.execute(
            "SELECT DISTINCT ON (v.valid_at) v.valid_at, v.t, v.rh, v.precip, v.ws, v.wd, v.tcc, v.rain, r.issued_at FROM forecast_values v "
            "JOIN sources s ON s.id = v.source_id JOIN locations l ON l.id = v.location_id LEFT JOIN forecast_runs r ON r.id = v.run_id "
            "WHERE s.code = 'bmkg' AND l.code = %s AND v.valid_at >= %s AND v.valid_at <= %s ORDER BY v.valid_at, v.lead_bucket",
            (loc.code, datetime.fromtimestamp(int(axis[0]), UTC), datetime.fromtimestamp(int(axis[-1]), UTC)),
        )
        for valid_at, t, rh, precip, ws, wd, tcc, rain, run_issued in cur:
            i = pos.get(int(valid_at.timestamp()))
            if i is None:
                continue
            for key, value in (("t", t), ("rh", rh), ("precip", precip), ("ws", ws), ("wd", wd), ("tcc", tcc), ("rain", rain)):
                cols[key][i] = None if value is None else (int(value) if key == "rain" else round(float(value), 1))
            if run_issued and (issued is None or run_issued > issued):
                issued = run_issued
    if all(v is None for v in cols["t"]) and all(v is None for v in cols["rain"]):
        return None
    return {"issued_at": int(issued.timestamp()) if issued else None, **cols}


def scores_data(loc: Location, settings: Settings, verif: dict[int, Verif] | None, basis: str, labels: dict[str, str], roles: dict[str, str]) -> dict:
    if not verif or not verif[1].grid.days:
        return {"location_id": loc.code, "station": loc.station, "basis": "none", "window_days": blending.WINDOW_DAYS,
                "window_from": None, "window_to": None, "rain_base_rate": None, "buckets": [],
                "notes": ["Belum ada observasi untuk memverifikasi titik ini."]}
    v1 = verif[1]
    days = v1.grid.days[v1.window]
    buckets = []
    for bucket, (lead, label) in LEADS.items():
        v = verif[bucket]
        w_t = dict(zip(v.params.models, v.params.w_t))
        w_r = dict(zip([*v.params.models, "bmkg"], v.params.w_rd))
        rows = []
        for code, row in v.rows.items():
            wt, wr = w_t.get(code), w_r.get(code)
            rows.append({
                "id": code, "label": labels.get(code, code), "role": roles.get(code, "model"),
                "in_blend": bool((wt or 0) > 0 or (wr or 0) > 0), **row,
                "weight_t": val(wt, 3) if wt is not None else None, "weight_rain": val(wr, 3) if wr is not None else None,
            })
        rows.sort(key=lambda r: (r["t_mae"] is None, r["t_mae"] if r["t_mae"] is not None else 0, r["rain_brier_daily"] or 0))
        n_days = int((np.isfinite(v.truth.To[v.window]).any(axis=1) | np.isfinite(v.truth.Od[v.window])).sum())
        buckets.append({"lead": lead, "label": label, "n_days": n_days, "rows": rows})
    notes = [
        "Skor blend dihitung walk-forward: parameter untuk tiap hari hanya disetel dari hari-hari sebelumnya.",
        "Lead d0 memakai run terakhir sebelum kejadian (lead beberapa jam), jadi skornya wajar lebih baik daripada d1 dan d2.",
        "Brier model tunggal dihitung dari prakiraan ya/tidak; Brier blend dari peluang.",
    ]
    if basis == "borrowed":
        notes.insert(0, f"Titik ini tidak punya stasiun observasi. Skor di bawah milik {settings.location(loc.weights_from).name}.")
    elif loc.station:
        s = settings.station(loc.station)
        dist = distance_km(loc.lat, loc.lon, s.lat, s.lon)
        if dist >= 3:
            notes.insert(0, f"Diverifikasi terhadap {s.name}, ±{dist:.0f} km dari titik ini.")
    if "bmkg" not in v1.rows:
        notes.append("BMKG belum punya skor: prakiraannya tidak punya arsip, jadi baru dinilai setelah run-nya terkumpul.")
    return {
        "location_id": loc.code, "station": loc.station, "basis": basis, "window_days": blending.WINDOW_DAYS,
        "window_from": days[0].isoformat(), "window_to": days[-1].isoformat(), "rain_base_rate": val(bm.base_rate(v1.truth.Od[v1.window])),
        "buckets": buckets, "notes": notes,
    }


def history_data(loc: Location, verif: dict[int, Verif] | None) -> dict:
    note = "Hindcast walk-forward dengan prakiraan ±1 hari sebelumnya: bobot untuk hari D hanya memakai data sebelum D."
    empty = {"location_id": loc.code, "lead": "d1", "note": note,
             "totals": {"n_days": 0, "t_mae_blend": None, "t_mae_best_single": None, "best_single_id": None, "brier_blend": None,
                        "brier_climatology": None, "brier_best_single": None, "csi_blend": None, "csi_best_single": None},
             "days": [], "hourly": {"times": [], "t_obs": [], "t_blend": []}, "confidence_check": []}
    if not verif or not loc.station:
        return {**empty, "note": "Titik ini tidak punya observasi, jadi riwayat akurasinya belum bisa dihitung."}
    v = verif[1]
    idx = np.flatnonzero(v.hind.trained)
    if not idx.size:
        return empty
    sl = slice(max(int(idx[0]), len(v.grid.days) - HISTORY_DAYS), len(v.grid.days))
    rows = blending.score_rows(v.grid, v.truth, v.hind, sl)
    models = v.grid.models
    cand = [(rows[m]["t_mae"], m) for m in models if rows[m]["t_mae"] is not None]
    best_t = min(cand)[1] if cand else None
    cand_b = [(rows[m]["rain_brier_daily"], m) for m in models if rows[m]["rain_brier_daily"] is not None]
    cand_c = [(rows[m]["rain_csi_daily"], m) for m in models if rows[m]["rain_csi_daily"] is not None]
    To, Od = v.truth.To[sl], v.truth.Od[sl]
    blend_t, pd, confd = v.hind.blend.t[sl], v.hind.blend.pd[sl], v.hind.blend.confd[sl]
    mae_blend = _nanmean(np.abs(blend_t - To), axis=1)
    mae_best = _nanmean(np.abs(v.grid.T[models.index(best_t), sl] - To), axis=1) if best_t else np.full(len(To), np.nan)
    days = []
    for i, day in enumerate(v.grid.days[sl]):
        ok = np.isfinite(To[i])
        obs, p = Od[i], pd[i]
        outcome = None
        if np.isfinite(obs) and np.isfinite(p):
            outcome = {(True, True): "hit", (False, True): "miss", (True, False): "false_alarm", (False, False): "correct_negative"}[(p >= 0.5, obs >= 0.5)]
        days.append({
            "date": day.isoformat(), "t_obs_min": val(To[i][ok].min(), 1) if ok.sum() >= 12 else None,
            "t_obs_max": val(To[i][ok].max(), 1) if ok.sum() >= 12 else None, "t_blend_mae": val(mae_blend[i]),
            "t_best_single_mae": val(mae_best[i]), "rain_obs": int(obs) if np.isfinite(obs) else None, "rain_prob": val(p),
            "outcome": outcome, "confidence_label": confidence_label(confd[i]),
        })
    last = slice(max(sl.start, len(v.grid.days) - 7), len(v.grid.days))
    check = []
    for label in ("tinggi", "sedang", "rendah"):
        hit = [d["outcome"] in ("hit", "correct_negative") for d in days if d["confidence_label"] == label and d["outcome"]]
        check.append({"label": label, "n_days": len(hit), "accuracy": val(sum(hit) / len(hit)) if hit else None})
    return {
        "location_id": loc.code, "lead": "d1", "note": note,
        "totals": {
            "n_days": len(days), "t_mae_blend": rows["blend"]["t_mae"], "t_mae_best_single": rows[best_t]["t_mae"] if best_t else None,
            "best_single_id": best_t, "brier_blend": rows["blend"]["rain_brier_daily"], "brier_climatology": rows["climatology"]["rain_brier_daily"],
            "brier_best_single": min(cand_b)[0] if cand_b else None, "csi_blend": rows["blend"]["rain_csi_daily"],
            "csi_best_single": max(cand_c)[0] if cand_c else None,
        },
        "days": days,
        "hourly": {"times": ints(v.grid.times[last].ravel()), "t_obs": lst(v.truth.To[last]), "t_blend": lst(v.hind.blend.t[last])},
        "confidence_check": check,
    }


def skill_summary(verif: dict[int, Verif] | None) -> dict:
    """Ringkasan skor blend untuk warna titik di peta (ambang masih heuristik)."""
    if not verif or "blend" not in verif[1].rows:
        return {"t_mae": None, "rain_bss": None, "label": None}
    blend, clim = verif[1].rows["blend"], verif[1].rows["climatology"]
    t_mae, bs, ref = blend["t_mae"], blend["rain_brier_daily"], clim["rain_brier_daily"]
    bss = None if bs is None or not ref else round(1 - bs / ref, 2)
    # Label memakai skor mutlak: skill terhadap klimatologi tidak stabil bila hujan terjadi hampir tiap hari.
    if t_mae is None or bs is None:
        label = None
    elif t_mae <= 1.0 and bs <= 0.15:
        label = "baik"
    elif t_mae > 1.5 or bs > 0.25:
        label = "lemah"
    else:
        label = "sedang"
    return {"t_mae": t_mae, "rain_bss": bss, "label": label}


def map_point(loc: Location, live: Live, skill: dict, sel: slice) -> dict:
    b = live.blend
    return {
        "location_id": loc.code, "name": loc.name, "lat": loc.lat, "lon": loc.lon, "verified": loc.station is not None,
        "skill": skill if loc.station else {"t_mae": None, "rain_bss": None, "label": None},
        "rain_prob": lst(np.repeat(b.p3, 3, axis=1).ravel()[sel], 2), "precip": lst(b.precip.ravel()[sel], 2), "t": lst(b.t.ravel()[sel]),
        "ws": lst(live.extra["ws"].ravel()[sel]), "wd": lst(live.extra["wd"].ravel()[sel], 0), "confidence": lst(b.conf.ravel()[sel], 2),
    }


def ai_context_data(loc: Location, forecast: dict, scores: dict, health: dict) -> dict:
    chips = [{"label": "Lokasi", "value": loc.name}]
    s = forecast["summary"]
    if s["confidence_label"]:
        a, z = datetime.fromtimestamp(s["period_from"], WIB), datetime.fromtimestamp(s["period_to"], WIB)
        chips.append({"label": "Periode", "value": f"{a:%d/%m %H.%M}–{z:%d/%m %H.%M} WIB"})
    chips.append({"label": "Kesimpulan", "value": s["text"]})
    for day in forecast["daily"][:3]:
        if day["rain_prob"] is not None:
            temp = "" if day["t_min"] is None else f", {day['t_min']:.0f}–{day['t_max']:.0f} °C"
            chips.append({"label": f"Prakiraan {day['date']}", "value": f"hujan {day['rain_prob']:.0%}{temp}, keyakinan {day['confidence_label']}"})
    w = forecast["weights"]
    if w["rain"]:
        top = sorted(w["rain"].items(), key=lambda kv: -kv[1])
        chips.append({"label": "Bobot hujan", "value": ", ".join(f"{k} {v:.0%}" for k, v in top)})
        chips.append({"label": "Dasar bobot", "value": {"verified": f"verifikasi {w['n_days']} hari", "borrowed": "dipinjam dari stasiun terdekat", "equal": "rata (belum diverifikasi)"}[w["basis"]]})
    if s["bmkg_text"]:
        chips.append({"label": "BMKG", "value": s["bmkg_text"].removeprefix("BMKG: ")})
    for bucket in scores["buckets"]:
        if bucket["lead"] != "d1":
            continue
        blend = next((r for r in bucket["rows"] if r["id"] == "blend"), None)
        if blend and blend["t_mae"] is not None:
            chips.append({"label": "Skor blend 30 hari", "value": f"MAE suhu {blend['t_mae']:.2f} °C, Brier hujan harian {blend['rain_brier_daily']}"})
    bad = [x["label"] for x in health["sources"] if x["state"] != "ok"]
    if bad:
        chips.append({"label": "Sumber bermasalah", "value": ", ".join(bad)})
    return {"configured": False, "chips": chips}


def save_insight(conn, lid: int, forecast: dict) -> None:
    s = forecast["summary"]
    if not s["confidence_label"]:
        return
    periode = datetime.fromtimestamp(s["period_to"] - 1, WIB).date().isoformat()
    metrik = json.dumps({"confidence": s["confidence"], "sources": s["sources"], "daily": forecast["daily"][:3]})
    with conn.cursor() as cur:
        cur.execute("SELECT id FROM insights WHERE location_id = %s AND periode = %s AND model_ai IS NULL", (lid, periode))
        row = cur.fetchone()
        if row:
            cur.execute("UPDATE insights SET ringkasan = %s, metrik_json = %s, created_at = now() WHERE id = %s", (s["text"], metrik, row[0]))
        else:
            cur.execute("INSERT INTO insights (location_id, periode, ringkasan, metrik_json) VALUES (%s, %s, %s, %s)", (lid, periode, s["text"], metrik))


def insights_data(conn, lid: int, code: str, limit: int = 50) -> dict:
    with conn.cursor() as cur:
        cur.execute("SELECT id, created_at, periode, ringkasan, model_ai FROM insights WHERE location_id = %s ORDER BY created_at DESC LIMIT %s", (lid, limit))
        return {"insights": [{"id": i, "location_id": code, "created_at": int(c.timestamp()), "period": p, "summary": r, "model_ai": m}
                             for i, c, p, r, m in cur.fetchall()]}


def alerts_data(conn, now: datetime) -> dict:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT cap_id, event, headline, description, severity, urgency, onset, expires, area, polygons, source_url FROM alerts "
            "WHERE expires IS NULL OR expires > %s ORDER BY onset DESC NULLS LAST LIMIT 50", (now,))
        out = []
        for cap_id, event, headline, desc, sev, urg, onset, expires, area, polygons, url in cur.fetchall():
            if desc and len(desc) > 600:
                desc = desc[:600].rsplit(" ", 1)[0] + " …"
            out.append({"id": cap_id, "event": event or "", "headline": headline or "", "description": desc, "severity": sev, "urgency": urg,
                        "onset": int(onset.timestamp()) if onset else None, "expires": int(expires.timestamp()) if expires else None,
                        "areas": [a.strip() for a in (area or "").split(";") if a.strip()][:40], "polygons": polygons or [], "source_url": url})
    return {"alerts": out}


# --------------------------------------------------------------------------- siklus

def build(conn: psycopg.Connection, settings: Settings, now: datetime | None = None) -> dict:
    """Hitung ulang semuanya dari data di DB dan terbitkan payload. Lokasi yang gagal tidak menghentikan yang lain."""
    now = now or datetime.now(UTC)
    ids = load_ids(conn)
    model_ids = {m.code: ids.source[m.code] for m in settings.models}
    bmkg_id = ids.source.get("bmkg")
    labels = {s.code: s.label for s in settings.sources}
    roles = {s.code: s.role for s in settings.sources}
    result: dict = {"payloads": 0, "errors": {}}

    verifs: dict[str, dict[int, Verif]] = {}
    for loc in settings.locations:
        if not loc.station:
            continue
        try:
            verifs[loc.code] = verify_location(conn, loc, ids.location[loc.code], model_ids, bmkg_id, now)
            save_verification(conn, ids, ids.location[loc.code], verifs[loc.code])
            conn.commit()
        except Exception as exc:
            conn.rollback()
            result["errors"][f"verifikasi:{loc.code}"] = f"{type(exc).__name__}: {exc}"
            log.exception("verifikasi %s gagal", loc.code)

    with conn.cursor() as cur:
        cur.execute("SELECT s.code, max(r.issued_at) FROM forecast_runs r JOIN sources s ON s.id = r.source_id GROUP BY 1")
        issued = dict(cur.fetchall())
        cur.execute("SELECT EXISTS (SELECT 1 FROM forecast_values WHERE valid_at > %s)", (now,))
        has_data = cur.fetchone()[0]
    health = build_health(conn, now, has_data)

    points, map_times, map_now = [], [], 0
    for loc in settings.locations:
        try:
            lid = ids.location[loc.code]
            donor = loc.code if loc.code in verifs else loc.weights_from if loc.weights_from in verifs else None
            verif = verifs.get(donor) if donor else None
            basis = "verified" if donor == loc.code else "borrowed" if donor else "none"
            if verif is None:
                p1 = p2 = blending.equal_params(list(model_ids))
            elif basis == "verified":
                p1, p2 = verif[1].params, verif[2].params
            else:
                p1, p2 = verif[1].params.borrowed(), verif[2].params.borrowed()
            live = live_blend(conn, lid, model_ids, bmkg_id, p1, p2, now)
            live.grid.issued = issued
            save_blend(conn, lid, live, now)

            forecast = forecast_data(loc, settings, live, now)
            scores = scores_data(loc, settings, verif, basis, labels, roles)
            save_insight(conn, lid, forecast)
            for kind, data in (
                ("forecast", forecast),
                ("compare", compare_data(conn, loc, settings, live, labels)),
                ("scores", scores),
                ("history", history_data(loc, verifs.get(loc.code))),
                ("insights", insights_data(conn, lid, loc.code)),
                ("ai_context", ai_context_data(loc, forecast, scores, health)),
            ):
                write_payload(conn, settings.data_dir, envelope(kind, loc.code, data, health, now))
                result["payloads"] += 1
            conn.commit()

            times = live.grid.times.ravel()
            idx = np.flatnonzero((times >= live.hour_ts) & (times <= live.hour_ts + HORIZON_H * 3600))
            sel = slice(int(idx[0]), int(idx[-1]) + 1)
            map_times = ints(times[sel])
            map_now = int(np.argmin(np.abs(times[sel] - live.now_ts)))
            points.append(map_point(loc, live, skill_summary(verifs.get(loc.code)), sel))
        except Exception as exc:
            conn.rollback()
            result["errors"][f"lokasi:{loc.code}"] = f"{type(exc).__name__}: {exc}"
            log.exception("payload %s gagal", loc.code)

    try:
        bbox = list(settings.bbox)
        global_payloads = [
            ("locations", {"default_location_id": settings.default_location, "bbox": bbox,
                           "coverage_radius_km": settings.coverage_radius_km,
                           "locations": [location_json(loc, settings) for loc in settings.locations]}),
            ("alerts", alerts_data(conn, now)),
        ]
        if points:
            global_payloads.append(("map", {"bbox": bbox, "times": map_times, "now_index": map_now, "points": points}))
        for kind, data in global_payloads:
            write_payload(conn, settings.data_dir, envelope(kind, "", data, health, now))
            result["payloads"] += 1
        conn.commit()
    except Exception as exc:
        conn.rollback()
        result["errors"]["global"] = f"{type(exc).__name__}: {exc}"
        log.exception("payload global gagal")
    result["health"] = health["state"]
    return result


def cycle(conn: psycopg.Connection, settings: Settings) -> dict:
    """Ambil data baru lalu bangun ulang payload. Kegagalan ingest tidak menghalangi build dari data yang ada."""
    from clout.ingest import run_ingest

    now = datetime.now(UTC)
    try:
        ingest = run_ingest(conn, settings, now)
    except Exception as exc:
        conn.rollback()
        log.exception("ingest gagal")
        ingest = {"error": f"{type(exc).__name__}: {exc}"}
    return {"at": now.isoformat(timespec="seconds"), "ingest": ingest, "build": build(conn, settings, datetime.now(UTC))}
