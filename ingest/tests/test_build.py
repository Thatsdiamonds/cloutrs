"""Satu siklus build() utuh di atas koneksi tiruan: hasil pemeriksaan umur harus benar-benar sampai ke semua payload."""
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from clout import analysis, cli, pipeline, store
from clout.config import WIB, Location, Settings, Source, Station
from clout.db import Ids

NOW = datetime(2026, 12, 22, 10, 10, tzinfo=UTC)
H = timedelta(hours=1)
CODES = ("a", "b", "c", "d")
SOURCES = (*(Source(c, "uji", f"Model {c.upper()}", "model") for c in CODES), Source("bmkg", "bmkg", "BMKG", "official"),
           Source("blend", "clout", "Gabungan Clout", "blend"), Source("ens_mean", "clout", "Rata-rata model", "baseline"),
           Source("climatology", "clout", "Klimatologi", "baseline"))
SETTINGS = Settings(
    database_url="", data_dir=Path("."), user_agent="", api_host="", api_port=0, cors_origins=(), ai_base_url="", ai_api_key="",
    ai_model="", default_location="semarang", bbox=(108.5, -8.9, 114.7, -5.8), coverage_radius_km=25, observed_radius_km=25,
    derived_radius_km=100, bmkg_url_template="", bmkg_min_interval_s=1.0,
    stations=(Station("WAHS", "Ahmad Yani, Semarang", -6.9708, 110.3739),),
    locations=(Location("semarang", "Semarang", "Jawa Tengah", -6.9708, 110.3739, station="WAHS"),), sources=SOURCES,
)
IDS = {s.code: i for i, s in enumerate(SOURCES, 1)}


class FakeDb:
    """Menjawab kueri build() dari data buatan dan mencatat semua kueri. `filled=False` = database kosong."""

    def __init__(self, filled: bool = True, ages: dict[str, float] | None = None, now: datetime = NOW):
        self.filled, self.ages, self.now, self.queries, self.rows = filled, ages or {}, now, [], []

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def commit(self):
        pass

    def rollback(self):
        pass

    def executemany(self, sql, rows):
        self.queries.append((sql, None))

    def execute(self, sql, args=()):
        self.queries.append((sql, args))
        self.rows = self.answer(sql, args)

    def fetchall(self):
        return list(self.rows)

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def __iter__(self):
        return iter(self.rows)

    def answer(self, sql, args) -> list[tuple]:
        if "FROM sources" in sql:
            return list(IDS.items())
        if "FROM locations" in sql:
            return [("semarang", 1), ("pati", 2), ("rembang", 3)]
        if "EXISTS" in sql:
            return [(self.filled,)]
        if "min(valid_at)" in sql:
            return [(self.now - 40 * 24 * H if self.filled else None,)]
        if not self.filled:
            return []
        if "PARTITION BY r.source_id" in sql:
            return [(c, self.now - 9 * H, False, self.now, 96) for c in CODES]
        if "GROUP BY 1, 2, 3, 4" in sql:
            return [(1, "a", 1, True, 48, self.now - 48 * H, self.now, 48, 0, 48, 0, 0, 0, 0, 48, 24, 0, 0, 0, 0, 0)]
        if "FROM observations GROUP BY station" in sql:
            return [("WAHS", 960, self.now - 960 * H, self.now, 960, 960, 960, 960, 80, 950, 3, 955, 940)]
        if "SELECT source_key, consecutive_failures" in sql:
            return [("a", 0), ("b", 2)]
        if "raw_wx, qnh, gust, vis, sky FROM observations" in sql:
            return [(at, 28.0 + self.wave(at), 80.0, 9.3, 300.0, int(self.wet(at)), "-RA" if self.wet(at) else None,
                     1009.0, None, 4000.0 if self.wet(at) else 10000.0, "SCT015")
                    for at in (self.now.replace(minute=0) - k * H for k in range(960, -1, -1))]
        if "FROM forecast_runs" in sql:
            return [(c, self.now - self.ages.get(c, 9) * H, False) for c in CODES]
        if "FROM source_status" in sql:
            return [("bmkg_alerts", "Peringatan dini BMKG", "official", NOW, NOW, None, 0),
                    *((c, f"Model {c.upper()}", "model", NOW, NOW, None, 0) for c in CODES)]
        if "JOIN observations o" in sql:        # tiap model 0,5 hPa di atas stasiun, 480 jam = 20 hari
            times = [(self.now.replace(minute=0) - k * H).timestamp() for k in range(480)]
            return [(IDS[c], 1, times, [1009.5] * 480, [1009.0] * 480, [None] * 480, [10000.0] * 480) for c in CODES]
        if "SELECT DISTINCT ON (source_id, valid_at)" in sql and "pmsl" in sql:     # model d tanpa hembusan dan CAPE
            hours = int((min(args[3], self.now.replace(minute=0) + 62 * H) - args[2]) / H)
            return [(IDS[c], args[2] + (k + 1) * H, 1009.0 + i, None if c == "d" else 20.0 + i, 24140.0 if c == "a" else None,
                     None if c == "d" else 1000.0 * i, 10, 20, None) for i, c in enumerate(CODES) for k in range(hours)]
        if "SELECT DISTINCT ON (source_id, valid_at)" in sql or "AND lead_bucket = %s ORDER BY source_id" in sql:
            first, last = args[2], min(args[3], self.now.replace(minute=0) + 62 * H)
            hours = int((last - first) / H)
            return [(IDS[c], at, 28.0 + self.wave(at) + 0.3 * (i + 1), 2.0 if i < 3 and self.wet(at) else 0.0, 80.0, 5.0, 300.0, 50.0, 0)
                    for i, c in enumerate(CODES) for at in (first + (k + 1) * H for k in range(hours))]
        if "observed_at, t, rain, raw_wx FROM observations" in sql:
            hours = int((min(args[2], self.now) - args[1]) / H)
            return [(at, 28.0 + self.wave(at), int(self.wet(at)), "-RA" if self.wet(at) else None) for at in (args[1] + k * H for k in range(hours))]
        return []

    @staticmethod
    def wave(at: datetime) -> float:
        return 3 * float(np.sin((at.astimezone(WIB).hour - 8) / 24 * 2 * np.pi))

    @staticmethod
    def wet(at: datetime) -> bool:
        local = at.astimezone(WIB)
        return local.day % 2 == 0 and 13 <= local.hour < 17


