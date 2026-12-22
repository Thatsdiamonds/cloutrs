"""Payload per lokasi: isi mengikuti tingkat jangkauan, dan teks tidak mengklaim lebih dari datanya."""
import importlib.util
import json
import re
import sys
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from clout import blending, text
from clout import blendmath as bm
from clout.blending import Params
from clout.config import WIB, Location, Settings, Source, Station
from clout.coverage import DERIVED, NONE, OBSERVED, Plan, resolve
from clout.dataset import Grid
from clout.pipeline import (
    Live,
    ai_context_data,
    blend_live,
    forecast_data,
    history_data,
    locations_data,
    map_point,
    observed_now_data,
    scores_data,
    skill_summary,
)

NAN = float("nan")
NOW = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)         # Selasa 17.00 WIB
NOW_TS = int(NOW.timestamp())
STATION = Station("WAHS", "Ahmad Yani, Semarang", -6.9708, 110.3739)
LABELS = {"a": "Model A", "b": "Model B", "blend": "Gabungan Clout", "bmkg": "BMKG"}

AIRPORT = Location("semarang", "Semarang (Ahmad Yani)", "Jawa Tengah", -6.9708, 110.3739, station="WAHS")
PATI = Location("pati", "Pati", "Jawa Tengah", -6.7559, 111.0380, weights_from="semarang")
REMBANG = Location("rembang", "Rembang", "Jawa Tengah", -6.7083, 111.3417)

PLAN_OBSERVED = Plan(OBSERVED, STATION, 0.0, "WAHS", "semarang")
PLAN_DERIVED = Plan(DERIVED, STATION, 77.2, None, "semarang")
PLAN_NONE = Plan(NONE, STATION, 110.9, None, None)


def _settings() -> Settings:
    sources = (Source("a", "uji", "Model A", "model"), Source("b", "uji", "Model B", "model"),
               Source("blend", "clout", "Gabungan Clout", "blend"))
    return Settings(
        database_url="", data_dir=Path("."), user_agent="", api_host="", api_port=0, cors_origins=(), ai_base_url="",
        ai_api_key="", ai_model="", default_location="semarang", bbox=(108.5, -8.9, 114.7, -5.8), coverage_radius_km=25,
        observed_radius_km=25, derived_radius_km=100, bmkg_url_template="", bmkg_min_interval_s=1.0,
        stations=(STATION,), locations=(AIRPORT, PATI, REMBANG), sources=sources,
    )


def _verified() -> Params:
    half = np.array([0.5, 0.5])
    voters = np.array([0.5, 0.5, 0.0])
    return Params("verified", ["a", "b"], 30, np.zeros((2, 24)), half, voters, voters.copy(),
                  dict(bm.IDENTITY_CAL), dict(bm.IDENTITY_CAL), np.array([0.8, 0.8]), 0.7, 0.1, 0.1)


def _live(params: Params, now_ts: int = NOW_TS) -> Live:
    """Enam hari lokal (dua lampau, hari ini, tiga ke depan). Hari terakhir baru terisi 12 jam oleh satu model."""
    today = NOW.astimezone(WIB).date()
    days = [today + timedelta(days=i) for i in range(-2, 4)]
    hours = np.arange(24)
    curve = 28.0 + 4.5 * np.sin((hours - 8) / 24 * 2 * np.pi)
    T = np.stack([np.tile(curve, (6, 1)), np.tile(curve + 1.0, (6, 1))])
    P = np.zeros((2, 6, 24))
    P[:, :3, 18:21] = 2.0                   # sampai hari ini: kedua model hujan pukul 18.00–21.00
    P[0, 3, 18:21] = 2.0                    # besok: hanya satu dari dua model
    T[0, 5, 12:], P[0, 5, 12:] = NAN, NAN
    T[1, 5], P[1, 5] = NAN, NAN
    return _live_from(["a", "b"], T, P, params, now_ts, days)


def _live_from(models: list[str], T: np.ndarray, P: np.ndarray, params: Params, now_ts: int, days: list | None = None,
               cat3: np.ndarray | None = None) -> Live:
    today = datetime.fromtimestamp(now_ts, WIB).date()
    days = days or [today + timedelta(days=i) for i in range(-2, 4)]
    X = {v: np.full(T.shape, 10.0) for v in ("rh", "ws", "wd", "tcc")}
    grid = Grid(days, models, T, P, X, np.zeros(T.shape), np.full((6, 8), NAN) if cat3 is None else cat3, [[None] * 8 for _ in days])
    return blend_live(grid, params, params, now_ts)


# --------------------------------------------------------------------------- frasa dan format

