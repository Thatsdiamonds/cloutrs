"""Satu siklus: verifikasi → parameter blend → blend live → payload jadi untuk API."""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta

import numpy as np
import psycopg

from clout import analysis, blending, freshness, text
from clout import blendmath as bm
from clout.backtest import history_days
from clout.blending import Blend, DayOutlook, Params, confidence_label
from clout.config import RAIN_3H_MM, RAIN_DAILY_MM, WIB, Location, Settings
from clout.coverage import DERIVED, NONE, OBSERVED, Plan, Resolved, resolve_settings
from clout.dataset import Grid, Truth, block_sums, load_forecast, load_truth, local_days, min_hours, observed_rain
from clout.db import Ids, load_ids
from clout.publish import bits, build_health, envelope, ints, lst, val, write_payload
from clout.sources import bmkg_alerts

log = logging.getLogger("clout.pipeline")

LEADS = {0: ("d0", "Beberapa jam sebelumnya"), 1: ("d1", "Sehari sebelumnya"), 2: ("d2", "Dua hari sebelumnya")}
HORIZON_H = 72
PAST_DAYS = 2            # hari lampau yang ikut dimuat untuk grafik perbandingan
HISTORY_DAYS = 60
BLOCK_S = 3 * 3600
HEADLINE_TOMORROW_H = 20         # mulai jam ini kalimat utama membahas besok; sisa hari ini tetap ada di baris harian
OBSERVED_NOW_MAX_AGE_S = 3 * 3600   # laporan stasiun lebih lama dari ini tidak disebut "sekarang"

# Ambang label rekam jejak di peta. Heuristik: belum diuji apakah memisahkan lokasi yang baik dari yang lemah.
SKILL_T_MAE = (1.0, 1.5)            # °C: ≤ pertama = baik, > kedua = lemah
SKILL_RAIN_BRIER = (0.15, 0.25)     # Brier hujan harian


@dataclass
class Verif:
    grid: Grid
    truth: Truth
    hind: blending.Hindcast
    window: slice
    rows: dict[str, dict]
    params: Params


# --------------------------------------------------------------------------- verifikasi

def verify_location(conn, station: str, lid: int, model_ids: dict[str, int], bmkg_id: int | None, now: datetime) -> dict[int, Verif]:
    """Verifikasi prakiraan satu lokasi terhadap observasi stasiun `station`."""
    days = history_days(conn, lid, now)
    truth = load_truth(conn, station, days)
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
    start_block: int = 0             # blok 3 jam pertama hari ini yang belum berakhir
    rest: DayOutlook | None = None   # hari ini mulai `start_block`; None selama hari ini masih dihitung sehari penuh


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


def live_blend(conn, lid: int, model_ids: dict[str, int], bmkg_id: int | None, p1: Params, p2: Params, now: datetime,
               dropped: frozenset[str] = frozenset()) -> Live:
    today = now.astimezone(WIB).date()
    days = local_days(today - timedelta(days=PAST_DAYS), today + timedelta(days=3))
    return blend_live(load_forecast(conn, lid, model_ids, days, None, bmkg_id), p1, p2, int(now.timestamp()), dropped)


def _only_used(grid: Grid, dropped: frozenset[str]) -> Grid:
    """Salinan kisi tanpa nilai model yang dikeluarkan; kisi aslinya tetap dipakai untuk tampilan perbandingan."""
    out = np.array([code in dropped for code in grid.models], dtype=bool)
    if not out.any():
        return grid

    def blank(a: np.ndarray) -> np.ndarray:
        return np.where(out[:, None, None], np.nan, a)

    return replace(grid, T=blank(grid.T), P=blank(grid.P), X={k: blank(v) for k, v in grid.X.items()}, B=blank(grid.B))


def blend_live(shown: Grid, p1: Params, p2: Params, now_ts: int, dropped: frozenset[str] = frozenset()) -> Live:
    """Blend dari kisi yang sudah dimuat; hari ini ada di indeks PAST_DAYS. `dropped` = model yang terlalu lama."""
    grid = _only_used(shown, dropped)
    p1, p2 = freshness.without(p1, dropped), freshness.without(p2, dropped)
    use2_h = freshness.majority_beyond(grid.B, 2)
    blend = _select(use2_h, *(blending.apply(p, grid.T, grid.P, grid.cat3) for p in (p1, p2)))

    def outlook(d: int, start: int = 0) -> DayOutlook:
        # Dihitung dari peluang blok yang terpilih: bloknya bisa berasal dari dua set parameter pada hari yang sama.
        day, params = slice(d, d + 1), p2 if use2_h[d, 3 * start:].any() else p1
        return blending.day_outlook(params, grid.P[:, day], grid.cat3[day], blend.p3[day], start)

    for d in range(len(grid.days)):
        full = outlook(d)
        blend.pd[d], blend.confd[d] = full.p[0], full.conf[0]
    # Blok yang sedang berjalan ikut dihitung utuh, termasuk jamnya yang sudah lewat: hujan prakiraan dan kejadian yang
    # diverifikasi sama-sama hanya dikenal per blok.
    start = int((grid.block_starts[PAST_DAYS] + BLOCK_S <= now_ts).sum())
    ones = np.ones(len(grid.models))
    extra = {v: bm.wmean(grid.X[v], ones) for v in ("rh", "ws", "tcc")}
    extra["wd"] = bm.circular_mean_deg(grid.X["wd"])
    return Live(shown, blend, extra, p1, PAST_DAYS, now_ts, now_ts - now_ts % 3600, start, outlook(PAST_DAYS, start) if start else None)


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
        # Tabel ini menyimpan nilai SEHARI PENUH, juga untuk hari ini, supaya bisa dicocokkan dengan kejadian harian.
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
    if ok.sum() < (t_row.size + 1) // 2:        # minimal separuh jamnya
        return None, None
    return float(t_row[ok].min()), float(t_row[ok].max())


