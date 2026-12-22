"""Satu siklus build() utuh di atas koneksi tiruan: hasil pemeriksaan umur harus benar-benar sampai ke semua payload."""
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from clout import cli, pipeline, store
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

    def __init__(self, filled: bool = True, ages: dict[str, float] | None = None):
        self.filled, self.ages, self.queries, self.rows = filled, ages or {}, [], []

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
            return [("semarang", 1)]
        if "EXISTS" in sql:
            return [(self.filled,)]
        if "min(valid_at)" in sql:
            return [(NOW - 40 * 24 * H if self.filled else None,)]
        if not self.filled:
            return []
        if "FROM forecast_runs" in sql:
            return [(c, NOW - self.ages.get(c, 9) * H, False) for c in CODES]
        if "FROM source_status" in sql:
            return [("bmkg_alerts", "Peringatan dini BMKG", "official", NOW, NOW, None, 0),
                    *((c, f"Model {c.upper()}", "model", NOW, NOW, None, 0) for c in CODES)]
        if "SELECT DISTINCT ON (source_id, valid_at)" in sql or "AND lead_bucket = %s ORDER BY source_id" in sql:
            first, last = args[2], min(args[3], NOW.replace(minute=0) + 62 * H)
            hours = int((last - first) / H)
            return [(IDS[c], at, 28.0 + self.wave(at) + 0.3 * (i + 1), 2.0 if i < 3 and self.wet(at) else 0.0, 80.0, 5.0, 300.0, 50.0, 0)
                    for i, c in enumerate(CODES) for at in (first + (k + 1) * H for k in range(hours))]
        if "observed_at, t, rain, raw_wx FROM observations" in sql:
            hours = int((min(args[2], NOW) - args[1]) / H)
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
        monkeypatch.setattr(pipeline, "write_payload", lambda conn, data_dir, env: payloads.__setitem__(env["kind"], env))
        return pipeline.build(db, settings, NOW), payloads
    return run


def test_all_fresh_models_share_the_blend(built):
    result, payloads = built(FakeDb())
    assert result["errors"] == {} and result["forecasts"] == 1 and result["payloads"] == 9 == len(payloads)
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
    (_, header_args), (sql, args) = [q for q in db.queries if "FROM alerts" in q[0]]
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