@pytest.mark.parametrize("p,phrase", [
    (0.98, "kemungkinan besar hujan"), (0.80, "kemungkinan besar hujan"), (0.60, "kemungkinan besar hujan"),
    (0.59, "bisa hujan, bisa tidak"), (0.40, "bisa hujan, bisa tidak"), (0.20, "bisa hujan, bisa tidak"),
    (0.19, "kemungkinan besar tidak hujan"), (0.02, "kemungkinan besar tidak hujan"),
])
def test_daily_rain_wording_scale(p, phrase):
    assert text.rain_phrase(p) == phrase


def test_rain_wording_never_claims_near_certainty():
    # Di luar sampel tidak ada kelompok peluang yang diikuti hujan pada 90% kasus atau lebih.
    assert not any("pasti" in phrase or "sangat" in phrase for _, phrase in text.RAIN_PHRASES)


def test_wording_follows_the_percentage_that_is_printed():
    # 59,6% tampil sebagai 60%, jadi frasanya harus milik 60%.
    assert text.percent(0.596) == "60%" and text.rain_phrase(0.596) == "kemungkinan besar hujan"
    assert text.percent(0.194) == "19%" and text.rain_phrase(0.194) == "kemungkinan besar tidak hujan"


def test_numbers_and_times_use_indonesian_formats():
    assert text.num(32.5) == "33" and text.num(31.5) == "32", "setengah dibulatkan ke atas, bukan ke genap"
    assert text.num(0.834, 2) == "0,83" and text.num(0.1088, 3) == "0,109" and text.num(-0.04, 1) == "0,0"
    assert text.temp_range(24.6, 32.46) == "25–33 °C", "dibulatkan dari nilai satu desimal yang dikirim di payload"
    assert text.temp_range(23.5, 24.0) == "24 °C", "sisa malam yang suhunya nyaris tetap tidak ditulis 24–24"
    assert text.clock_range(NOW_TS + 3600, NOW_TS + 4 * 3600) == "18.00–21.00 WIB"
    assert text.clock_range(NOW_TS + 4 * 3600, NOW_TS + 7 * 3600) == "21.00–24.00 WIB", "tengah malam ditulis 24.00, seperti di peta"
    assert text.period(NOW_TS + 3600, NOW_TS + 7 * 3600) == "Sel 18.00 – Rab 00.00 WIB"
    assert text.short_date(NOW.astimezone(WIB).date()) == "Sel, 22 Des"
    assert text.compass(320) == "BL" and text.compass(350) == "U" and text.compass(100) == "T"
    assert text.km(10.6) == "11 km" and text.km(4.26) == "4,3 km" and text.km(0.0) == "kurang dari 1 km"


# --------------------------------------------------------------------------- forecast

def test_observed_forecast_states_the_countable_fact_not_the_confidence_label():
    data = forecast_data(AIRPORT, PLAN_OBSERVED, _live(_verified()), NOW)
    s = data["summary"]
    assert s["text"] == ("Sisa hari ini di Semarang kemungkinan besar hujan (98%), paling mungkin pukul 18.00–21.00 WIB; suhu 25–33 °C. "
                         "2 dari 2 model memprakirakan hujan (≥ 1 mm).")
    assert "eyakinan" not in s["text"]
    assert s["confidence_label"] in ("tinggi", "sedang", "rendah") and s["confidence"] is not None
    assert s["confidence_status"] == "experimental"
    loc = data["location"]
    assert loc["coverage"] == "observed" and loc["verified"] is True and loc["weights_from"] is None
    assert loc["station"]["icao"] == "WAHS" and loc["nearest_station"] == {"icao": "WAHS", "name": STATION.name, "distance_km": 0.0}
    assert data["weights"]["basis"] == "verified" and data["observed_now"] is None
    json.dumps(data, allow_nan=False)


def test_daily_text_is_a_phrase_without_repeating_the_numbers():
    daily = forecast_data(AIRPORT, PLAN_OBSERVED, _live(_verified()), NOW)["daily"]
    assert [d["date"] for d in daily] == ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]
    assert daily[0]["text"] == "Sisa hari ini kemungkinan besar hujan." and daily[1]["text"] == "Bisa hujan, bisa tidak."
    assert daily[2]["text"] == "Kemungkinan besar tidak hujan."
    assert not any(re.search(r"\d", d["text"]) for d in daily[:3])
    # Hari terakhir baru terisi sampai tengah hari: sebabnya disebut, peluang tidak dikarang.
    assert daily[3]["rain_prob"] is None and daily[3]["confidence_label"] is None
    assert daily[3]["text"] == "Peluang hujan belum tersedia: prakiraan untuk hari itu baru sampai pukul 12.00 WIB."