@pytest.fixture
def built(monkeypatch):
    def run(db: FakeDb, settings: Settings = SETTINGS):
        payloads = {}
        monkeypatch.setattr(pipeline, "write_payload", lambda conn, data_dir, env: payloads.__setitem__(env["kind"] if env["key"] in ("", "semarang") else f"{env['kind']}:{env['key']}", env))
        return pipeline.build(db, settings, db.now), payloads
    return run


def test_all_fresh_models_share_the_blend(built):
    result, payloads = built(FakeDb())
    assert result["errors"] == {} and result["forecasts"] == 1 and result["payloads"] == 10 == len(payloads)
    assert payloads["forecast"]["health"]["state"] == "ok"
    assert set(payloads["forecast"]["data"]["weights"]["t"]) == set(CODES) and payloads["forecast"]["data"]["weights"]["basis"] == "verified"
    assert payloads["forecast"]["data"]["summary"]["text"].startswith("Sisa hari ini di Semarang")


def test_model_that_is_too_old_is_out_of_every_payload_that_mentions_the_blend(built):
    _, payloads = built(FakeDb(ages={"b": 50}))
    for env in payloads.values():
        entry = next(s for s in env["health"]["sources"] if s["id"] == "b")
        assert (entry["state"], entry["detail"]) == ("stale", "prakiraan terakhirnya dibuat 50 jam lalu, jadi tidak ikut gabungan")
        assert env["health"]["state"] == "degraded"
    forecast = payloads["forecast"]["data"]
    assert set(forecast["weights"]["t"]) == {"a", "c", "d"} and "b" not in forecast["weights"]["rain"]
    assert "b" not in forecast["summary"]["sources"] and "dari 3 model" in forecast["summary"]["text"]
    assert max(forecast["hourly"]["n_models"]) == 3
    assert {s["id"]: s["in_blend"] for s in payloads["compare"]["data"]["series"] if s["role"] == "model"} == {"a": True, "b": False, "c": True, "d": True}
    for bucket in payloads["scores"]["data"]["buckets"]:
        rows = {r["id"]: r for r in bucket["rows"]}
        assert rows["b"]["in_blend"] is False and rows["b"]["weight_t"] == rows["b"]["weight_rain"] == 0 and rows["b"]["t_mae"] is not None
        assert sum(rows[c]["weight_t"] for c in CODES) == pytest.approx(1, abs=0.01) and rows["a"]["in_blend"] is True


