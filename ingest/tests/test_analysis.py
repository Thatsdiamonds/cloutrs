"""Rincian halaman Analisis: tiap hitungan dicocokkan dengan angka yang dihitung tangan."""
import json
import math
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace

import numpy as np
import pytest
from clout import analysis, backtest, blending
from clout import blendmath as bm
from clout.config import WIB
from clout.dataset import Grid
from clout.derived import dew_point, heat_index, in_ring, is_thunder, mean_wind, sky_base_m, wind_rose
from clout.sources.bmkg_alerts import Header, read_certainty, read_header

NAN = float("nan")


def _f(celsius: float) -> float:
    return celsius * 1.8 + 32


def _c(fahrenheit: float) -> float:
    return (fahrenheit - 32) / 1.8


# --------------------------------------------------------------------------- besaran turunan

def test_dew_point():
    assert dew_point(np.array([30.0, 25.0]), np.array([70.0, 100.0])) == pytest.approx([23.93, 25.0], abs=0.01)
    assert np.isnan(dew_point(np.array([30.0, NAN, 30.0]), np.array([0.0, 70.0, NAN]))).all()


def test_heat_index_matches_the_nws_table():
    t, rh = np.array([_c(90), _c(100), _c(70), _c(82)]), np.array([70.0, 40.0, 50.0, 90.0])
    hi = _f(heat_index(t, rh))
    assert hi[:2] == pytest.approx([105.9, 109.3], abs=0.05)
    assert hi[2] == pytest.approx(69.525, abs=1e-6), "di bawah 80 °F: rata-rata rumus sederhana (69,05) dan suhu (70)"
    plain = (-42.379 + 2.04901523 * 82 + 10.14333127 * 90 - 0.22475541 * 82 * 90 - 6.83783e-3 * 82**2 - 5.481717e-2 * 90**2
             + 1.22874e-3 * 82**2 * 90 + 8.5282e-4 * 82 * 90**2 - 1.99e-6 * 82**2 * 90**2)
    assert hi[3] == pytest.approx(plain + 0.5, abs=1e-6), "koreksi lembap: (90 − 85)/10 × (87 − 82)/5 = 0,5"
    assert np.isnan(heat_index(np.array([30.0, NAN]), np.array([NAN, 70.0]))).all()


def test_mean_wind():
    ws = np.array([[10.0, 10.0, 10.0, NAN], [10.0, 20.0, 10.0, NAN]])
    wd = np.array([[90.0, 0.0, 0.0, NAN], [90.0, 0.0, 180.0, NAN]])      # searah timur, searah utara, berlawanan, kosong
    w = mean_wind(ws, wd)
    assert w["u"][:3] == pytest.approx([-10, 0, 0], abs=1e-9) and w["v"][:3] == pytest.approx([0, -15, 0], abs=1e-9)
    assert w["speed"][:3] == pytest.approx([10, 15, 0], abs=1e-9) and w["dir"][:2] == pytest.approx([90, 0], abs=1e-6)
    assert np.isnan(w["dir"][2]), "vektor nol tidak punya arah"
    assert w["agreement"][:3] == pytest.approx([1, 1, 0], abs=1e-9)
    assert all(np.isnan(w[k][3]) for k in w)


def test_wind_rose_counts_every_case_once():
    #               teduh  utara  utara  sektor 30  kelas 2  berubah  terkuat  kosong
    ws = np.array([0.0, 5.0, 5.0, 5.0, 7.4, 9.0, 60.0, NAN])
    wd = np.array([0.0, 345.0, 10.0, 15.0, 180.0, NAN, 350.0, 90.0])
    rose = wind_rose(ws, wd, 1, 2)
    assert rose["edges_kmh"] == [0.9, 6.5, 12.0, 19.4, 30.6, 39.8] and rose["sectors"][:3] == [0, 30, 60]
    assert rose["counts"][0][:2] == [2, 1] and rose["counts"][1][6] == 1 and rose["counts"][5][0] == 1
    assert (rose["calm"], rose["variable"], rose["n"], rose["from"], rose["to"]) == (1, 1, 7, 1, 2)
    assert sum(map(sum, rose["counts"])) + rose["calm"] + rose["variable"] == rose["n"]
    assert wind_rose(np.array([]), np.array([]), 1, 2)["n"] == 0