def test_derived_forecast_borrows_and_uses_the_same_wording():
    data = forecast_data(PATI, PLAN_DERIVED, _live(_verified().borrowed()), NOW)
    s, loc = data["summary"], data["location"]
    assert s["text"].startswith("Sisa hari ini di Pati kemungkinan besar hujan (98%)")
    assert s["text"].endswith("2 dari 2 model memprakirakan hujan (≥ 1 mm).")
    assert "Bobot" not in s["text"] and "titik" not in s["text"]
    assert data["daily"][0]["text"] == "Sisa hari ini kemungkinan besar hujan." and data["daily"][2]["text"] == "Kemungkinan besar tidak hujan."
    assert (loc["coverage"], loc["verified"], loc["station"], loc["weights_from"]) == ("derived", False, None, "semarang")
    assert loc["nearest_station"]["distance_km"] == 77.2
    assert data["weights"]["basis"] == "borrowed" and s["confidence_label"] is not None


def test_none_tier_payload_has_equal_weights_and_no_confidence_anywhere():
    live = _live(blending.equal_params(["a", "b"]))
    data = forecast_data(REMBANG, PLAN_NONE, live, NOW)
    s, loc = data["summary"], data["location"]
    assert data["weights"]["basis"] == "equal" and data["weights"]["t"] == {"a": 0.5, "b": 0.5}
    assert s["confidence_label"] is None and s["confidence"] is None
    assert all(d["confidence_label"] is None and d["confidence"] is None for d in data["daily"])
    assert set(data["hourly"]["confidence"]) == {None} and set(data["blocks_3h"]["confidence"]) == {None}
    assert len(data["hourly"]["confidence"]) == len(data["hourly"]["times"])
    assert s["text"] == ("Sisa hari ini di Rembang kemungkinan besar hujan (98%), paling mungkin pukul 18.00–21.00 WIB; suhu 25–33 °C. "
                         "2 dari 2 model memprakirakan hujan (≥ 1 mm). Verifikasi tidak tersedia di lokasi ini; "
                         "angka di atas adalah rata-rata sederhana 2 model cuaca.")
    assert (loc["coverage"], loc["verified"], loc["station"], loc["weights_from"]) == ("none", False, None, None)
    assert loc["nearest_station"] == {"icao": "WAHS", "name": STATION.name, "distance_km": 110.9}
    assert data["observed_now"] is None

    cfg = _settings()
    scores = scores_data(REMBANG, cfg, PLAN_NONE, None, "none", LABELS, {})
    assert scores["basis"] == "none" and scores["buckets"] == [] and scores["station"] is None
    assert scores["notes"] == [("Verifikasi tidak tersedia di Rembang: stasiun cuaca terdekat (Ahmad Yani, Semarang) berjarak 111 km, "
                                "di luar batas 100 km.")]
    history = history_data(REMBANG, cfg, PLAN_NONE, None)
    assert history["days"] == [] and "Verifikasi tidak tersedia" in history["note"]

    point = map_point(REMBANG, PLAN_NONE, live, skill_summary(None, PLAN_NONE), slice(48, 72))
    assert point["coverage"] == "none" and point["verified"] is False and set(point["confidence"]) == {None}
    assert point["skill"] == {"t_mae": None, "rain_bss": None, "label": None, "by_var": {"t": None, "rain": None}}
    assert any(v is not None for v in point["t"]), "prakiraannya sendiri tetap dikirim"
    json.dumps([data, scores, history, point], allow_nan=False)


def test_equal_weights_at_an_observed_location_are_explained_as_not_enough_data():
    data = forecast_data(AIRPORT, PLAN_OBSERVED, _live(blending.equal_params(["a", "b"])), NOW)
    assert data["summary"]["text"].endswith("Data verifikasi di lokasi ini belum cukup; angka di atas adalah rata-rata sederhana 2 model cuaca.")
    assert data["summary"]["confidence_label"] is not None, "label hanya ditiadakan bila verifikasi memang tidak tersedia"


def test_history_note_for_a_derived_location_names_its_source():
    note = history_data(PATI, _settings(), PLAN_DERIVED, None)["note"]
    assert note == "Pati tidak punya stasiun pembanding, jadi tidak ada riwayat ketepatan. Prakiraannya diturunkan dari Semarang."


# --------------------------------------------------------------------------- sisa hari ini

SIX = ["m1", "m2", "m3", "m4", "m5", "m6"]


def _wib_ts(hour: int, minute: int = 0) -> int:
    return int(datetime(2026, 12, 22, hour, minute, tzinfo=WIB).timestamp())