def test_empty_database_is_a_failed_build(built, monkeypatch):
    result, payloads = built(FakeDb(filled=False))
    assert result["forecasts"] == 0 and result["errors"] == {} and result["health"] == "empty"
    assert payloads["forecast"]["data"]["daily"] == []
    assert cli.failures(build=result)[0] == ["tidak ada payload prakiraan yang terbentuk"]


def test_live_values_never_reach_beyond_the_verified_lead(built):
    db = FakeDb()
    built(db)
    live = [(sql, args) for sql, args in db.queries if "SELECT DISTINCT ON (source_id, valid_at)" in sql]
    assert live and all("lead_h < %s" in sql and args[-1] == 72 for sql, args in live)


def test_alert_queries_read_cancellations_and_alerts_without_an_end(built):
    db = FakeDb()
    built(db)
    (_, header_args), (sql, args), *_ = [q for q in db.queries if "FROM alerts" in q[0]]
    assert header_args == (NOW - 7 * 24 * H, "%references>%")
    assert "(expires IS NULL AND fetched_at > %s) OR expires > %s" in sql and args == (NOW - 7 * 24 * H, NOW)


def test_one_broken_location_does_not_count_as_a_forecast(built, monkeypatch):
    monkeypatch.setattr(pipeline, "live_blend", lambda *_: (_ for _ in ()).throw(ValueError("rusak")))
    result, payloads = built(FakeDb())
    assert result["forecasts"] == 0 and result["errors"] == {"lokasi:semarang": "ValueError: rusak"} and set(payloads) == {"locations", "alerts"}


def test_last_run_is_the_one_fetched_most_recently():
    db = FakeDb()
    db.answer = lambda sql, args: [(7, NOW - 9 * H, True)] if "forecast_runs" in sql else [(NOW, 28.0, 80.0, 0.0, 5.0, 300.0, 50.0)]
    issued, estimated, values = store.last_run(db, Ids({"a": 1}, {"semarang": 1}), "a", "semarang", NOW)
    assert (issued, estimated, values) == (NOW - 9 * H, True, {NOW: (28.0, 80.0, 0.0, 5.0, 300.0, 50.0)})
    (runs, _), (stored, args) = db.queries
    assert "ORDER BY fetched_at DESC LIMIT 1" in runs and "run_id = %s" in stored and args == (1, 1, NOW, 7)


# --------------------------------------------------------------------------- payload analysis

THREE = replace(SETTINGS, locations=(*SETTINGS.locations, Location("pati", "Pati", "Jawa Tengah", -6.7559, 111.0380),
                                     Location("rembang", "Rembang", "Jawa Tengah", -6.7083, 111.3417, adm4="33.17.10.1001")))


def _sizes_match(a: dict) -> None:
    """Semua matriks dan deret sejajar dengan sumbunya."""
    n, m = len(a["hourly"]["times"]), len(a["model_ids"])
    assert len(a["hourly"]["param_lead"]) == n and all(len(col) == n for s in a["hourly"]["stats"].values() for col in s.values())
    for matrix in (a["hourly"]["dew"], a["hourly"]["heat"], *([a["hourly"]["t_corrected"]] if a["hourly"]["t_corrected"] else [])):
        assert len(matrix) == m and all(len(row) == n for row in matrix)
    assert all(len(row) == len(a["daily"]["dates"]) for k in ("hours", "t_min", "precip", "heat_max") for row in a["daily"][k])
    assert all(len(col) == len(a["daily"]["dates"]) for col in a["daily"]["blend"].values())
    assert all(len(row) == len(a["archive"]["dates"]) for lead in a["archive"]["leads"] for k in ("t_min", "t_max", "precip") for row in lead[k])


