"""Payload per lokasi: isi mengikuti tingkat jangkauan, dan teks tidak mengklaim lebih dari datanya."""
import json
import re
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


def _live(params: Params) -> Live:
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
    grid = Grid(days, ["a", "b"], T, P, cat3=np.full((6, 8), NAN), wx3=[[None] * 8 for _ in days])
    remaining = int((grid.times[2] > NOW_TS).sum())
    min_hours = np.full(6, 22)
    min_hours[2] = remaining
    blend = blending.apply(params, T, P, grid.cat3, min_hours)
    extra = {v: np.full((6, 24), 10.0) for v in ("rh", "ws", "wd", "tcc")}
    return Live(grid, blend, extra, params, 2, NOW_TS, NOW_TS - NOW_TS % 3600)


# --------------------------------------------------------------------------- frasa dan format

@pytest.mark.parametrize("p,phrase", [
    (0.98, "hampir pasti hujan"), (0.946, "hampir pasti hujan"), (0.944, "sangat mungkin hujan"), (0.83, "sangat mungkin hujan"),
    (0.80, "sangat mungkin hujan"), (0.79, "kemungkinan besar hujan"), (0.60, "kemungkinan besar hujan"),
    (0.59, "bisa hujan, bisa tidak"), (0.40, "bisa hujan, bisa tidak"), (0.39, "bisa hujan, bisa tidak"),
    (0.20, "bisa hujan, bisa tidak"), (0.19, "lebih mungkin tidak hujan"), (0.05, "lebih mungkin tidak hujan"),
    (0.04, "sangat mungkin tidak hujan"), (0.02, "sangat mungkin tidak hujan"),
])
def test_daily_rain_wording_scale(p, phrase):
    assert text.rain_phrase(p) == phrase


def test_rain_wording_is_capped_without_local_verification():
    assert text.rain_phrase(0.98, capped=True) == "sangat mungkin hujan"
    assert text.rain_phrase(0.02, capped=True) == "lebih mungkin tidak hujan"
    assert text.rain_phrase(0.70, capped=True) == text.rain_phrase(0.70)


def test_wording_follows_the_percentage_that_is_printed():
    # 94,6% tampil sebagai 95%, jadi frasanya harus milik 95%.
    assert text.percent(0.946) == "95%" and text.rain_phrase(0.946) == "hampir pasti hujan"
    assert text.percent(0.044) == "4%" and text.rain_phrase(0.044) == "sangat mungkin tidak hujan"


def test_numbers_and_times_use_indonesian_formats():
    assert text.num(32.5) == "33" and text.num(31.5) == "32", "setengah dibulatkan ke atas, bukan ke genap"
    assert text.num(0.834, 2) == "0,83" and text.num(0.1088, 3) == "0,109" and text.num(-0.04, 1) == "0,0"
    assert text.temp_range(24.6, 32.46) == "25–33 °C", "dibulatkan dari nilai satu desimal yang dikirim di payload"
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
    assert s["text"] == ("Hari ini di Semarang hampir pasti hujan (98%), paling mungkin pukul 18.00–21.00 WIB; suhu 24–33 °C. "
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
    assert daily[0]["text"] == "Hampir pasti hujan." and daily[1]["text"] == "Bisa hujan, bisa tidak."
    assert daily[2]["text"] == "Sangat mungkin tidak hujan."
    assert not any(re.search(r"\d", d["text"]) for d in daily[:3])
    # Hari terakhir baru terisi sampai tengah hari: sebabnya disebut, peluang tidak dikarang.
    assert daily[3]["rain_prob"] is None and daily[3]["confidence_label"] is None
    assert daily[3]["text"] == "Peluang hujan belum tersedia: prakiraan untuk hari itu baru sampai pukul 12.00 WIB."


def test_derived_forecast_borrows_and_never_says_almost_certain():
    data = forecast_data(PATI, PLAN_DERIVED, _live(_verified().borrowed()), NOW)
    s, loc = data["summary"], data["location"]
    assert s["text"].startswith("Hari ini di Pati sangat mungkin hujan (98%)")
    assert s["text"].endswith("2 dari 2 model memprakirakan hujan (≥ 1 mm).")
    assert "Bobot" not in s["text"] and "titik" not in s["text"]
    assert data["daily"][0]["text"] == "Sangat mungkin hujan." and data["daily"][2]["text"] == "Lebih mungkin tidak hujan."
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
    assert s["text"] == ("Hari ini di Rembang sangat mungkin hujan (98%), paling mungkin pukul 18.00–21.00 WIB; suhu 24–33 °C. "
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
    assert chips["Periode"] == "Sel 17.00 – Rab 00.00 WIB"
    assert chips["Prakiraan Sel, 22 Des"].startswith("hujan 98%, 24–33 °C, keyakinan ")
    assert chips["Prakiraan Sel, 22 Des"].endswith(" (eksperimental)")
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
    assert "keyakinan" not in chips["Prakiraan Sel, 22 Des"] and "Periode" in chips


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