def _six(hour: int, minute: int = 0, wet: slice = slice(12, 15), basis: str = "verified", edit=None, cat3=None) -> Live:
    """Enam model sepakat: hari ini 9 mm hanya pada jam `wet`, besok kering. Suhu turun 1 °C tiap jam sejak pukul 13.00."""
    T = np.full((6, 6, 24), 25.0)
    T[:, 2] = np.concatenate([np.full(12, 24.0), 34.0 - np.arange(12)])
    P = np.zeros((6, 6, 24))
    P[:, 2, wet] = 3.0
    if edit:
        edit(T, P)
    sixth = np.full(6, 1 / 6)
    voters = np.append(sixth, 0.0)
    params = Params("verified", SIX, 30, np.zeros((6, 24)), sixth, voters, voters.copy(), {"x": [0.0, 1.0], "y": [0.07, 0.9], "n": 240},
                    {"x": [0.0, 1.0], "y": [0.1, 0.96], "n": 30}, np.full(6, 0.8), 0.7, 0.1, 0.1)
    params = {"verified": params, "borrowed": params.borrowed(), "equal": blending.equal_params(SIX)}[basis]
    return _live_from(SIX, T, P, params, _wib_ts(hour, minute), cat3=cat3)


def _data(live: Live, loc=AIRPORT, plan=PLAN_OBSERVED) -> dict:
    return forecast_data(loc, plan, live, datetime.fromtimestamp(live.now_ts, UTC))


def test_rain_that_has_already_passed_does_not_count_for_the_evening():
    live = _six(19)
    data = _data(live)
    s, today = data["summary"], data["daily"][0]
    assert s["text"] == ("Sisa hari ini di Semarang kemungkinan besar tidak hujan (10%); suhu 23–28 °C. "
                         "Tidak satu pun dari 6 model memprakirakan hujan (≥ 1 mm).")
    assert today["rain_prob"] == 0.1, "suara 0 dari 6 di blok tersisa, lewat kalibrasi harian"
    assert today["precip"] == 0.0 and (today["t_min"], today["t_max"]) == (23.0, 28.0)
    assert today["from"] == s["period_from"] == _wib_ts(18) and today["to"] == s["period_to"] == _wib_ts(0) + 86400
    assert today["confidence"] == s["confidence"] == pytest.approx(0.6 * 0.8 + 0.4 * 0.6, abs=0.01)
    # Nilai sehari penuh tetap ada untuk disimpan dan diverifikasi.
    assert live.blend.pd[2] == pytest.approx(0.96) and live.blend.precipd[2] == pytest.approx(9.0)


@pytest.mark.parametrize("hour,minute,start", [(3, 0, 3), (5, 59, 3), (12, 0, 12), (14, 59, 12), (15, 0, 15), (19, 57, 18)])
def test_window_starts_at_the_block_in_progress(hour, minute, start):
    data = _data(_six(hour, minute))
    assert data["daily"][0]["from"] == data["summary"]["period_from"] == _wib_ts(start)
    assert data["blocks_3h"]["times"][0] == _wib_ts(start), "jendela dan blok yang ditampilkan mulai di titik yang sama"
    assert data["summary"]["text"].startswith("Sisa hari ini di Semarang")
    assert (data["daily"][0]["rain_prob"] > 0.5) == (start < 15), "hujan pukul 12.00–15.00 dihitung sampai bloknya berakhir"


def test_early_morning_is_the_full_day():
    for minute in (0, 59):
        live = _six(2, minute)
        data = _data(live)
        today = data["daily"][0]
        assert live.rest is None and (today["from"], today["to"]) == (_wib_ts(0), _wib_ts(0) + 86400)
        assert today["rain_prob"] == round(float(live.blend.pd[2]), 2) == 0.96 and today["precip"] == 9.0
        assert (today["t_min"], today["t_max"]) == (23.0, 34.0) and today["text"] == "Kemungkinan besar hujan."
        assert data["summary"]["text"].startswith("Hari ini di Semarang kemungkinan besar hujan (96%)")


def test_rest_of_day_rules_match_the_full_day_when_nothing_has_passed():
    live = _six(2, cat3=np.tile([0.0, 0, 0, 0, 1, 0, 0, NAN], (6, 1)))
    b = live.blend
    day = blending.day_outlook(live.params, live.grid.P, live.grid.cat3, b.p3)
    for shown, computed in ((b.pd, day.p), (b.precipd, day.precip), (b.agree_d, day.agree), (b.n_vote_d, day.n_vote), (b.confd, day.conf)):
        assert np.allclose(shown, computed)