@dataclass
class DayView:
    """Angka satu hari seperti yang ditampilkan: sehari penuh, atau untuk hari ini hanya blok yang belum berakhir."""
    start: int                      # awal rentang (epoch detik)
    end: int
    p: float                        # NaN bila jam atau modelnya terlalu sedikit
    precip: float
    conf: float
    agree: float
    n_vote: int
    t: np.ndarray                   # suhu per jam di dalam rentang
    times: np.ndarray

    @property
    def partial(self) -> bool:
        return self.end - self.start < 86400


def day_view(live: Live, d: int) -> DayView:
    g, b = live.grid, live.blend
    rest = live.rest if d == live.today_index else None
    first, row = (live.start_block, rest) if rest else (0, DayOutlook(b.pd[d:], b.precipd[d:], b.agree_d[d:], b.n_vote_d[d:], b.confd[d:]))
    p, precip, conf, agree, n_vote = float(row.p[0]), float(row.precip[0]), float(row.conf[0]), float(row.agree[0]), int(row.n_vote[0])
    if n_vote < blending.MIN_DAY_MODELS:
        p = conf = precip = float("nan")
    day_start = int(g.block_starts[d, 0])
    return DayView(day_start + first * BLOCK_S, day_start + 86400, p, precip, conf, agree, n_vote,
                   b.t[d, 3 * first:], g.times[d, 3 * first:])


def short_name(loc: Location) -> str:
    return loc.name.split(",")[0].split(" (")[0]


def _model_count(k: int, n: int) -> str:
    """Fakta yang bisa dihitung pembaca: berapa model yang memprakirakan hujan harian."""
    threshold = f"(≥ {text.num(RAIN_DAILY_MM)} mm)"
    if k == 0:
        return f"Tidak satu pun dari {n} model memprakirakan hujan {threshold}."
    return f"{k} dari {n} model memprakirakan hujan {threshold}."


def _unverified_tail(plan: Plan, basis: str, n_models: int) -> str:
    """Kalimat penutup bila angka kesimpulan hanya rata-rata sederhana, bukan hasil verifikasi."""
    if basis != "equal":
        return ""
    reason = "Verifikasi tidak tersedia di lokasi ini" if plan.coverage == NONE else "Data verifikasi di lokasi ini belum cukup"
    return f" {reason}; angka di atas adalah rata-rata sederhana {n_models} model cuaca."


def _daily_text(v: DayView) -> str:
    """Frasa satu hari tanpa angka: persen dan suhu sudah ada di kolom payload yang sama."""
    if np.isfinite(v.p):
        phrase = text.rain_phrase(v.p, single_block=v.end - v.start <= BLOCK_S)
        return f"{'Sisa hari ini ' + phrase if v.partial else phrase.capitalize()}."
    ok = np.flatnonzero(np.isfinite(v.t))
    if ok.size and ok.size < min_hours(v.t.size):
        if ok[-1] < v.t.size - 1:
            return f"Peluang hujan belum tersedia: prakiraan untuk hari itu baru sampai pukul {text.clock(int(v.times[ok[-1]]))} WIB."
        return "Peluang hujan belum tersedia: prakiraan untuk sebagian jamnya tidak ada."
    if ok.size and v.n_vote < blending.MIN_DAY_MODELS:
        return f"Peluang hujan belum tersedia: kurang dari {blending.MIN_DAY_MODELS} model punya prakiraan yang lengkap."
    return "Peluang hujan belum tersedia."


# --------------------------------------------------------------------------- payload per lokasi

def station_json(plan: Plan) -> dict | None:
    if plan.nearest is None:
        return None
    return {"icao": plan.nearest.icao, "name": plan.nearest.name, "distance_km": round(plan.distance_km, 1)}


def location_json(loc: Location, plan: Plan) -> dict:
    station = None
    if plan.coverage == OBSERVED:
        s = plan.nearest
        station = {"icao": s.icao, "name": s.name, "lat": s.lat, "lon": s.lon, "distance_km": round(plan.distance_km, 1)}
    return {"id": loc.code, "name": loc.name, "region": loc.region, "lat": loc.lat, "lon": loc.lon, "adm4": loc.adm4,
            "station": station, "verified": plan.coverage == OBSERVED, "weights_from": plan.weights_from,
            "coverage": plan.coverage, "nearest_station": station_json(plan)}


def locations_data(settings: Settings, resolved: Resolved) -> dict:
    return {
        "default_location_id": settings.default_location, "bbox": list(settings.bbox),
        "coverage_radius_km": settings.coverage_radius_km,
        "observed_radius_km": settings.observed_radius_km, "derived_radius_km": settings.derived_radius_km,
        "stations": [{"icao": s.icao, "name": s.name, "lat": s.lat, "lon": s.lon} for s in resolved.stations],
        "locations": [location_json(loc, resolved.plans[loc.code]) for loc in settings.locations],
    }


def observed_now_data(obs: list[tuple], station: str | None, now_ts: int) -> dict | None:
    """Laporan stasiun terakhir yang masih cukup baru. `obs` = baris (ts, t, rain, rh, ws, wd) dari `_load_obs`."""
    recent = [row for row in obs if now_ts - OBSERVED_NOW_MAX_AGE_S <= row[0] <= now_ts and any(v is not None for v in row[1:])]
    if not station or not recent:
        return None
    ts, t, rain, rh, ws, wd = max(recent, key=lambda row: row[0])
    return {"at": int(ts), "station": station, "t": val(t, 1), "rh": val(rh, 0), "ws": val(ws, 1), "wd": val(wd, 0),
            "rain": None if rain is None else int(rain)}