def test_analysis_agrees_with_the_forecast_and_the_scores(built):
    result, payloads = built(FakeDb())
    assert result["errors"] == {}
    a, forecast = payloads["analysis"]["data"], payloads["forecast"]["data"]
    json.dumps(a, allow_nan=False)
    _sizes_match(a)
    assert a["hourly"]["times"] == payloads["compare"]["data"]["times"] and a["hourly"]["now_index"] == payloads["compare"]["data"]["now_index"]
    shared = set(a["blocks_3h"]["times"])
    assert shared and dict(zip(a["blocks_3h"]["times"], a["blocks_3h"]["rain_prob"])) == {
        t: p for t, p in zip(forecast["blocks_3h"]["times"], forecast["blocks_3h"]["rain_prob"]) if t in shared}
    # model a, b, c, d = gelombang + 0,3; 0,6; 0,9; 1,2 dan kelembapan 80%
    now = a["hourly"]["now_index"]
    st = {k: v[now] for k, v in a["hourly"]["stats"]["t"].items()}
    assert st["n"] == 4 and st["max"] - st["min"] == pytest.approx(0.9, abs=0.11) and st["sd"] == pytest.approx(0.34, abs=0.005)
    assert a["hourly"]["t_corrected"] is not None and a["verification"]["bias_applied"] is True
    v = a["verification"]
    assert v["basis"] == "verified" and [x["lead"] for x in v["leads"]] == ["d0", "d1", "d2"] and [x["lead"] for x in v["evaluation"]] == ["d1", "d2"]
    d1 = v["leads"][1]
    assert d1["bias"][3][0] == pytest.approx(1.2 * 30 / 35, abs=0.01) and d1["bias_n"][3][0] == 30, "bias 1,2 °C disusutkan 30/(30+5)"
    rows = {r["id"]: r for r in payloads["scores"]["data"]["buckets"][1]["rows"]}
    for score in d1["scores"]:
        row = rows[score["id"]]
        assert (score["n_hours"], score["daily"]["n"], score["block"]["n"]) == (row["n_hours"], row["n_days"], row["n_blocks"])
    by_id = {s["id"]: s for s in d1["scores"]}
    assert by_id["d"]["t_rmse"] == 1.2 and by_id["d"]["t_err_q"] == [1.2] * 5
    # model d tidak pernah memprakirakan hujan; 15 dari 30 hari genap turun hujan
    assert (by_id["d"]["daily"]["hits"], by_id["d"]["daily"]["misses"], by_id["d"]["daily"]["correct_negatives"]) == (0, 15, 15)
    assert (by_id["a"]["daily"]["hits"], by_id["a"]["daily"]["false_alarms"], by_id["a"]["bss_daily"]) == (15, 0, 1.0)
    ev = v["evaluation"][0]
    assert len(ev["ids"]) == 7 == len(ev["by_hour"]["mae"]) == len(ev["rolling"]["t_mae"]) and len(ev["tests"]) == 9
    assert ev["by_hour"]["mae"][ev["ids"].index("c")] == [0.9] * 24 == ev["by_hour"]["bias"][ev["ids"].index("c")]
    assert ev["by_hour"]["n"][0][:23] == [ev["n_test"]] * 23 and len(ev["by_day"]["dates"]) == ev["n_test"]
    assert len(ev["rolling"]["dates"]) == max(0, ev["n_test"] - 29) and set(ev["rolling"]["n_days"]) <= {30}
    assert {(r["scope"], r["kind"], r["n_stations"]) for r in v["reliability"]} == {
        ("here", "daily", 1), ("here", "block", 1), ("all", "daily", 1), ("all", "block", 1)}
    assert a["station"]["icao"] == "WAHS" and a["inventory"]["observations"]["rows"] == 960 and a["notes"] == {"verification": None, "station": None}
    assert {s["id"]: s["consecutive_failures"] for s in a["sources"]} == {"a": 0, "b": 2, "c": 0, "d": 0}, "tanpa adm4 tidak ada BMKG"
    assert a["runs"][0]["n_values"] == 96 and a["inventory"]["forecasts"][0]["filled"]["rh"] == 0