@pytest.mark.parametrize("basis", ["verified", "borrowed"])
def test_no_day_is_less_likely_wet_than_its_wettest_block(basis):
    # Besok lima dari enam model memberi 0,6 mm di satu blok: hujan menurut ambang blok, kering menurut ambang harian.
    def edit(T, P):
        P[:5, 3, 12:15] = 0.2
        P[:, 2] = P[:, 3]

    early, later = _six(2, 59, wet=slice(0, 0), basis=basis, edit=edit), _six(3, wet=slice(0, 0), basis=basis, edit=edit)
    before, after = _data(early), _data(later)
    wettest = max(before["blocks_3h"]["rain_prob"][8:16])
    assert wettest > 0.5 and before["daily"][1]["rain_prob"] == wettest
    assert before["daily"][0]["rain_prob"] == after["daily"][0]["rain_prob"] == wettest, "tidak meloncat pada pukul 03.00"
    assert before["daily"][1]["confidence"] == pytest.approx(float(early.blend.confd[3]), abs=0.005)
    assert early.blend.confd[3] == pytest.approx(0.6 * (2 * early.blend.pd[3] - 1) + 0.4 * (0.6 if basis == "verified" else 0.3))


def test_day_mixing_two_parameter_sets_is_bounded_by_the_blocks_it_publishes():
    early = _six(2, wet=slice(0, 0), edit=lambda T, P: P.__setitem__((slice(None), 4, slice(3, 6)), 0.2))
    p1, grid = early.params, early.grid
    p2 = replace(p1, cal3={"x": [0.0, 1.0], "y": [0.07, 0.3], "n": 240})
    grid.B[:, 4, 12:] = 2.0             # lusa: paruh kedua sudah berjarak dua hari, hujannya di paruh pertama
    live = blend_live(grid, p1, p2, early.now_ts)
    assert live.blend.p3[4].max() == pytest.approx(0.9) == live.blend.pd[4]


def test_equal_weights_publish_the_plain_share_of_models():
    # 0,6 mm di satu blok: 5 dari 6 model hujan menurut ambang blok (0,5 mm), tidak satu pun menurut ambang harian (1 mm).
    live = _six(15, wet=slice(0, 0), basis="equal", edit=lambda T, P: P.__setitem__((slice(0, 5), 2, slice(15, 18)), 0.2))
    data = _data(live, REMBANG, PLAN_NONE)
    assert data["blocks_3h"]["rain_prob"][0] == 0.83 and data["daily"][0]["rain_prob"] == 0.02
    assert data["summary"]["text"].startswith("Sisa hari ini di Rembang kemungkinan besar tidak hujan (2%); suhu ")
    assert "Tidak satu pun dari 6 model" in data["summary"]["text"] and "paling mungkin" not in data["summary"]["text"]


def test_headline_moves_to_tomorrow_late_in_the_day_but_today_stays_listed():
    before, after = _data(_six(19, 59)), _data(_six(20))
    assert before["summary"]["text"].startswith("Sisa hari ini di") and after["summary"]["text"].startswith("Besok di Semarang")
    assert (after["summary"]["period_from"], after["summary"]["period_to"]) == (_wib_ts(0) + 86400, _wib_ts(0) + 2 * 86400)
    assert after["daily"][0] == before["daily"][0], "baris hari ini tidak berubah saat kalimat utama pindah"
    assert after["daily"][1]["from"] == after["summary"]["period_from"]


def test_most_likely_time_lies_inside_the_window():
    wet_night = _data(_six(16, wet=slice(6, 24)))["summary"]
    assert "paling mungkin pukul 15.00–18.00 WIB" in wet_night["text"], "bukan blok basah pertama hari itu (06.00)"
    assert "paling mungkin" not in _data(_six(16))["summary"]["text"], "hujannya sudah lewat"


def test_window_with_missing_hours_has_no_invented_chance():
    def cut(T, P):
        T[:, 2, 21:], P[:, 2, 21:] = NAN, NAN

    data = _data(_six(19, edit=cut))
    today, s = data["daily"][0], data["summary"]
    assert today["rain_prob"] is None and today["confidence"] is None and today["confidence_label"] is None
    assert today["text"] == "Peluang hujan belum tersedia: prakiraan untuk hari itu baru sampai pukul 21.00 WIB."
    assert s["text"].startswith("Peluang hujan untuk sisa hari ini di Semarang belum tersedia. Besok di Semarang kemungkinan besar tidak hujan (10%)")
    assert s["period_from"] == _wib_ts(0) + 86400, "periode mengikuti angka yang disebut"
    json.dumps(data, allow_nan=False)

    def gap(T, P):
        T[:, 2, 18:20], P[:, 2, 18:20] = NAN, NAN

    assert _data(_six(19, edit=gap))["daily"][0]["text"] == "Peluang hujan belum tersedia: prakiraan untuk sebagian jamnya tidak ada."