def _weights(params: Params) -> dict:
    t = {code: round(float(w), 3) for code, w in zip(params.models, params.w_t) if w > 0}
    rain = {code: round(float(w), 3) for code, w in zip([*params.models, "bmkg"], params.w_rd) if w > 0}
    return {"basis": params.basis, "window_days": blending.WINDOW_DAYS, "n_days": params.n_days, "t": t, "rain": rain}


def forecast_data(loc: Location, plan: Plan, live: Live, now: datetime, observed_now: dict | None = None) -> dict:
    g, b = live.grid, live.blend
    today = now.astimezone(WIB).date()
    rated = plan.coverage != NONE      # tanpa verifikasi, keyakinan tidak dinyatakan sama sekali
    times = g.times.ravel()
    end_ts = live.hour_ts + HORIZON_H * 3600
    t_flat = b.t.ravel()
    idx = np.flatnonzero((times >= live.hour_ts) & (times <= end_ts) & np.isfinite(t_flat))
    sel = slice(int(idx[0]), int(idx[-1]) + 1) if idx.size else slice(0, 0)
    hourly = {
        "times": ints(times[sel]), "t": lst(t_flat[sel]), "rh": lst(live.extra["rh"].ravel()[sel], 0),
        "precip": lst(b.precip.ravel()[sel], 2), "ws": lst(live.extra["ws"].ravel()[sel]), "wd": lst(live.extra["wd"].ravel()[sel], 0),
        "tcc": lst(live.extra["tcc"].ravel()[sel], 0), "rain_prob": lst(np.repeat(b.p3, 3, axis=1).ravel()[sel], 2),
        "confidence": _confidence(b.conf.ravel()[sel], rated), "t_spread": lst(b.t_spread.ravel()[sel], 2),
        "n_models": ints(b.n_models.ravel()[sel]),
    }

    starts = g.block_starts.ravel()
    p3, cat3 = b.p3.ravel(), g.cat3.ravel()
    wx3 = [w for row in g.wx3 for w in row]
    bidx = np.flatnonzero((starts + 10800 > live.now_ts) & (starts <= end_ts) & (np.isfinite(p3) | np.isfinite(cat3)))
    bsel = slice(int(bidx[0]), int(bidx[-1]) + 1) if bidx.size else slice(0, 0)
    blocks = {
        "times": ints(starts[bsel]), "rain_prob": lst(p3[bsel], 2), "precip": lst(b.precip3.ravel()[bsel], 2),
        "confidence": _confidence(b.conf3.ravel()[bsel], rated), "bmkg_rain": bits(cat3[bsel]), "bmkg_desc": wx3[bsel],
    }

    daily = []
    for d in range(live.today_index, len(g.days)):
        v = day_view(live, d)
        tmin, tmax = _day_range(v.t)
        if not np.isfinite(v.p) and tmin is None:
            continue
        confd = v.conf if rated else None
        daily.append({
            "date": g.days[d].isoformat(), "from": v.start, "to": v.end, "t_min": val(tmin, 1), "t_max": val(tmax, 1),
            "precip": val(v.precip, 1), "rain_prob": val(v.p), "confidence": val(confd),
            "confidence_label": confidence_label(confd), "text": _daily_text(v),
        })

    return {
        "location": location_json(loc, plan), "observed_now": observed_now, "summary": _summary(loc, plan, live, today),
        "hourly": hourly, "blocks_3h": blocks, "daily": daily, "weights": _weights(live.params),
    }


def _confidence(values: np.ndarray, rated: bool) -> list:
    return lst(values, 2) if rated else [None] * int(np.asarray(values).size)


