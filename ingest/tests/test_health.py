"""Umur data: prakiraan yang macet harus ketahuan, dan satu model macet tidak boleh merusak gabungan."""
import json
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from clout import blending, freshness, ingest
from clout import blendmath as bm
from clout.blending import Params
from clout.config import WIB, Location, Source, settings
from clout.dataset import Grid
from clout.freshness import Run, Screen, screen
from clout.http import FetchError
from clout.pipeline import blend_live
from clout.publish import build_health
from clout.records import FcPoint
from clout.sources import openmeteo

NOW = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
H = timedelta(hours=1)
CODES = ("a", "b", "c", "d")
MODELS = tuple(Source(c, "open-meteo", f"Model {c.upper()}", "model") for c in CODES)


def _runs(**age_h) -> dict[str, Run]:
    return {c: Run(NOW - age_h.get(c, 9) * H) for c in CODES}


# --------------------------------------------------------------------------- batas umur prakiraan

def test_frozen_run_is_stale_with_a_plain_reason_but_still_used():
    out = screen(MODELS, _runs(b=30), NOW)
    assert out.reasons == {"b": "prakiraan terakhirnya dibuat 30 jam lalu"} and not out.dropped


@pytest.mark.parametrize("delay_h", [4.2, 6.9])
def test_ordinary_six_hour_cycle_is_never_stale_even_when_one_run_is_skipped(delay_h):
    oldest = 6 + delay_h
    for age in (delay_h, oldest, oldest + 6):
        assert not screen(MODELS, _runs(a=age, b=age, c=age, d=age), NOW).reasons


def test_very_old_model_leaves_the_blend_and_says_so():
    runs = {**_runs(), "b": Run(NOW - 50 * H, estimated=True)}
    out = screen(MODELS, runs, NOW)
    assert out.dropped == {"b"}
    assert out.reasons["b"] == "prakiraan terakhirnya dibuat sekitar 50 jam lalu, jadi tidak ikut gabungan"


def test_models_are_never_all_dropped():
    out = screen(MODELS, _runs(a=60, b=60, c=60, d=60), NOW)
    assert not out.dropped and set(out.reasons) == set(CODES)
    assert not screen(MODELS, _runs(a=60, b=60, c=60), NOW).dropped, "satu model tersisa belum cukup untuk peluang harian"
    assert screen(MODELS, _runs(a=60, b=60), NOW).dropped == {"a", "b"}


def test_limits_can_be_set_per_model():
    slow = Source("a", "x", "Model A", "model", stale_after_h=40)
    assert not screen((slow, *MODELS[1:]), _runs(a=30), NOW).reasons


def test_every_configured_model_reads_a_real_run_time():
    models = {m.code: m for m in settings().models}
    assert models["icon_global"].meta_dir == "dwd_icon_global_native"
    assert all(m.meta_dir and 19 < m.stale_after_h < 30 and m.stale_after_h < m.drop_after_h < 72 for m in models.values())


# --------------------------------------------------------------------------- blend

def _params(bias: float) -> Params:
    """Bias berbeda antara lead 1 dan 2 hari, supaya suhu gabungan menunjukkan parameter mana yang dipakai."""
    w = np.full(4, 0.25)
    return Params("verified", list(CODES), 30, np.full((4, 24), bias), w, np.append(w, 0.0), np.append(w, 0.0),
                  dict(bm.IDENTITY_CAL), dict(bm.IDENTITY_CAL), np.ones(4), 0.7, 0.1, 0.1)