def test_chance_needs_at_least_two_models():
    def only(n):
        def edit(T, P):
            P[n:] = NAN
        return edit

    data = _data(_six(19, edit=only(1)))
    assert all(d["rain_prob"] is None and d["precip"] is None and d["confidence"] is None for d in data["daily"])
    assert data["daily"][0]["text"] == "Peluang hujan belum tersedia: kurang dari 2 model punya prakiraan yang lengkap."
    assert data["summary"]["text"] == "Data prakiraan belum cukup untuk menarik kesimpulan."
    assert "Tidak satu pun dari 2 model" in _data(_six(19, edit=only(2)))["summary"]["text"]


def _chance(params: Params, P: np.ndarray, cat3: np.ndarray, p3: np.ndarray, start: int) -> float:
    return float(blending.day_outlook(params, P[:, None], cat3[None], p3[None], start).p[0])


def test_rest_of_day_agrees_with_the_blocks_it_covers():
    # Tiap blok 0,9 mm: di bawah ambang harian bila tinggal satu blok, tetapi bloknya sendiri terhitung hujan.
    live = _six(22, wet=slice(0, 0), edit=lambda T, P: P.__setitem__((slice(None), 2, slice(21, 24)), 0.3))
    data = _data(live)
    assert live.rest.agree[0] == 0.0 and data["blocks_3h"]["rain_prob"][0] == 0.9
    assert data["daily"][0]["rain_prob"] == 0.9
    assert data["daily"][0]["text"] == "Sisa hari ini bisa hujan, bisa tidak.", "satu blok 3 jam tidak memakai frasa kuat"
    # Tinggal satu blok yang kering: angkanya milik blok itu (0,07), bukan kalibrasi harian (0,10).
    dry = _data(_six(22))
    assert dry["daily"][0]["rain_prob"] == dry["blocks_3h"]["rain_prob"][0] == 0.07
    P, cat3 = np.zeros((6, 24)), np.full(8, NAN)
    P[:, 21:] = 1.0
    unknown = np.array([NAN] * 6 + [NAN, 0.3])
    assert _chance(live.params, P, cat3, np.full(8, 0.2), 5) == pytest.approx(0.6), "paling besar jumlah ketiga blok"
    assert _chance(live.params, P, cat3, unknown, 5) == pytest.approx(0.96), "tanpa batas atas bila ada blok tak diketahui"


def test_official_votes_count_only_inside_the_window():
    P, cat3 = np.zeros((6, 24)), np.array([1.0, 1, 1, 1, 1, 1, 0, 0])
    params = _six(2).params
    params.w_rd = np.append(np.zeros(6), 1.0)
    assert _chance(params, P, cat3, np.full(8, NAN), 6) == pytest.approx(0.1)
    assert _chance(params, P, cat3, np.full(8, NAN), 5) == pytest.approx(0.96)
    cat3[7] = NAN
    assert np.isnan(_chance(params, P, cat3, np.full(8, NAN), 6)), "separuh jendela tanpa entri resmi"


def test_derived_and_none_tiers_use_the_same_window():
    derived = _data(_six(19, basis="borrowed"), PATI, PLAN_DERIVED)
    assert derived["summary"]["text"].startswith("Sisa hari ini di Pati kemungkinan besar tidak hujan (10%)")
    assert derived["summary"]["confidence_label"] is not None and derived["weights"]["basis"] == "borrowed"
    none = _data(_six(19, basis="equal"), REMBANG, PLAN_NONE)
    s = none["summary"]
    assert s["text"] == ("Sisa hari ini di Rembang kemungkinan besar tidak hujan (2%); suhu 23–28 °C. Tidak satu pun dari 6 model memprakirakan "
                         "hujan (≥ 1 mm). Verifikasi tidak tersedia di lokasi ini; angka di atas adalah rata-rata sederhana 6 model cuaca.")
    assert s["confidence"] is None and s["confidence_label"] is None
    assert none["daily"][0]["confidence"] is None and none["daily"][0]["from"] == _wib_ts(18)


def test_ask_context_carries_the_clock_and_the_age_of_the_forecast(monkeypatch):
    spec = importlib.util.spec_from_file_location("clout_api_app", Path(__file__).resolve().parents[2] / "api" / "app.py")
    api = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, api)
    spec.loader.exec_module(api)
    made = _wib_ts(17, 57)
    bodies = {"ai_context": {"data": {"chips": []}},
              "forecast": {"generated_at": made, "health": {"message": None}, "data": _data(_six(17, 57))}}
    monkeypatch.setattr(api, "_load", lambda kind, key: api.Payload(json.dumps(bodies[kind]), "", made, "disk"))
    context = json.loads(api._ai_context("semarang", _wib_ts(19, 57))[1])
    assert context["sekarang"] == "Sel, 22 Des pukul 19.57 WIB"
    assert context["prakiraan_dihitung"] == {"waktu": "Sel, 22 Des pukul 17.57 WIB", "umur_menit": 120,
                                             "status_sumber_data": "tidak ada masalah saat dihitung"}
    assert context["harian"][0]["from"] == _wib_ts(15)