def _summary(loc: Location, plan: Plan, live: Live, today: date) -> dict:
    g, b = live.grid, live.blend
    d = live.today_index
    v = day_view(live, d)
    missing = ""
    if datetime.fromtimestamp(live.now_ts, WIB).hour >= HEADLINE_TOMORROW_H:
        d += 1
    elif not np.isfinite(v.p):
        # Pindah ke besok tanpa menyebut sebabnya akan terbaca seolah-olah hari ini tidak ada yang perlu dikabarkan.
        missing = f"Peluang hujan untuk {'sisa ' if v.partial else ''}hari ini di {short_name(loc)} belum tersedia. "
        d += 1
    if d != live.today_index and d < len(g.days):
        v = day_view(live, d)
    sources = [c for c, w in zip([*live.params.models, "bmkg"], live.params.w_rd) if w > 0]
    if d >= len(g.days) or not np.isfinite(v.p):
        return {"text": "Data prakiraan belum cukup untuk menarik kesimpulan.", "confidence": None, "confidence_label": None,
                "confidence_status": blending.CONFIDENCE_STATUS, "period_from": live.now_ts, "period_to": live.now_ts, "sources": sources, "bmkg_text": None}
    basis = live.params.basis
    word = "Sisa hari ini" if v.partial else text.day_word(g.days[d], today)
    sentence = f"{missing}{word} di {short_name(loc)} {text.rain_phrase(v.p)} ({text.percent(v.p)})"
    starts = g.block_starts[d]
    open_blocks = np.flatnonzero((starts >= v.start) & np.isfinite(b.p3[d]))
    peak = None
    # Jamnya tidak disebut bila kalimatnya sendiri berkata kemungkinan besar tidak hujan. Itu bisa terjadi pada bobot rata,
    # karena ambang takaran per blok lebih rendah daripada ambang harian.
    if open_blocks.size and text.rain_phrase(v.p) != text.RAIN_PHRASES[-1][1]:
        j = int(open_blocks[np.argmax(b.p3[d][open_blocks])])
        if b.p3[d, j] >= 0.4:
            peak = j
            sentence += f", paling mungkin pukul {text.clock_range(int(starts[j]), int(starts[j]) + 10800)}"
    tmin, tmax = _day_range(v.t)
    if tmin is not None:
        sentence += f"; suhu {text.temp_range(tmin, tmax)}"
    sentence += "."
    # Kalimat hanya menyebut hitungan model. Label keyakinan dikirim terpisah karena berasal dari rumus lain
    # dan masih eksperimental; menyandingkannya di sini membuatnya terbaca sebagai fakta.
    n = v.n_vote
    if n:
        sentence += " " + _model_count(round(v.agree * n), n)
    sentence += _unverified_tail(plan, basis, n or len(sources))

    bmkg_text = None
    descs = [(int(starts[j]), g.wx3[d][j], g.cat3[d, j]) for j in range(8) if g.wx3[d][j] and starts[j] >= v.start]
    if descs:
        rainy = [x for x in descs if x[2] == 1]
        if peak is not None and g.wx3[d][peak]:
            bmkg_text = f"BMKG: {g.wx3[d][peak]} pukul {text.clock_range(int(starts[peak]), int(starts[peak]) + 10800)}"
        elif rainy:
            bmkg_text = f"BMKG: {rainy[0][1]} pukul {text.clock_range(rainy[0][0], rainy[0][0] + 10800)}"
        else:
            names = [x[1] for x in descs]
            bmkg_text = f"BMKG: {max(dict.fromkeys(names), key=names.count)}"      # seri: yang lebih dulu menurut waktu
    confd = v.conf if plan.coverage != NONE else None
    return {"text": sentence, "confidence": val(confd), "confidence_label": confidence_label(confd),
            "confidence_status": blending.CONFIDENCE_STATUS, "period_from": v.start,
            "period_to": v.end, "sources": sources, "bmkg_text": bmkg_text}


def _load_obs(conn, station: str | None, t0: int, t1: int) -> list[tuple]:
    if not station:
        return []
    with conn.cursor() as cur:
        cur.execute(
            "SELECT observed_at, t, rain, raw_wx, rh, ws, wd FROM observations WHERE station = %s AND observed_at >= %s AND observed_at <= %s ORDER BY observed_at",
            (station, datetime.fromtimestamp(t0, UTC), datetime.fromtimestamp(t1, UTC)),
        )
        return [(int(ts.timestamp()), t, observed_rain(stored, raw_wx), rh, ws, wd) for ts, t, stored, raw_wx, rh, ws, wd in cur.fetchall()]