@pytest.mark.parametrize(("wx", "expected"), [("TSRA", 1), ("-TSRA BR", 1), ("TS", 1), ("VCTS", 0), ("RETS", 0), ("RA", 0), ("", 0), (None, 0)])
def test_thunder(wx, expected):
    assert is_thunder(wx) == expected


def test_point_in_ring():
    ring = [[110.0, -8.0], [112.0, -8.0], [112.0, -6.0], [110.0, -6.0], [110.0, -8.0]]
    assert in_ring(ring, -7.0, 111.0) and in_ring(ring[:-1], -7.0, 111.0), "cincin tertutup atau tidak, hasilnya sama"
    assert not in_ring(ring, -7.0, 113.0) and not in_ring(ring, -5.0, 111.0)


# --------------------------------------------------------------------------- prakiraan

def test_model_stats():
    x = np.array([[26.0, 26.0, NAN], [28.0, NAN, NAN], [33.0, NAN, NAN]])
    assert analysis.model_stats(x, 1) == {"n": [3, 1, 0], "min": [26.0, None, None], "max": [33.0, None, None], "median": [28.0, None, None],
                                          "mean": [29.0, 26.0, None], "sd": [round(math.sqrt(26 / 3), 2), None, None]}


def test_per_day_needs_enough_hours():
    a = np.full((1, 2, 24), 5.0)
    a[0, 0, 3], a[0, 1, :3] = 1.0, NAN
    assert analysis.per_day(a, np.nanmin)[0, 0] == 1.0 and np.isnan(analysis.per_day(a, np.nanmin)[0, 1]), "21 jam kurang dari 22"
    assert analysis.per_day(a, np.nanmin, 12)[0].tolist() == [1.0, 5.0]


def _grid(days: list[date], t: float, rain: list[float]) -> Grid:
    P = np.zeros((1, len(days), 24))
    P[0, :, 0] = rain
    return Grid(days, ["a"], np.full((1, len(days), 24), t), P)


def test_archive_change_uses_whole_past_days_only():
    today = date(2026, 12, 23)
    days = [today + timedelta(days=i) for i in range(-3, 3)]
    d0, d1, d2 = _grid(days, 27.0, [5, 0, 5, 9, 9, 9]), _grid(days, 28.5, [5, 5, 0, 0, 0, 0]), _grid(days, 28.0, [0, 5, 0, 0, 0, 0])
    d2.T[0, 0, :4] = NAN
    out = analysis.archive_data([d0, d1, d2], today)
    assert out["dates"][0] == "2026-12-20" and [x["lead"] for x in out["leads"]] == ["d0", "d1", "d2"]
    assert out["change"] == [
        {"from": "d2", "to": "d1", "t_abs": [0.5], "n_hours": [68], "rain_flips": [1], "n_days": [3]},
        {"from": "d1", "to": "d0", "t_abs": [1.5], "n_hours": [72], "rain_flips": [2], "n_days": [3]},
    ]
    assert out["leads"][2]["t_min"] == [[None, 28.0, 28.0, 28.0, 28.0, 28.0]], "20 jam tidak cukup untuk satu hari"


def test_published_probabilities_from_the_old_rain_definition_are_blank():
    new, old = analysis.RAIN_DEFINITION_SINCE, analysis.RAIN_DEFINITION_SINCE - timedelta(seconds=1)
    axis = [int(new.timestamp()) + k * 3600 for k in range(2)]
    hourly = [(new, 0, new, 28.04, 0.123, 0.456), (new, 1, old, 27.0, 0.0, 0.9), (new + timedelta(hours=5), 0, new, 1.0, 1.0, 1.0)]
    daily = [(date(2026, 12, 23), 0, 24.0, 32.0, 1.0, 0.7), (date(2026, 12, 23), 1, 24.0, 32.0, 1.0, 0.7), (date(2026, 12, 24), 1, None, None, None, 0.6)]
    out = analysis.published_data(hourly, daily, axis)
    assert out["hourly"]["t"] == [[28.0, None], [27.0, None], [None, None]]
    assert out["hourly"]["rain_prob"] == [[0.46, None], [None, None], [None, None]] and out["hourly"]["precip"][0] == [0.12, None]
    assert [(d["date"], d["lead"], d["rain_prob"]) for d in out["daily"]] == [
        ("2026-12-23", "d0", 0.7), ("2026-12-23", "d1", None), ("2026-12-24", "d1", 0.6)]