def _grid(age_h: dict[str, float], temp: dict[str, float] | None = None) -> Grid:
    """Kisi live: lead tiap jam dihitung dari umur run; jam di luar 72 jam kosong."""
    today = NOW.astimezone(WIB).date()
    days = [today + timedelta(days=i) for i in range(-2, 4)]
    shape = (4, 6, 24)
    grid = Grid(days, list(CODES), np.empty(shape), np.zeros(shape), {v: np.full(shape, 10.0) for v in ("rh", "ws", "wd", "tcc")},
                np.empty(shape), np.full((6, 8), np.nan), [[None] * 8 for _ in days])
    for m, code in enumerate(CODES):
        lead = (grid.times - NOW.timestamp()) / 3600 + age_h.get(code, 9)
        grid.T[m] = (temp or {}).get(code, 30.0)
        grid.B[m] = np.maximum(lead // 24, 0)
        for a in (grid.T, grid.P, grid.B, *grid.X.values()):
            a[m][lead >= 72] = np.nan
    return grid


def test_one_frozen_model_leaves_the_others_on_day_one_parameters():
    p1, p2, now_ts = _params(0.0), _params(5.0), int(NOW.timestamp())
    normal, frozen = blend_live(_grid({}), p1, p2, now_ts), blend_live(_grid({"b": 40}), p1, p2, now_ts)
    np.testing.assert_allclose(frozen.blend.t, normal.blend.t)
    tomorrow_noon = (3, 11)
    assert _grid({"b": 40}).B[1][tomorrow_noon] == 2 and frozen.blend.t[tomorrow_noon] == 30.0
    # Kalau mayoritas memang sudah berjarak dua hari, parameter dua hari yang dipakai.
    assert blend_live(_grid(dict.fromkeys("abc", 40)), p1, p2, now_ts).blend.t[tomorrow_noon] == 25.0


def test_all_models_frozen_still_yields_a_blend():
    age = dict.fromkeys(CODES, 50)
    runs = screen(MODELS, _runs(**age), NOW)
    live = blend_live(_grid(age), _params(0.0), _params(0.0), int(NOW.timestamp()), runs.dropped)
    assert np.isfinite(live.blend.t[2, 18:]).all() and live.blend.n_models[2, 20] == 4


def test_dropped_model_leaves_every_blend_number_but_stays_visible_for_comparison():
    grid = _grid({"b": 50}, temp={"b": 40.0})
    grid.P[1] = 5.0
    live = blend_live(grid, _params(0.0), _params(0.0), int(NOW.timestamp()), frozenset({"b"}))
    assert live.blend.t[3, 5] == 30.0 and live.blend.n_vote_d[3] == 3 and live.blend.agree_d[3] == 0.0
    assert live.params.w_t.tolist() == pytest.approx([1 / 3, 0, 1 / 3, 1 / 3]) and live.params.w_rd[1] == 0
    assert live.grid is grid and np.nanmax(live.grid.T[1]) == 40.0


def test_dropping_the_only_weighted_model_falls_back_to_equal_weights():
    params = _params(0.0)
    params.w_t = np.array([0.0, 1.0, 0.0, 0.0])
    assert freshness.without(params, frozenset({"b"})).w_t.tolist() == pytest.approx([1 / 3, 0, 1 / 3, 1 / 3])
    assert freshness.without(params, frozenset()) is params
    assert blending.MIN_DAY_MODELS == 2


# --------------------------------------------------------------------------- waktu terbit yang diperkirakan

class FakeFetcher:
    """Open-Meteo tiruan: isi tetap (macet) sampai `bump` diubah; meta hanya ada untuk model di `meta`."""

    def __init__(self, day: datetime, codes: list[str], meta: dict[str, datetime] | None = None):
        self.day, self.codes, self.meta, self.bump = day, codes, meta or {}, 0.0

    @staticmethod
    def value(at: datetime) -> float:
        """Isi hanya bergantung pada jam berlaku, seperti satu run yang terus dikirim ulang."""
        hour = int(at.timestamp()) // 3600
        return 20 + hour % 17 + hour % 5 / 10

    def get(self, url, params=None, **_):
        if "meta.json" in url:
            code = url.split("/data/")[1].split("/")[0]
            if code not in self.meta:
                raise FetchError("HTTP 404 dari api.open-meteo.com", 404)
            init = int(self.meta[code].timestamp())
            return json.dumps({"last_run_initialisation_time": init, "last_run_availability_time": init + 5 * 3600}).encode()
        times = [self.day + i * H for i in range(96)]
        hourly = {"time": [t.strftime("%Y-%m-%dT%H:%M") for t in times]}
        for var in openmeteo.VARS:
            for code in self.codes:
                hourly[f"{var}_{code}"] = [round(self.value(t) + self.bump, 1) for t in times]
        return json.dumps({"hourly": hourly}).encode()


class MemoryStore:
    """Pengganti clout.store: run terakhir per model, nilai dibulatkan ke 4 byte seperti di DB."""

    def __init__(self):
        self.runs, self.status = {}, {}

    def last_run(self, conn, ids, source, location, since):
        run = self.runs.get(source)
        if run is None:
            return None
        values = {p.valid_at: tuple(float(np.float32(getattr(p, f))) for f in openmeteo.VALUE_FIELDS) for p in run.points}
        return run.issued_at, run.issued_est, values

    def save_run(self, conn, ids, run):
        self.runs[run.source] = run
        return "saved"

    def mark_status(self, conn, key, label, role, at, error=None):
        self.status[key] = error


def _cycle(monkeypatch, tmp_path: Path, db: MemoryStore, fetcher: FakeFetcher, models: list[Source], now: datetime) -> dict:
    monkeypatch.setattr(ingest, "store", db)
    cfg = SimpleNamespace(models=models, locations=[Location("x", "X", "Y", -7.0, 112.0)], data_dir=tmp_path)
    conn = SimpleNamespace(commit=lambda: None, rollback=lambda: None)
    return ingest.ingest_models(conn, cfg, None, fetcher, now)


def test_identical_values_keep_their_issue_time_until_the_model_is_called_stale(monkeypatch, tmp_path):
    icon = [Source("icon", "open-meteo", "ICON", "model", meta_dir="icon")]
    db, fetcher = MemoryStore(), FakeFetcher(datetime(2026, 12, 22, tzinfo=UTC), ["icon"])
    first = _cycle(monkeypatch, tmp_path, db, fetcher, icon, NOW)
    issued = db.runs["icon"].issued_at
    assert issued == datetime(2026, 12, 22, 0, tzinfo=UTC) and db.runs["icon"].issued_est and not first["problems"]
    for hours in range(1, 31):
        out = _cycle(monkeypatch, tmp_path, db, fetcher, icon, NOW + hours * H)
        assert db.runs["icon"].issued_at == issued, f"isi yang sama dicap run baru setelah {hours} jam"
        assert bool(out["problems"]) == (10 + hours > 24)
    assert out["problems"] == {"ICON": "prakiraan terakhirnya dibuat sekitar 40 jam lalu"}
    assert out["usable"] == ["icon"] and db.status["icon"] is None, "pengambilannya sendiri berhasil"
    fetcher.bump = 0.1
    _cycle(monkeypatch, tmp_path, db, fetcher, icon, NOW + 31 * H)
    assert db.runs["icon"].issued_at == datetime(2026, 12, 23, 12, tzinfo=UTC), "isi baru boleh memakai perkiraan baru"


@pytest.mark.parametrize("meta_until", [0, 100])
def test_a_long_freeze_never_turns_into_a_new_run(monkeypatch, tmp_path, meta_until):
    """Tujuh hari macet; berkas meta tidak terjangkau sejak awal, atau baru hilang setelah 100 jam."""
    icon = [Source("icon", "open-meteo", "ICON", "model", meta_dir="icon")]
    issued = datetime(2026, 12, 22, 0, tzinfo=UTC)
    db, fetcher = MemoryStore(), FakeFetcher(NOW, ["icon"])
    for hours in range(170):
        now = NOW + hours * H
        fetcher.day = now.replace(hour=0)                       # jendela empat hari Open-Meteo ikut tanggal UTC
        fetcher.meta = {"icon": issued} if hours < meta_until else {}
        out = _cycle(monkeypatch, tmp_path, db, fetcher, icon, now)
        run = db.runs["icon"]
        assert run.issued_at == issued, f"isi yang sama dicap run baru setelah {hours} jam"
        assert db.status["icon"] is None and bool(out["problems"]) == (10 + hours > 24)
        assert "tidak ada data" not in str(out["problems"])
    fetcher.bump = 0.1
    _cycle(monkeypatch, tmp_path, db, fetcher, icon, now + H)
    assert now - db.runs["icon"].issued_at < 12 * H, "model yang pulih langsung dikenali"
    assert max(p.valid_at for p in db.runs["icon"].points) < db.runs["icon"].issued_at + 72 * H


def test_a_run_is_stored_up_to_72_hours_even_when_it_is_published_late():
    issued = datetime(2026, 12, 22, 0, tzinfo=UTC)
    for delay in (4.2, 6.9, 12.2):
        assert openmeteo._last_hour(issued, issued + delay * H) == issued + 72 * H


def test_real_run_time_is_used_and_an_unreachable_meta_file_falls_back(monkeypatch, tmp_path):
    icon = [Source("icon", "open-meteo", "ICON", "model", meta_dir="icon")]
    init = datetime(2026, 12, 22, 6, tzinfo=UTC)
    db, fetcher = MemoryStore(), FakeFetcher(datetime(2026, 12, 22, tzinfo=UTC), ["icon"], {"icon": init})
    now = datetime(2026, 12, 22, 10, 15, tzinfo=UTC)
    _cycle(monkeypatch, tmp_path, db, fetcher, icon, now)
    assert (db.runs["icon"].issued_at, db.runs["icon"].issued_est) == (init, False)
    fetcher.meta.clear()
    _cycle(monkeypatch, tmp_path, db, fetcher, icon, now + H / 4)     # perkiraan 00 UTC, tetapi isinya masih run 06 UTC
    assert (db.runs["icon"].issued_at, db.runs["icon"].issued_est) == (init, False)
    fetcher.bump = 0.1
    _cycle(monkeypatch, tmp_path, db, fetcher, icon, now + H / 2)
    assert (db.runs["icon"].issued_at, db.runs["icon"].issued_est) == (init, True), "tidak mundur ke sebelum run tersimpan"
    fresh = MemoryStore()
    _cycle(monkeypatch, tmp_path, fresh, fetcher, icon, now)
    assert (fresh.runs["icon"].issued_at, fresh.runs["icon"].issued_est) == (datetime(2026, 12, 22, 0, tzinfo=UTC), True)


def test_value_comparison_tolerates_storage_precision_only():
    points = [FcPoint(NOW + i * H, t=28.1, rh=80.0, precip=0.1, ws=9.7, wd=300.0, tcc=None) for i in range(24)]
    stored = {p.valid_at: tuple(None if (v := getattr(p, f)) is None else float(np.float32(v)) for f in openmeteo.VALUE_FIELDS) for p in points}
    assert openmeteo.same_values(points, stored)
    points[20].precip = 0.2
    assert not openmeteo.same_values(points, stored)
    points[20].precip = None
    assert not openmeteo.same_values(points, stored)


def test_short_overlap_with_the_stored_run_is_not_read_as_new_content():
    points = [FcPoint(NOW + i * H, t=28.0 + i / 10, rh=80.0, precip=0.1, ws=9.7, wd=300.0, tcc=50.0) for i in range(24)]
    stored = {p.valid_at: tuple(getattr(p, f) for f in openmeteo.VALUE_FIELDS) for p in points[:3]}
    assert openmeteo.same_values(points, stored)
    points[1].t += 0.2
    assert not openmeteo.same_values(points, stored)
    assert not openmeteo.same_values(points[5:], stored), "tanpa jam bersama tidak ada yang bisa dicocokkan"


# --------------------------------------------------------------------------- status sumber

def _health(rows: list[tuple], models: Screen | None = None) -> dict:
    cur = SimpleNamespace(execute=lambda *_: None, fetchall=lambda: list(rows))
    conn = SimpleNamespace(cursor=lambda: nullcontext(cur))
    return build_health(conn, NOW, True, None, models)


def _row(key: str, role: str, hours_ago: float, failures: int = 0, error: str | None = None) -> tuple:
    return key, key.upper(), role, NOW - hours_ago * H, NOW - hours_ago * H, error, failures


ALERTS_OK = _row("bmkg_alerts", "official", 0.1)


def test_source_is_ok_only_while_its_last_success_is_recent():
    rows = [ALERTS_OK, _row("bmkg", "official", 1.2), _row("a", "model", 0.1), _row("b", "model", 5), _row("c", "model", 0.1),
            _row("metar:WARR", "observation", 13)]
    out = _health(rows)
    state = {s["id"]: (s["state"], s["detail"]) for s in out["sources"]}
    assert state["a"] == ("ok", None) and state["bmkg"] == ("ok", None)
    assert state["b"] == ("stale", "pengambilan terakhir yang berhasil 5 jam lalu")
    assert state["metar:WARR"][0] == "error"
    assert out["state"] == "degraded"


def test_alert_feed_has_a_shorter_limit_and_is_never_silently_missing():
    models = [_row("a", "model", 0.1), _row("b", "model", 0.1)]
    late = _health([_row("bmkg_alerts", "official", 1.8), *models])["sources"][0]
    assert late["state"] == "stale" and late["last_success_at"] == int((NOW - 1.8 * H).timestamp())
    assert late["detail"] == "pengambilan terakhir yang berhasil 108 menit lalu"
    missing = _health(models)
    entry = next(s for s in missing["sources"] if s["id"] == "bmkg_alerts")
    assert (entry["state"], entry["last_success_at"]) == ("error", None) and missing["state"] == "degraded"


def test_frozen_models_show_in_health_even_though_fetching_succeeds():
    rows = [ALERTS_OK, *(_row(c, "model", 0.1) for c in CODES)]
    one = _health(rows, screen(MODELS, _runs(b=30), NOW))
    entry = next(s for s in one["sources"] if s["id"] == "b")
    assert entry["state"] == "stale" and "30 jam lalu" in entry["detail"] and entry["last_success_at"] is not None
    assert one["state"] == "degraded"
    assert _health(rows, screen(MODELS, _runs(**dict.fromkeys(CODES, 30)), NOW))["state"] == "stale"
    assert _health(rows, screen(MODELS, _runs(), NOW))["state"] == "ok"


@pytest.mark.parametrize("row,detail", [
    (_row("b", "model", 5, failures=5, error="HTTP 503"), "HTTP 503"),
    (_row("b", "model", 5), "pengambilan terakhir yang berhasil 5 jam lalu"),
])
def test_fetch_error_does_not_hide_that_the_model_left_the_blend(row, detail):
    out = _health([ALERTS_OK, row, *(_row(c, "model", 0.1) for c in "acd")], screen(MODELS, _runs(b=50), NOW))
    entry = next(s for s in out["sources"] if s["id"] == "b")
    assert (entry["state"], entry["detail"]) == ("stale", f"{detail}; prakiraan terakhirnya dibuat 50 jam lalu, jadi tidak ikut gabungan")