def compare_data(conn, loc: Location, plan: Plan, live: Live, labels: dict[str, str]) -> dict:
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

    # BMKG: satu entri per blok 3 jam, entri yang sama dengan kategori dan deskripsi di blocks_3h
    bmkg = _official_series(g, axis) if loc.adm4 else None
    if bmkg is not None:
        series.append({"id": "bmkg", "label": labels["bmkg"], "role": "official", "in_blend": "bmkg" in _weights(live.params)["rain"], **bmkg})

    # Observasi hanya ditampilkan bila stasiunnya mewakili lokasi ini; bacaan stasiun jauh tidak dipinjam.
    observed = plan.coverage == OBSERVED
    obs = _load_obs(conn, plan.station if observed else None, int(axis[0]) - 3600, live.now_ts)
    obs_label = f"Stasiun {plan.nearest.short_name}" if observed else ""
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
        series.append({"id": "obs", "label": obs_label, "role": "observation", "issued_at": None, "in_blend": False,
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
        rows.append({"id": "obs", "label": obs_label, "role": "observation", "precip": [None] * nb, "rain": flags})

    return {
        "location_id": loc.code, "times": ints(axis), "now_index": int(np.argmin(np.abs(axis - live.now_ts))), "series": series,
        "rain_strip": {"threshold_mm": RAIN_3H_MM, "times": ints(bs), "rows": rows},
    }


def _official_series(g: Grid, axis: np.ndarray) -> dict | None:
    n = axis.size
    pos = {int(t): i for i, t in enumerate(axis)}
    cols: dict[str, list] = {k: [None] * n for k in ("t", "rh", "precip", "ws", "wd", "tcc", "rain")}
    issued = []
    for entry in g.official.values():
        i = pos.get(int(entry.valid_at.timestamp()))
        if i is None:
            continue
        cols["rain"][i] = entry.rain
        for key, value in entry.values.items():
            cols[key][i] = None if value is None else round(float(value), 1)
        issued.append(int(entry.issued_at.timestamp()))
    return {"issued_at": max(issued), **cols} if issued else None


def _station_phrase(plan: Plan) -> str:
    """'stasiun Juanda, Surabaya (WARR), 11 km dari lokasi ini'."""
    return f"stasiun {plan.nearest.name} ({plan.nearest.icao}), {text.km(plan.distance_km)} dari lokasi ini"


def _no_verification_note(loc: Location, plan: Plan, settings: Settings) -> str:
    name = short_name(loc)
    if plan.coverage == OBSERVED:
        return f"Belum ada data verifikasi untuk {name}."
    if plan.nearest is None:
        return f"Verifikasi tidak tersedia di {name}: tidak ada stasiun cuaca aktif untuk mencocokkan prakiraan."
    if plan.coverage == NONE:
        return (f"Verifikasi tidak tersedia di {name}: stasiun cuaca terdekat ({plan.nearest.name}) berjarak "
                f"{text.km(plan.distance_km)}, di luar batas {text.km(settings.derived_radius_km)}.")
    return f"Belum ada data verifikasi yang bisa dipinjam untuk {name}."


def scores_data(loc: Location, settings: Settings, plan: Plan, verif: dict[int, Verif] | None, basis: str,
                labels: dict[str, str], roles: dict[str, str], dropped: frozenset[str] = frozenset()) -> dict:
    """Skor tiap sumber. Bobotnya bobot yang sedang dipakai: model yang dikeluarkan karena terlalu lama berbobot 0."""
    station = plan.station if plan.coverage == OBSERVED else None
    if basis == "none" or not verif or not verif[1].grid.days:
        return {"location_id": loc.code, "station": station, "basis": "none", "window_days": blending.WINDOW_DAYS,
                "window_from": None, "window_to": None, "rain_base_rate": None, "buckets": [],
                "notes": [_no_verification_note(loc, plan, settings)]}
    v1 = verif[1]
    days = v1.grid.days[v1.window]
    buckets = []
    for bucket, (lead, label) in LEADS.items():
        v = verif[bucket]
        params = freshness.without(v.params, dropped)
        w_t = dict(zip(params.models, params.w_t))
        w_r = dict(zip([*params.models, "bmkg"], params.w_rd))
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
    blend = labels.get("blend", "Gabungan Clout")
    notes = [
        f"Skor {blend} dihitung tanpa mengintip: pengaturan untuk tiap hari hanya memakai hari-hari sebelumnya.",
        (f"Tab “{LEADS[0][1]}” menilai prakiraan yang dibuat paling dekat dengan kejadian, jadi wajar skornya lebih baik "
         "daripada dua tab lainnya."),
        (f"Brier model tunggal dihitung dari tebakan hujan/tidak, Brier {blend} dari peluang; "
         f"perbandingan ini menguntungkan {blend}."),
    ]
    name = short_name(loc)
    if basis == "borrowed" and plan.station is None:
        donor = settings.location(plan.donor)
        notes.insert(0, (f"Di {name} tidak ada stasiun cuaca untuk mencocokkan prakiraan. Skor di bawah milik {donor.name}, "
                         f"yang stasiunnya berjarak {text.km(plan.distance_km)} dari {name}; ketepatan di {name} sendiri "
                         "belum pernah diukur."))
    elif basis == "borrowed":
        notes.insert(0, (f"Skor di bawah mencocokkan prakiraan {name} dengan {_station_phrase(plan)}. Stasiun sejauh itu "
                         f"tidak mewakili {name}, jadi ketepatan di {name} sendiri belum pernah diukur."))
    elif plan.distance_km is not None and plan.distance_km >= 3:
        notes.insert(0, f"Dicocokkan dengan {_station_phrase(plan)}.")
    if "bmkg" not in v1.rows:
        notes.append("BMKG belum punya skor: arsip prakiraannya baru mulai dikumpulkan.")
    return {
        "location_id": loc.code, "station": station, "basis": basis, "window_days": blending.WINDOW_DAYS,
        "window_from": days[0].isoformat(), "window_to": days[-1].isoformat(), "rain_base_rate": val(bm.base_rate(v1.truth.Od[v1.window])),
        "buckets": buckets, "notes": notes,
    }


def _no_history_note(loc: Location, plan: Plan, settings: Settings) -> str:
    name = short_name(loc)
    if plan.coverage == DERIVED and plan.weights_from:
        donor = short_name(settings.location(plan.weights_from))
        return f"{name} tidak punya stasiun pembanding, jadi tidak ada riwayat ketepatan. Prakiraannya diturunkan dari {donor}."
    if plan.coverage == DERIVED:
        return (f"{name} tidak punya stasiun pembanding yang cukup dekat, jadi tidak ada riwayat ketepatan. "
                f"Prakiraannya diturunkan dari stasiun {plan.nearest.name}.")
    if plan.coverage == NONE:
        return f"{name} tidak punya stasiun pembanding, jadi tidak ada riwayat ketepatan. Verifikasi tidak tersedia di lokasi ini."
    return f"Riwayat ketepatan {name} belum bisa dihitung: data verifikasinya belum ada."


def history_data(loc: Location, settings: Settings, plan: Plan, verif: dict[int, Verif] | None) -> dict:
    note = ("Prakiraan yang dinilai dibuat sehari sebelumnya. Pengaturan untuk tiap hari hanya memakai hari-hari sebelumnya, "
            "jadi hasil ini tidak mengintip kejadian yang dinilai.")
    empty = {"location_id": loc.code, "lead": "d1", "note": note,
             "totals": {"n_days": 0, "t_mae_blend": None, "t_mae_best_single": None, "best_single_id": None, "brier_blend": None,
                        "brier_climatology": None, "brier_best_single": None, "csi_blend": None, "csi_best_single": None},
             "days": [], "hourly": {"times": [], "t_obs": [], "t_blend": []}, "confidence_check": []}
    if not verif or plan.coverage != OBSERVED:
        return {**empty, "note": _no_history_note(loc, plan, settings)}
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
    mae_blend = bm.nanmean(np.abs(blend_t - To), axis=1)
    mae_best = bm.nanmean(np.abs(v.grid.T[models.index(best_t), sl] - To), axis=1) if best_t else np.full(len(To), np.nan)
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


NO_SKILL = {"t_mae": None, "rain_bss": None, "label": None, "by_var": {"t": None, "rain": None}}


def _grade(value: float | None, good: float, weak: float) -> str | None:
    if value is None:
        return None
    return "baik" if value <= good else "lemah" if value > weak else "sedang"


def skill_summary(verif: dict[int, Verif] | None, plan: Plan) -> dict:
    """Rekam jejak blend 30 hari untuk cincin titik di peta. Hanya untuk lokasi yang teramati stasiun."""
    if plan.coverage != OBSERVED or not verif or "blend" not in verif[1].rows:
        return {**NO_SKILL, "by_var": dict(NO_SKILL["by_var"])}
    blend, clim = verif[1].rows["blend"], verif[1].rows["climatology"]
    t_mae, bs, ref = blend["t_mae"], blend["rain_brier_daily"], clim["rain_brier_daily"]
    bss = None if bs is None or not ref else round(1 - bs / ref, 2)
    # Label gabungan lama memakai skor mutlak saja dan dipertahankan untuk klien lama.
    if t_mae is None or bs is None:
        label = None
    elif t_mae <= SKILL_T_MAE[0] and bs <= SKILL_RAIN_BRIER[0]:
        label = "baik"
    elif t_mae > SKILL_T_MAE[1] or bs > SKILL_RAIN_BRIER[1]:
        label = "lemah"
    else:
        label = "sedang"
    # Hujan: skor mutlak bisa tampak bagus hanya karena hujan turun hampir tiap hari. Bila blend tidak mengalahkan
    # klimatologi (rain_bss ≤ 0, atau klimatologi sudah sempurna sehingga rain_bss tak terdefinisi), labelnya 'setara'.
    if bs is None or ref is None:
        rain = None
    elif bss is None or bss <= 0:
        rain = "setara"
    else:
        rain = _grade(bs, *SKILL_RAIN_BRIER)
    return {"t_mae": t_mae, "rain_bss": bss, "label": label, "by_var": {"t": _grade(t_mae, *SKILL_T_MAE), "rain": rain}}


def map_point(loc: Location, plan: Plan, live: Live, skill: dict, sel: slice) -> dict:
    b = live.blend
    return {
        "location_id": loc.code, "name": loc.name, "lat": loc.lat, "lon": loc.lon, "verified": plan.coverage == OBSERVED,
        "coverage": plan.coverage, "skill": skill,
        "rain_prob": lst(np.repeat(b.p3, 3, axis=1).ravel()[sel], 2), "precip": lst(b.precip.ravel()[sel], 2), "t": lst(b.t.ravel()[sel]),
        "ws": lst(live.extra["ws"].ravel()[sel]), "wd": lst(live.extra["wd"].ravel()[sel], 0),
        "confidence": _confidence(b.conf.ravel()[sel], plan.coverage != NONE),
    }


COVERAGE_LABEL = {OBSERVED: "Teramati stasiun", DERIVED: "Diturunkan dari stasiun terdekat", NONE: "Verifikasi tidak tersedia"}


def _coverage_chip(plan: Plan) -> str:
    if plan.nearest is None:
        return COVERAGE_LABEL[plan.coverage]
    where = f"{plan.nearest.name}, {text.km(plan.distance_km)}"
    return f"{COVERAGE_LABEL[plan.coverage]} ({'stasiun terdekat ' if plan.coverage == NONE else ''}{where})"


def _observed_chip(o: dict) -> str:
    parts = []
    if o["t"] is not None:
        parts.append(f"{text.num(o['t'], 1)} °C")
    if o["rain"] is not None:
        parts.append("hujan" if o["rain"] else "tidak hujan")
    if o["ws"] is not None:
        wind = f"angin {text.num(o['ws'])} km/jam"
        parts.append(wind if o["wd"] is None else f"{wind} dari {text.compass(o['wd'])} ({text.num(o['wd'])}°)")
    if o["rh"] is not None:
        parts.append(f"kelembapan {text.num(o['rh'])}%")
    return f"pukul {text.clock(o['at'])} WIB: " + ", ".join(parts)


def ai_context_data(loc: Location, settings: Settings, plan: Plan, forecast: dict, scores: dict, health: dict,
                    labels: dict[str, str]) -> dict:
    blend = labels.get("blend", "Gabungan Clout")
    chips = [{"label": "Lokasi", "value": loc.name}, {"label": "Jangkauan observasi", "value": _coverage_chip(plan)}]
    s = forecast["summary"]
    if s["period_to"] > s["period_from"]:
        chips.append({"label": "Periode", "value": text.period(s["period_from"], s["period_to"])})
    chips.append({"label": "Kesimpulan", "value": s["text"]})
    if forecast["observed_now"]:
        chips.append({"label": f"Sekarang di stasiun {plan.nearest.short_name}", "value": _observed_chip(forecast["observed_now"])})
    experimental = " (eksperimental)" if s["confidence_status"] != "validated" else ""
    for day in forecast["daily"][:3]:
        if day["rain_prob"] is not None:
            temp = "" if day["t_min"] is None else f", {text.temp_range(day['t_min'], day['t_max'])}"
            conf = f", keyakinan {day['confidence_label']}{experimental}" if day["confidence_label"] else ""
            since = f" mulai pukul {text.clock(day['from'])} WIB" if day["to"] - day["from"] < 86400 else ""
            chips.append({"label": f"Prakiraan {text.short_date(date.fromisoformat(day['date']))}{since}",
                          "value": f"hujan {text.percent(day['rain_prob'])}{temp}{conf}"})
    w = forecast["weights"]
    if w["rain"]:
        top = sorted(w["rain"].items(), key=lambda kv: -kv[1])
        chips.append({"label": "Bobot model untuk hujan", "value": ", ".join(f"{labels.get(k, k)} {text.percent(v)}" for k, v in top)})
        if w["basis"] == "verified":
            basis = f"pencocokan {w['n_days']} hari terakhir dengan {_station_phrase(plan)}"
        elif w["basis"] == "borrowed" and plan.weights_from:
            basis = f"dipinjam dari {settings.location(plan.weights_from).name}; tanpa koreksi suhu setempat"
        elif w["basis"] == "borrowed":
            basis = f"dari pencocokan dengan {_station_phrase(plan)}; tanpa koreksi suhu setempat"
        else:
            basis = "rata untuk semua model (tanpa verifikasi)"
        chips.append({"label": "Dasar bobot", "value": basis})
    if s["bmkg_text"]:
        chips.append({"label": "BMKG", "value": s["bmkg_text"].removeprefix("BMKG: ")})
    for bucket in scores["buckets"]:
        if bucket["lead"] != "d1":
            continue
        row = next((r for r in bucket["rows"] if r["id"] == "blend"), None)
        if row and row["t_mae"] is not None:
            value = f"MAE suhu {text.num(row['t_mae'], 2)} °C"
            if row["rain_brier_daily"] is not None:
                value += f", Brier hujan harian {text.num(row['rain_brier_daily'], 3)}"
            if scores["basis"] == "borrowed":
                value += f" (diukur di {settings.location(plan.donor).name}, bukan di lokasi ini)"
            chips.append({"label": f"Skor {blend} {scores['window_days']} hari", "value": value})
    bad = [x["label"] for x in health["sources"] if x["state"] != "ok"]
    if bad:
        chips.append({"label": "Sumber data bermasalah", "value": ", ".join(bad)})
    return {"configured": False, "chips": chips}


def save_insight(conn, lid: int, forecast: dict) -> None:
    s = forecast["summary"]
    if s["period_to"] <= s["period_from"]:
        return                      # belum ada kesimpulan untuk dicatat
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
    """Peringatan yang masih aktif. Kapan umpannya terakhir terbaca lengkap ada di health.sources ('bmkg_alerts')."""
    with conn.cursor() as cur:
        # Cancel dan Update dibaca dari CAP mentah, jadi hasilnya sama walau pembatalan tersimpan lebih dulu.
        cur.execute("SELECT raw FROM alerts WHERE fetched_at > %s AND raw LIKE %s", (now - timedelta(days=7), "%references>%"))
        ended = bmkg_alerts.ended_references([bmkg_alerts.read_header(raw) for (raw,) in cur.fetchall()])
        cur.execute(
            "SELECT cap_id, event, headline, description, severity, urgency, onset, expires, area, polygons, source_url, raw, fetched_at "
            "FROM alerts WHERE (expires IS NULL AND fetched_at > %s) OR expires > %s ORDER BY onset DESC NULLS LAST LIMIT 50",
            (now - timedelta(days=7), now))
        out = []
        for cap_id, event, headline, desc, sev, urg, onset, expires, area, polygons, url, raw, fetched_at in cur.fetchall():
            if not bmkg_alerts.is_active(bmkg_alerts.read_header(raw), onset, expires, fetched_at, ended, now):
                continue
            if desc and len(desc) > 600:
                desc = desc[:600].rsplit(" ", 1)[0] + " …"
            out.append({"id": cap_id, "event": event or "", "headline": headline or "", "description": desc, "severity": sev, "urgency": urg,
                        "onset": int(onset.timestamp()) if onset else None, "expires": int(expires.timestamp()) if expires else None,
                        "areas": [a.strip() for a in (area or "").split(";") if a.strip()][:40], "polygons": polygons or [], "source_url": url})
    return {"alerts": out}


# --------------------------------------------------------------------------- siklus

def choose_params(plan: Plan, verif: dict[int, Verif] | None, models: list[str]) -> tuple[str, Params, Params]:
    """Dasar skor ('verified' | 'borrowed' | 'none') dan parameter lead ±1 dan ±2 hari untuk satu lokasi."""
    equal = blending.equal_params(models)
    if plan.coverage == NONE or verif is None:
        return "none", equal, equal
    p1, p2 = verif[1].params, verif[2].params
    if plan.coverage == OBSERVED:
        return "verified", p1, p2
    # Parameter yang belum tersetel (data latih kurang) tetap bobot rata; tidak ada yang bisa dipinjam darinya.
    return "borrowed", *(p.borrowed() if p.basis == "verified" else p for p in (p1, p2))


def _warn_config(settings: Settings, plans: dict[str, Plan]) -> None:
    for loc in settings.locations:
        plan = plans[loc.code]
        if loc.station and loc.station != plan.station:
            log.warning("%s: station=%s di konfigurasi tidak dipakai (jangkauan '%s', stasiun terdekat %s)",
                        loc.code, loc.station, plan.coverage, plan.nearest.icao if plan.nearest else "-")
        if loc.weights_from and plan.station is None and loc.weights_from != plan.donor:
            log.warning("%s: weights_from=%s di konfigurasi tidak dipakai (jangkauan '%s', sumber parameter %s)",
                        loc.code, loc.weights_from, plan.coverage, plan.donor or "-")


def _analysis_notes(loc: Location, settings: Settings, plan: Plan, scores: dict) -> dict:
    """Sebab bagian verifikasi atau stasiun kosong, atau bahwa skornya diukur di tempat lain."""
    return {"verification": None if scores["basis"] == "verified" else scores["notes"][0],
            "station": None if plan.coverage == OBSERVED else _no_history_note(loc, plan, settings)}


def _build_analysis(conn: psycopg.Connection, settings: Settings, ready: list[analysis.Ready], verifs: dict[str, dict[int, Verif]],
                    plans: dict[str, Plan], model_ids: dict[str, int], dropped: frozenset[str], health: dict, now: datetime,
                    result: dict) -> None:
    """Terbitkan rincian halaman Analisis. Dijalankan paling akhir: kegagalannya hanya dicatat, prakiraan sudah tersimpan."""
    try:
        shared = analysis.load_shared(conn, plans, verifs, dropped, now)
    except Exception as exc:
        conn.rollback()
        result["errors"]["analisis"] = f"{type(exc).__name__}: {exc}"
        log.exception("bahan analisis gagal dimuat")
        return
    for r in ready:
        try:
            data = analysis.analysis_data(conn, settings, r, shared, model_ids, now)
            write_payload(conn, settings.data_dir, envelope("analysis", r.loc.code, data, health, now))
            conn.commit()
            result["payloads"] += 1
        except Exception as exc:
            conn.rollback()
            result["errors"][f"analisis:{r.loc.code}"] = f"{type(exc).__name__}: {exc}"
            log.exception("analisis %s gagal", r.loc.code)


def build(conn: psycopg.Connection, settings: Settings, now: datetime | None = None) -> dict:
    """Hitung ulang semuanya dari data di DB dan terbitkan payload. Lokasi yang gagal tidak menghentikan yang lain."""
    now = now or datetime.now(UTC)
    ids = load_ids(conn)
    model_ids = {m.code: ids.source[m.code] for m in settings.models}
    bmkg_id = ids.source.get("bmkg")
    labels = {s.code: s.label for s in settings.sources}
    roles = {s.code: s.role for s in settings.sources}
    resolved = resolve_settings(settings)
    plans = resolved.plans
    _warn_config(settings, plans)
    result: dict = {"payloads": 0, "forecasts": 0, "errors": {}}      # forecasts = lokasi yang prakiraannya berisi dan tersimpan

    verifs: dict[str, dict[int, Verif]] = {}
    for loc in settings.locations:
        station = plans[loc.code].station
        if not station:
            continue
        try:
            verifs[loc.code] = verify_location(conn, station, ids.location[loc.code], model_ids, bmkg_id, now)
            save_verification(conn, ids, ids.location[loc.code], verifs[loc.code])
            conn.commit()
        except Exception as exc:
            conn.rollback()
            result["errors"][f"verifikasi:{loc.code}"] = f"{type(exc).__name__}: {exc}"
            log.exception("verifikasi %s gagal", loc.code)

    with conn.cursor() as cur:
        cur.execute("SELECT DISTINCT ON (s.code) s.code, r.issued_at, r.issued_est FROM forecast_runs r "
                    "JOIN sources s ON s.id = r.source_id ORDER BY s.code, r.issued_at DESC")
        runs = {code: freshness.Run(at, est) for code, at, est in cur.fetchall()}
        issued = {code: run.issued for code, run in runs.items()}
        cur.execute("SELECT EXISTS (SELECT 1 FROM forecast_values WHERE valid_at > %s)", (now,))
        has_data = cur.fetchone()[0]
    models = freshness.screen(settings.models, runs, now)
    health = build_health(conn, now, has_data, {**labels, **{f"metar:{s.icao}": s.status_label for s in settings.stations}}, models)

    points, map_times, map_now = [], [], 0
    ready: list[analysis.Ready] = []
    for loc in settings.locations:
        try:
            lid = ids.location[loc.code]
            plan = plans[loc.code]
            verif = verifs.get(plan.donor) if plan.donor else None
            basis, p1, p2 = choose_params(plan, verif, list(model_ids))
            live = live_blend(conn, lid, model_ids, bmkg_id, p1, p2, now, models.dropped)
            live.grid.issued = issued
            save_blend(conn, lid, live, now)

            observed = plan.station if plan.coverage == OBSERVED else None
            latest = observed_now_data(_load_obs(conn, observed, live.now_ts - OBSERVED_NOW_MAX_AGE_S, live.now_ts), observed, live.now_ts)
            forecast = forecast_data(loc, plan, live, now, latest)
            scores = scores_data(loc, settings, plan, verif, basis, labels, roles, models.dropped)
            save_insight(conn, lid, forecast)
            for kind, data in (
                ("forecast", forecast),
                ("compare", compare_data(conn, loc, plan, live, labels)),
                ("scores", scores),
                ("history", history_data(loc, settings, plan, verifs.get(loc.code))),
                ("insights", insights_data(conn, lid, loc.code)),
                ("ai_context", ai_context_data(loc, settings, plan, forecast, scores, health, labels)),
            ):
                write_payload(conn, settings.data_dir, envelope(kind, loc.code, data, health, now))
                result["payloads"] += 1
            conn.commit()
            result["forecasts"] += bool(forecast["hourly"]["times"])
            ready.append(analysis.Ready(loc, lid, plan, scores["basis"], verif, verifs.get(loc.code), live, _only_used(live.grid, models.dropped),
                                        p1, p2, _analysis_notes(loc, settings, plan, scores)))

            times = live.grid.times.ravel()
            idx = np.flatnonzero((times >= live.hour_ts) & (times <= live.hour_ts + HORIZON_H * 3600))
            sel = slice(int(idx[0]), int(idx[-1]) + 1)
            map_times = ints(times[sel])
            map_now = int(np.argmin(np.abs(times[sel] - live.now_ts)))
            points.append(map_point(loc, plan, live, skill_summary(verifs.get(loc.code), plan), sel))
        except Exception as exc:
            conn.rollback()
            result["errors"][f"lokasi:{loc.code}"] = f"{type(exc).__name__}: {exc}"
            log.exception("payload %s gagal", loc.code)

    try:
        bbox = list(settings.bbox)
        global_payloads = [
            ("locations", locations_data(settings, resolved)),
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
    _build_analysis(conn, settings, ready, verifs, plans, model_ids, models.dropped, health, now, result)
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