# --------------------------------------------------------------------------- verifikasi

def test_contingency_counts():
    prob = np.array([0.9, 0.5, 0.49, 0.8, 0.0, 0.1, 0.2, 0.3, NAN, 0.9])
    obs = np.array([1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, NAN])
    # kena acak = (2+1)(2+1)/8 = 1,125 → ETS = 0,875 / 2,875
    assert analysis.contingency_counts(prob, obs) == {"n": 8, "hits": 2, "misses": 1, "false_alarms": 1, "correct_negatives": 4,
                                                      "freq_bias": 1.0, "ets": 0.3}
    assert analysis.contingency_counts(np.array([NAN]), np.array([1.0])) == {
        "n": 0, "hits": 0, "misses": 0, "false_alarms": 0, "correct_negatives": 0, "freq_bias": None, "ets": None}
    always = analysis.contingency_counts(np.ones(3), np.ones(3))
    assert always["freq_bias"] == 1.0 and always["ets"] is None, "selalu hujan dan selalu ditebak: ETS tak terdefinisi"


def test_calibration_bins_are_the_ones_the_fit_used():
    raw, obs = np.array([0.0, 0.1, 0.2, 0.8, 1.0, 1.0, NAN]), np.array([0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0])
    cal = bm.fit_calibration(raw, obs)
    bins = analysis.calibration_bins(raw, obs, cal)
    assert [(b["lo"], b["hi"], b["n"], b["observed"]) for b in bins] == [
        (0.0, 0.2, 2, 0.5), (0.2, 0.4, 1, 0.0), (0.4, 0.6, 0, None), (0.6, 0.8, 0, None), (0.8, 1.0, 3, 0.667)]
    assert sum(b["n"] for b in bins) == cal["n"] and [b["y"] for b in bins] == [round(y, 3) for y in cal["y"]]


def test_rolling_mean_weighs_cases_not_days():
    per_hour = np.array([[[1.0, 3.0], [5.0, NAN], [NAN, NAN], [NAN, NAN]]])
    assert analysis.rolling_mean(per_hour, 2)[0, :2] == pytest.approx([3.0, 5.0]) and np.isnan(analysis.rolling_mean(per_hour, 2)[0, 2])
    assert analysis.rolling_mean(np.array([[0.0, 1.0, 0.5]]), 3).tolist() == [[0.5]]
    assert analysis.rolling_mean(np.zeros((2, 4)), 5).shape == (2, 0)


def test_error_correlation_ignores_hourly_bias_and_sparse_models():
    rng = np.random.default_rng(3)
    To, noise = rng.normal(28, 1, (20, 24)), rng.normal(0, 1, (20, 24))
    T = np.stack([To + noise, To + 2 * noise + np.arange(24), To - noise, np.full((20, 24), NAN)])
    T[3, :2] = To[:2]
    out = analysis.error_correlation(T, To)
    assert out["n_hours"] == 480 and out["r"][0][:3] == [1.0, 1.0, -1.0] and out["r"][3] == [None] * 4 and out["r"][0][3] is None
    assert analysis.error_correlation(T, np.full((20, 24), NAN)) is None and analysis.error_correlation(T[:1], To) is None


def _call(prob: list[float], obs: list[float]) -> backtest.DailyCall:
    days = [date(2026, 11, 1) + timedelta(days=i) for i in range(len(prob))]
    return backtest.DailyCall(days, np.array(prob), np.array(obs), [None] * len(prob))


def test_reliability_hides_intervals_that_mean_nothing():
    dry, mixed = _call([0.1] * 20, [0.0] * 20), _call([0.7] * 20, [1.0, 0.0] * 10)
    ev = {1: backtest.Evaluation(20, daily=dry, blocks=[dry]), 2: backtest.Evaluation(20, daily=mixed, blocks=[mixed])}
    daily, block = analysis.reliability_data("here", [ev, {1: backtest.Evaluation(0), 2: backtest.Evaluation(0)}])
    assert (daily["scope"], daily["kind"], block["kind"], daily["n_stations"], daily["from"], daily["to"]) == (
        "here", "daily", "block", 1, "2026-11-01", "2026-11-20")
    bins = {b["lo"]: b for b in daily["bins"]}
    assert (bins[5]["n"], bins[5]["observed"], bins[5]["ci_lo"], bins[5]["ci_hi"]) == (20, 0.0, None, None), "0% tidak punya selang"
    assert (bins[60]["n"], bins[60]["mean_prob"], bins[60]["observed"]) == (20, 0.7, 0.5) and bins[60]["ci_lo"] < 0.5 < bins[60]["ci_hi"]
    assert (bins[95]["hi"], bins[95]["n"], bins[95]["mean_prob"], bins[95]["observed"]) == (100, 0, None, None)
    assert analysis.reliability_data("all", []) == []