def test_analysis_extra_variables_are_shown_but_never_used(built, monkeypatch):
    result, payloads = built(FakeDb(ages={"b": 50}), THREE)
    assert result["errors"] == {}
    a = payloads["analysis"]["data"]
    x, now, days = a["extra"], a["hourly"]["now_index"], a["daily"]["dates"]
    assert [row[now] for row in x["hourly"]["pmsl"]] == [1009.0, 1010.0, 1011.0, 1012.0], "model yang terlalu lama tetap terlihat"
    assert [row[now] for row in x["hourly"]["gust"]] == [20.0, 21.0, 22.0, None] and [row[now] for row in x["hourly"]["cape"]] == [0, 1000, 2000, None]
    assert (x["hourly"]["stats"]["pmsl"]["n"][now], x["hourly"]["stats"]["gust"]["n"][now], x["hourly"]["stats"]["vis"]["n"][now]) == (3, 2, 1)
    n = len(a["hourly"]["times"])
    assert all(len(row) == n for name in analysis.EXTRA_VARS for row in x["hourly"][name]) and "cape" not in x["hourly"]["stats"]
    assert all(len(row) == len(days) for matrix in x["daily"].values() for row in matrix) and x["daily"]["vis_min"][0][0] == 24140
    assert {len(v) for v in x["station"]["recent"].values()} == {len(a["station"]["recent"]["times"])} and x["station"]["recent"]["base_m"][0] == 457
    assert x["check"]["rows"][0] == {"var": "pmsl", "lead": "d1", "id": "a", "n_hours": 480, "n_days": 21, "bias": 0.5, "mae": 0.5,
                                     "n_below": None, "mae_cap": None} and len(x["check"]["rows"]) == 4
    assert a["inventory"]["forecasts"][0]["filled"] | {"pmsl": 48, "gust": 24, "cape": 0} == a["inventory"]["forecasts"][0]["filled"]
    assert a["inventory"]["observations"]["filled"]["gust"] == 3
    for key in ("analysis:pati", "analysis:rembang"):
        other = payloads[key]["data"]["extra"]
        assert other["station"] is other["check"] is None and other["hourly"]["pmsl"][0][now] == 1009.0
    # payload lain sama persis, apa pun isi variabel tambahannya
    monkeypatch.setattr(analysis, "load_extra", lambda *_: (_ for _ in ()).throw(ValueError("rusak")))
    _, without = built(FakeDb(ages={"b": 50}), THREE)
    assert {k: v for k, v in payloads.items() if not k.startswith("analysis")} == without


def test_analysis_of_borrowed_and_unverified_locations(built):
    result, payloads = built(FakeDb(), THREE)
    assert result["errors"] == {}
    home, pati, rembang = (payloads[k]["data"] for k in ("analysis", "analysis:pati", "analysis:rembang"))
    v = pati["verification"]
    assert v["basis"] == "borrowed" and v["bias_applied"] is False and pati["hourly"]["t_corrected"] is None and pati["station"] is None
    assert v["measured_at"] == {"location_id": "semarang", "location_name": "Semarang", "icao": "WAHS", "station_name": "Ahmad Yani, Semarang",
                                "distance_km": pytest.approx(77.1, abs=0.2)}
    assert v["leads"] == home["verification"]["leads"] and v["evaluation"] == home["verification"]["evaluation"]
    assert "belum pernah diukur" in pati["notes"]["verification"] and pati["notes"]["station"] and pati["blocks_3h"]["climatology"] is not None
    assert rembang["verification"] is rembang["station"] is rembang["hourly"]["t_corrected"] is rembang["blocks_3h"]["climatology"] is None
    assert rembang["inventory"]["observations"] is None and set(rembang["daily"]["blend"]["confidence"]) == {None}
    assert "111 km" in rembang["notes"]["verification"] and rembang["sources"][-1]["id"] == "bmkg"
    # bobot rata: peluang terbit = porsi suara, hanya dibatasi 0,02–0,98
    assert rembang["blocks_3h"]["rain_prob"] == [min(max(x, 0.02), 0.98) for x in rembang["blocks_3h"]["raw"]]
    for a in (pati, rembang):
        _sizes_match(a)
        json.dumps(a, allow_nan=False)