# --------------------------------------------------------------------------- laporan stasiun terakhir

def test_observed_now_takes_the_latest_report_within_three_hours():
    rows = [(NOW_TS - 7200, 28.04, 0, 80.4, 9.26, 300.0), (NOW_TS - 1800, 27.0, 1, 94.0, 12.96, 320.0),
            (NOW_TS - 600, None, None, None, None, None)]
    assert observed_now_data(rows, "WARR", NOW_TS) == {"at": NOW_TS - 1800, "station": "WARR", "t": 27.0, "rh": 94.0, "ws": 13.0,
                                                       "wd": 320.0, "rain": 1}
    assert observed_now_data(rows[:1], "WARR", NOW_TS)["rain"] == 0
    assert observed_now_data([(NOW_TS - 3 * 3600 - 60, 28.0, 0, 80.0, 9.0, 300.0)], "WARR", NOW_TS) is None, "laporan lama bukan 'sekarang'"
    assert observed_now_data(rows, None, NOW_TS) is None and observed_now_data([], "WARR", NOW_TS) is None


def test_forecast_carries_observed_now_only_when_given():
    latest = observed_now_data([(NOW_TS - 1800, 27.0, 1, 94.0, 13.0, 320.0)], "WAHS", NOW_TS)
    assert forecast_data(AIRPORT, PLAN_OBSERVED, _live(_verified()), NOW, latest)["observed_now"]["station"] == "WAHS"


# --------------------------------------------------------------------------- rekam jejak per variabel

def _verif(t_mae, brier, clim):
    rows = {"blend": {"t_mae": t_mae, "rain_brier_daily": brier}, "climatology": {"t_mae": None, "rain_brier_daily": clim}}
    return {1: SimpleNamespace(rows=rows)}


def test_skill_by_var_never_calls_rain_good_when_it_does_not_beat_climatology():
    # Hujan hampir tiap hari: Brier mutlak kecil, tetapi klimatologi lebih kecil lagi.
    skill = skill_summary(_verif(0.834, 0.056, 0.0422), PLAN_OBSERVED)
    assert skill["rain_bss"] == -0.33 and skill["by_var"] == {"t": "baik", "rain": "setara"}
    assert skill["label"] == "baik", "label gabungan lama tidak berubah"


@pytest.mark.parametrize("t_mae,brier,clim,expected", [
    (0.74, 0.118, 0.211, {"t": "baik", "rain": "baik"}),
    (1.2, 0.20, 0.25, {"t": "sedang", "rain": "sedang"}),
    (1.6, 0.26, 0.30, {"t": "lemah", "rain": "lemah"}),
    (0.9, 0.10, 0.10, {"t": "baik", "rain": "setara"}),
    (0.9, 0.05, 0.0, {"t": "baik", "rain": "setara"}),      # klimatologi sempurna: tidak mungkin lebih baik
    (0.9, None, 0.2, {"t": "baik", "rain": None}),
    (None, 0.10, 0.2, {"t": None, "rain": "baik"}),
])
def test_skill_by_var_grades(t_mae, brier, clim, expected):
    assert skill_summary(_verif(t_mae, brier, clim), PLAN_OBSERVED)["by_var"] == expected


def test_skill_is_withheld_outside_observed_coverage():
    for plan in (PLAN_DERIVED, PLAN_NONE):
        skill = skill_summary(_verif(0.74, 0.118, 0.211), plan)
        assert skill == {"t_mae": None, "rain_bss": None, "label": None, "by_var": {"t": None, "rain": None}}


# --------------------------------------------------------------------------- locations dan konteks AI

def test_locations_payload_lists_radii_stations_and_coverage():
    cfg = _settings()
    data = locations_data(cfg, resolve(cfg.locations, cfg.stations, cfg.observed_radius_km, cfg.derived_radius_km))
    assert (data["coverage_radius_km"], data["observed_radius_km"], data["derived_radius_km"]) == (25, 25, 100)
    assert data["stations"] == [{"icao": "WAHS", "name": STATION.name, "lat": STATION.lat, "lon": STATION.lon}]
    by_id = {loc["id"]: loc for loc in data["locations"]}
    assert [by_id[c]["coverage"] for c in ("semarang", "pati", "rembang")] == ["observed", "derived", "none"]
    assert by_id["pati"]["weights_from"] == "semarang" and by_id["rembang"]["weights_from"] is None
    assert by_id["rembang"]["nearest_station"]["icao"] == "WAHS" and by_id["rembang"]["nearest_station"]["distance_km"] > 100