# --------------------------------------------------------------------------- stasiun

def _report(day: int, hour: int, minute: int = 0, t=28.0, rh=80.0, ws=9.0, wd=90.0, rain: int | None = 0, wx: str | None = None) -> tuple:
    return (datetime(2026, 12, day, hour, minute, tzinfo=WIB).astimezone(UTC), t, rh, ws, wd, rain, wx)


def test_station_patterns_follow_local_midnight():
    rows = [_report(20, h, t=20.0 + h) for h in range(24)]
    rows.append(_report(20, 23, 30, t=43.0, rain=1, wx="TSRA"))          # masih hari dan jam ke-23 tanggal 20
    rows += [_report(22, h, 30 if h else 0, t=30.0) for h in range(20)]    # tanggal 21 tanpa laporan
    rows += [_report(23, 0, 0, t=25.0, wd=None, rain=1, wx="VCTS"), _report(23, 0, 10, t=NAN, rh=None, rain=None)]
    now = datetime(2026, 12, 23, 0, 20, tzinfo=WIB)
    out = analysis.station_data(rows, "WAHS", "Ahmad Yani", now)
    assert (out["n_reports"], out["n_days"], out["icao"]) == (47, 3, "WAHS")
    hour = out["by_hour"]
    assert hour["n_reports"][0] == 4 and hour["n_days"][0] == 3 and hour["n_reports"][23] == 2 and hour["n_days"][23] == 1
    assert hour["t_mean"][0] == 25.0 and (hour["t_min"][23], hour["t_max"][23]) == (43.0, 43.0)
    assert hour["rain_days"] == [0] * 23 + [1] == hour["thunder_days"], "VCTS bukan hujan dan bukan guntur di tempat"
    assert out["by_month"] == [{"month": "2026-12", "n_days": 2, "rain_days": 1, "thunder_days": 1,
                                "t_mean": round((sum(range(20, 44)) + 43 + 20 * 30) / 45, 1), "t_min": 20.0, "t_max": 43.0}]
    days = out["days"]
    assert days["dates"] == ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"] and days["n_reports"] == [25, 0, 20, 2]
    assert days["t_min"] == [20.0, None, 30.0, None] and days["rain_reports"] == [1, None, 0, None] == days["thunder_reports"]
    assert out["codes"] == [{"code": "TSRA", "n": 1, "rain": 1}, {"code": "VCTS", "n": 1, "rain": 0}]
    assert (out["rose"]["n"], out["rose"]["variable"], out["rose"]["counts"][1][3]) == (46, 1, 45), "laporan menit ke-10 tidak ikut"
    recent = out["recent"]
    assert len(recent["times"]) == 22 and recent["times"][0] == int(rows[25][0].timestamp())
    assert recent["rain"][-2:] == [0, None] and recent["t"][-1] is None and recent["wd"][-2] is None and recent["wx"][-2] == "VCTS"
    json.dumps(out, allow_nan=False)
    assert analysis.station_data([], "WAHS", "Ahmad Yani", now) is None


# --------------------------------------------------------------------------- variabel tambahan

@pytest.mark.parametrize(("sky", "base"), [("FEW018", 548.64), ("BKN080 SCT020", 609.6), ("SCT/// BKN015", 457.2), ("VV002", 60.96),
                                           ("FEW///", None), ("NSC", None), ("NCD", None), ("CAVOK", None), ("", None), (None, None)])
def test_lowest_cloud_base_in_metres(sky, base):
    assert sky_base_m(sky) == (None if base is None else pytest.approx(base))


def _values(shape: tuple[int, int, int]) -> dict[str, np.ndarray]:
    return {name: np.full(shape, NAN) for name in analysis.EXTRA_VARS}