@pytest.mark.parametrize("now", [datetime(2026, 12, 22, 16, 59, tzinfo=UTC), datetime(2026, 12, 22, 17, 0, tzinfo=UTC)])
def test_analysis_across_local_midnight(built, now):
    result, payloads = built(FakeDb(now=now))
    a = payloads["analysis"]["data"]
    assert result["errors"] == {}
    _sizes_match(a)
    today = now.astimezone(WIB).date()
    assert a["daily"]["dates"][0] == today.isoformat() and a["hourly"]["times"][a["hourly"]["now_index"]] == int(datetime(2026, 12, 22, 17, tzinfo=UTC).timestamp())
    assert a["archive"]["dates"][-3] == today.isoformat() and a["verification"]["leads"][1]["window_to"] == (today - timedelta(days=1)).isoformat()
    assert a["hourly"]["times"][0] == int(now.replace(minute=0).timestamp()) - 86400 and a["blocks_3h"]["times"][0] <= now.timestamp()


def test_analysis_leaves_out_a_model_that_is_too_old(built):
    a = built(FakeDb(ages={"b": 50}))[1]["analysis"]["data"]
    assert {s["id"]: s["in_blend"] for s in a["sources"]} == {"a": True, "b": False, "c": True, "d": True}
    assert set(a["hourly"]["stats"]["t"]["n"]) <= {0, 3} and max(a["blocks_3h"]["votes_n"]) == 3 == max(a["daily"]["blend"]["votes_n"])
    assert a["verification"]["leads"][1]["weights"]["t"][1] == 0
    assert a["hourly"]["dew"][1][a["hourly"]["now_index"]] is not None, "nilainya sendiri tetap terlihat"


def test_analysis_of_an_empty_database(built):
    a = built(FakeDb(filled=False), THREE)[1]["analysis"]["data"]
    json.dumps(a, allow_nan=False)
    _sizes_match(a)
    assert a["verification"] is None and a["station"] is None and a["daily"]["dates"] == [] and a["blocks_3h"]["times"] == []
    assert a["notes"]["verification"] == "Belum ada data verifikasi untuk Semarang." and a["alert_log"] == {"since": None, "items": [], "unmapped": 0}


def test_analysis_with_too_little_history_makes_no_claims(built):
    db = FakeDb()
    answer = db.answer
    db.answer = lambda sql, args: [(NOW - 6 * 24 * H,)] if "min(valid_at)" in sql else answer(sql, args)
    result, payloads = built(db)
    v = payloads["analysis"]["data"]["verification"]
    assert result["errors"] == {} and v["bias_applied"] is False and payloads["analysis"]["data"]["hourly"]["t_corrected"] is None
    assert v["evaluation"] == [] == v["reliability"] and all(x["tuned"] is False and x["calibration"] is None and x["n_days"] == 5 for x in v["leads"])


def test_a_failing_analysis_never_blocks_the_forecast(built, monkeypatch):
    real = analysis.station_data
    monkeypatch.setattr(analysis, "station_data", lambda *_: (_ for _ in ()).throw(ValueError("rusak")))
    result, payloads = built(FakeDb(), THREE)
    assert result["errors"] == {"analisis:semarang": "ValueError: rusak"} and result["forecasts"] == 3
    assert "analysis" not in payloads and {"forecast", "analysis:pati", "analysis:rembang", "map"} <= set(payloads)
    assert cli.failures(build=result)[0] == []
    monkeypatch.setattr(analysis, "station_data", real)

    monkeypatch.setattr(analysis.backtest, "evaluate", lambda *_: (_ for _ in ()).throw(ValueError("rusak")))
    result, payloads = built(FakeDb(), THREE)
    assert set(result["errors"]) == {"analisis:semarang", "analisis:pati"} and "analysis:rembang" in payloads

    monkeypatch.setattr(analysis, "load_shared", lambda *_: (_ for _ in ()).throw(ValueError("rusak")))
    result, payloads = built(FakeDb(), THREE)
    assert result["errors"] == {"analisis": "ValueError: rusak"} and not any(k.startswith("analysis") for k in payloads)
    assert {"forecast", "forecast:pati", "locations", "alerts", "map"} <= set(payloads)