def test_ai_chips_use_readable_names_dates_and_decimal_commas():
    cfg = _settings()
    latest = observed_now_data([(NOW_TS - 1800, 27.0, 1, 94.0, 13.0, 320.0)], "WAHS", NOW_TS)
    forecast = forecast_data(AIRPORT, PLAN_OBSERVED, _live(_verified()), NOW, latest)
    row = {"id": "blend", "t_mae": 0.834, "rain_brier_daily": 0.1088}
    scores = {"basis": "verified", "window_days": 30, "buckets": [{"lead": "d1", "rows": [row]}]}
    chips = {c["label"]: c["value"] for c in ai_context_data(AIRPORT, cfg, PLAN_OBSERVED, forecast, scores, {"sources": []}, LABELS)["chips"]}
    assert chips["Jangkauan observasi"] == "Teramati stasiun (Ahmad Yani, Semarang, kurang dari 1 km)"
    assert chips["Periode"] == "Sel 15.00 – Rab 00.00 WIB"
    assert chips["Prakiraan Sel, 22 Des mulai pukul 15.00 WIB"].startswith("hujan 98%, 25–33 °C, keyakinan ")
    assert chips["Prakiraan Sel, 22 Des mulai pukul 15.00 WIB"].endswith(" (eksperimental)")
    assert chips["Bobot model untuk hujan"] == "Model A 50%, Model B 50%"
    assert chips["Skor Gabungan Clout 30 hari"] == "MAE suhu 0,83 °C, Brier hujan harian 0,109"
    assert chips["Sekarang di stasiun Ahmad Yani"] == "pukul 16.30 WIB: 27,0 °C, hujan, angin 13 km/jam dari BL (320°), kelembapan 94%"
    everything = " ".join([*chips, *chips.values()])
    assert "Blend" not in everything and not re.search(r"\d{4}-\d{2}-\d{2}", everything), "tanpa tanggal ISO"
    assert not re.search(r"\d\.\d", re.sub(r"\b\d\d\.\d\d\b", "", everything)), "titik hanya dipakai untuk jam"

    none = forecast_data(REMBANG, PLAN_NONE, _live(blending.equal_params(["a", "b"])), NOW)
    empty = {"basis": "none", "window_days": 30, "buckets": []}
    chips = {c["label"]: c["value"] for c in ai_context_data(REMBANG, cfg, PLAN_NONE, none, empty, {"sources": []}, LABELS)["chips"]}
    assert chips["Jangkauan observasi"] == "Verifikasi tidak tersedia (stasiun terdekat Ahmad Yani, Semarang, 111 km)"
    assert chips["Dasar bobot"] == "rata untuk semua model (tanpa verifikasi)"
    assert "keyakinan" not in chips["Prakiraan Sel, 22 Des mulai pukul 15.00 WIB"] and "Periode" in chips


def test_borrowed_scores_say_whose_scores_they_are():
    rows = {"blend": {"t_mae": 0.83, "rain_brier_daily": 0.056, "n_hours": 700, "n_days": 30, "n_blocks": 240},
            "climatology": {"t_mae": None, "rain_brier_daily": 0.042, "n_hours": 0, "n_days": 30, "n_blocks": 240}}
    params = _verified()
    grid = SimpleNamespace(days=[NOW.date() - timedelta(days=i) for i in range(30, 0, -1)])
    truth = SimpleNamespace(To=np.zeros((30, 24)), Od=np.ones(30))
    verif = {b: SimpleNamespace(grid=grid, truth=truth, window=slice(0, 30), rows=rows, params=params) for b in (0, 1, 2)}
    scores = scores_data(PATI, _settings(), PLAN_DERIVED, verif, "borrowed", LABELS, {"blend": "blend"})
    assert scores["basis"] == "borrowed" and scores["station"] is None
    assert [b["label"] for b in scores["buckets"]] == ["Beberapa jam sebelumnya", "Sehari sebelumnya", "Dua hari sebelumnya"]
    assert scores["notes"][0] == ("Di Pati tidak ada stasiun cuaca untuk mencocokkan prakiraan. Skor di bawah milik Semarang (Ahmad Yani), "
                                  "yang stasiunnya berjarak 77 km dari Pati; ketepatan di Pati sendiri belum pernah diukur.")
    jargon = ("walk-forward", "Lead", "run", "blend", "Blend", "titik")
    assert not any(word in note for note in scores["notes"] for word in jargon)
    assert scores["buckets"][0]["rows"][0]["label"] == "Gabungan Clout"