def test_extra_hourly_keeps_missing_models_empty_and_never_pools_cape():
    x = _values((3, 1, 24))
    x["pmsl"][:, 0, 0], x["cape"][:2, 0, 0], x["vis"][1, 0, 0], x["lcc"][0, 0, 0] = [1008.04, 1010.0, 1020.0], [0.0, 1599.6], 24140.0, 45.0
    out = analysis.extra_hourly(x, np.array([0, 1]), np.array([True, True, False]))
    assert out["pmsl"] == [[1008.0, None], [1010.0, None], [1020.0, None]] and out["cape"] == [[0, None], [1600, None], [None, None]]
    assert out["vis"] == [[None, None], [24140, None], [None, None]] and out["gust"] == [[None, None]] * 3
    assert "cape" not in out["stats"] and set(out["stats"]) == {"pmsl", "gust", "vis", "lcc", "mcc", "hcc"}
    assert (out["stats"]["pmsl"]["n"], out["stats"]["pmsl"]["max"], out["stats"]["pmsl"]["mean"]) == ([2, 0], [1010.0, None], [1009.0, None])
    assert out["stats"]["vis"]["min"] == [None, None] and out["stats"]["vis"]["mean"][0] == 24140, "satu model tidak punya rentang"
    json.dumps(out, allow_nan=False)


def test_extra_daily_needs_a_whole_day():
    x = _values((1, 2, 24))
    x["gust"][0, 0], x["gust"][0, 1, :21] = np.arange(24.0), 9.0
    x["vis"][0, 0], x["cape"][0, 0], x["pmsl"][0, 0] = 5000.0, 10.0, 1009.0
    x["vis"][0, 0, 5], x["cape"][0, 0, 5] = 200.0, 900.0
    out = analysis.extra_daily(x, slice(0, 2))
    assert out == {"pmsl_mean": [[1009.0, None]], "gust_max": [[23.0, None]], "vis_min": [[200, None]], "cape_max": [[900, None]],
                   "lcc_mean": [[None, None]], "mcc_mean": [[None, None]], "hcc_mean": [[None, None]]}


def test_extra_station_uses_the_same_reports_and_axes():
    rows = [(*_report(20, h), 1008.0 + h % 2, None, 10000.0 if h else 400.0, "FEW018") for h in range(24)]
    rows += [(*_report(22, 0), None, 37.04, None, None), (*_report(22, 0, 30), 1011.0, None, 5000.0, "NSC")]
    now = datetime(2026, 12, 22, 1, 0, tzinfo=WIB)
    station = analysis.station_data(rows, "WARR", "Juanda", now)
    out = analysis.extra_station(rows, station)
    assert out["by_hour"]["qnh_mean"][:2] == [1009.5, 1009.0], "(1008 + 1011) / 2; laporan tanpa tekanan tidak ikut"
    assert out["by_hour"]["vis_n"][:2] == [2, 1] and out["by_hour"]["vis_below"][:2] == [2, 0]
    assert out["days"] == {"qnh_mean": [1008.5, None, None], "vis_min": [400, None, None]}
    recent = out["recent"]
    assert {len(v) for v in recent.values()} == {len(station["recent"]["times"])}
    assert recent["qnh"][-2:] == [None, 1011] and recent["gust"][-2:] == [37.0, None] and recent["vis"][-2:] == [None, 5000]
    assert recent["sky"][-3:] == ["FEW018", None, "NSC"] and recent["base_m"][-3:] == [549, None, None]
    json.dumps(out, allow_nan=False)


def test_extra_check_against_the_station():
    at = [datetime(2026, 12, 1, 3, tzinfo=UTC) + timedelta(days=i) for i in range(14)]
    ts = [t.timestamp() for t in at]
    pairs = [("a", 1, ts, [1007.0, 1010.0] * 7, [1008.0] * 14, [30000.0] * 14, [3000.0] + [10000.0] * 13),
             ("b", 1, ts, [1000.0] * 13 + [None], [1008.0] * 14, [None] * 14, [10000.0] * 14)]
    out = analysis.extra_check(pairs, ["a", "b"], "WARR", 2.0)
    assert (out["station"], out["elevation_m"], out["min_days"], out["from"]) == ("WARR", 2.0, 14, int(at[0].timestamp()))
    assert out["rows"] == [
        # 7 × (+2) dan 7 × (−1) → bias 0,5; galat mutlak rata-rata 1,5
        {"var": "pmsl", "lead": "d1", "id": "a", "n_hours": 14, "n_days": 14, "bias": 0.5, "mae": 1.5, "n_below": None, "mae_cap": None},
        {"var": "pmsl", "lead": "d1", "id": "b", "n_hours": 13, "n_days": 13, "bias": None, "mae": None, "n_below": None, "mae_cap": None},
        # 30 km dipotong ke 10 km: satu-satunya galat 7 km dalam 14 jam
        {"var": "vis", "lead": "d1", "id": "a", "n_hours": 14, "n_days": 14, "bias": 500.0, "mae": 500.0, "n_below": 1, "mae_cap": 500.0},
    ]
    assert analysis.extra_check([], ["a"], "WARR", None) is None


def test_extra_values_sit_on_the_same_slot_as_the_forecast_grid():
    days = [date(2026, 12, 23), date(2026, 12, 24)]
    midnight = datetime(2026, 12, 23, tzinfo=WIB)
    rows = [(7, midnight + timedelta(hours=1), 1009.0, None, None, None, None, None, None), (7, midnight + timedelta(hours=48), None, 20.0, 1.0, 2.0, 3, 4, 5)]
    cur = SimpleNamespace(execute=lambda *_: None, fetchall=lambda: rows)

    class Conn:
        def cursor(self):
            return self

        def __enter__(self):
            return cur

        def __exit__(self, *_):
            return None

    out = analysis.load_extra(Conn(), 1, {"a": 7}, days)
    assert out["pmsl"][0, 0, 0] == 1009.0 and out["gust"][0, 1, 23] == 20.0 and [out[v][0, 1, 23] for v in ("lcc", "mcc", "hcc")] == [3, 4, 5]
    assert np.isfinite(out["pmsl"]).sum() == 1


# --------------------------------------------------------------------------- peringatan dini

NOW = datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
SQUARE = [[[110.0, -8.0], [112.0, -8.0], [112.0, -6.0], [110.0, -6.0], [110.0, -8.0]]]


def _alert(cap_id: str, msg_type: str = "Alert", polygons=SQUARE, refs=(), hours: float = 2) -> analysis.StoredAlert:
    sent = NOW - timedelta(hours=1)
    return analysis.StoredAlert(Header(cap_id, msg_type, sent, list(refs)), "Observed", cap_id, "Hujan Lebat", None, "Moderate", "Immediate",
                                sent, NOW + timedelta(hours=hours), polygons, NOW)


def test_alert_log_keeps_expired_and_cancelled_alerts_but_not_the_cancellation():
    sent = NOW - timedelta(hours=1)
    alerts = [_alert("a"), _alert("b", hours=-0.5), _alert("c"), _alert("d", polygons=None), _alert("x", "Cancel", None, [("c", sent)])]
    out = analysis.alert_log_data(NOW, alerts, -7.0, 111.0, NOW)
    assert [(i["id"], i["active"]) for i in out["items"]] == [("a", True), ("b", False), ("c", False)]
    assert out["unmapped"] == 1 and out["since"] == int(NOW.timestamp())
    assert out["items"][0]["headline"] == "" and out["items"][0]["certainty"] == "Observed" and out["items"][0]["sent"] == int(sent.timestamp())
    assert analysis.alert_log_data(NOW, alerts, -7.0, 114.0, NOW)["items"] == []
    assert analysis.alert_log_data(None, [], -7.0, 111.0, NOW) == {"since": None, "items": [], "unmapped": 0}


def test_certainty_is_read_from_the_stored_message():
    raw = ('<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>i</identifier><msgType>Update</msgType>'
           "<info><certainty> Observed </certainty></info></alert>")
    assert read_certainty(raw) == "Observed" and read_header(raw).msg_type == "Update"
    assert read_certainty(None) is None and read_certainty("<rusak") is None and read_certainty("<a/>") is None


def test_method_constants_are_the_ones_the_formulas_use():
    c = analysis.method_data()["confidence"]
    params = blending.equal_params(["a"])
    params.basis, params.hist_bsd = "borrowed", 0.1
    expected = c["agreement_weight"] * 0.6 + c["history_weight"] * c["borrowed_factor"] * (1 - 0.1 / c["brier_zero"])
    assert blending._daily_confidence(np.array([0.8]), params)[0] == pytest.approx(expected) == pytest.approx(0.48)
    assert (analysis.method_data()["bias_shrink"], analysis.method_data()["calibration_strength"]) == (5, 6)
