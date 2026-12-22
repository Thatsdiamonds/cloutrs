"""Pemuatan kisi: satu aturan untuk entri BMKG per blok, dan hujan stasiun dihitung dari kode cuaca mentah."""
import itertools
from datetime import UTC, date, datetime, timedelta

import numpy as np
import pytest
from clout.config import WIB
from clout.dataset import OfficialEntry, load_forecast, load_truth, reduce_official
from clout.pipeline import _load_obs, _official_series, observed_now_data

DAY = date(2026, 12, 23)
FIRST = datetime(2026, 12, 23, tzinfo=WIB)
OLD, NEW = datetime(2026, 12, 22, 0, tzinfo=UTC), datetime(2026, 12, 22, 12, tzinfo=UTC)
BMKG = 9


def wib(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 23, hour, minute, tzinfo=WIB)


# Entri BMKG Keputih untuk 23 Des yang tersimpan pada 22 Des malam: (jam WIB, terbitan, hujan, deskripsi).
STORED = [
    (12, NEW, 1, "Hujan Ringan"), (13, NEW, 1, "Hujan Ringan"), (13, OLD, 0, "Berawan"), (14, OLD, 0, "Cerah Berawan"),
    (15, NEW, 1, "Hujan Ringan"), (16, NEW, 1, "Hujan Ringan"), (16, OLD, 0, "Cerah Berawan"), (17, OLD, 0, "Berawan"),
]


def entries(rows=STORED) -> list[OfficialEntry]:
    return [OfficialEntry(wib(h), issued, rain, wx) for h, issued, rain, wx in rows]


class FakeConn:
    """Koneksi tiruan: menjawab dari baris di memori, dengan penyaringan bucket seperti kueri aslinya."""

    def __init__(self, official=(), observations=()):
        self.official, self.observations, self.rows, self.queries = list(official), list(observations), [], []

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, args=()):
        self.queries.append(sql)
        if "FROM observations" in sql:
            self.rows = [(at, t, rain, raw, 80.0, 5.0, 300.0) if "rh" in sql else (at, t, rain, raw) for at, t, rain, raw in self.observations]
        elif BMKG in args:
            bucket = args[-1] if "lead_bucket" in sql else None
            self.rows = []
            for e in self.official:
                lead = int((e.valid_at - e.issued_at).total_seconds() // 3600)
                if bucket is None or lead // 24 == bucket:
                    self.rows.append((e.valid_at.astimezone(UTC), lead, e.rain, e.wx, 28.0, 80.0, None, 10.0, 300.0, 90.0))
        else:
            self.rows = []

    def __iter__(self):
        return iter(self.rows)

    def fetchall(self):
        return self.rows


# --------------------------------------------------------------------------- entri BMKG per blok

def test_newest_issue_wins_over_a_later_hour_of_an_older_issue():
    picked = reduce_official(entries(), FIRST, 1)
    noon, afternoon = picked[(0, 4)], picked[(0, 5)]
    assert (noon.rain, noon.wx, noon.issued_at, noon.valid_at) == (1, "Hujan Ringan", NEW, wib(13))
    assert (afternoon.rain, afternoon.wx, afternoon.valid_at) == (1, "Hujan Ringan", wib(16))


def test_row_order_never_changes_the_choice():
    first_block = entries(STORED[:4])
    results = {reduce_official(order, FIRST, 1)[(0, 4)].valid_at for order in itertools.permutations(first_block)}
    assert results == {wib(13)}


@pytest.mark.parametrize("hours,chosen", [((12, 13, 14), 13), ((12, 14), 14), ((12,), 12), ((14, 13), 13)])
def test_choice_within_one_issue_is_the_hour_nearest_the_middle_of_the_station_reports(hours, chosen):
    # Entri dari beberapa pengambilan terbitan yang sama setara; yang menentukan hanya jamnya, bukan jumlah yang hujan.
    rows = [(h, NEW, int(h != 13), f"jam {h}") for h in hours]
    assert reduce_official(entries(rows), FIRST, 1)[(0, 4)].wx == f"jam {chosen}"


def test_older_issue_is_used_only_where_the_newest_has_no_entry():
    picked = reduce_official(entries([(9, NEW, 0, "Cerah"), (14, OLD, 1, "Hujan Ringan")]), FIRST, 1)
    assert picked[(0, 3)].issued_at == NEW and picked[(0, 4)].issued_at == OLD


def test_entries_outside_the_grid_are_ignored():
    outside = [OfficialEntry(FIRST - timedelta(hours=1), OLD, 1), OfficialEntry(FIRST + timedelta(days=1), OLD, 1)]
    assert reduce_official(outside, FIRST, 1) == {}


def test_live_and_verification_grids_agree_on_the_same_entries():
    one_bucket = [e for e in entries() if e.issued_at == NEW]       # semuanya berjarak < 24 jam dari terbitannya
    for official in (one_bucket, one_bucket[::-1]):
        live = load_forecast(FakeConn(official), 1, {"a": 1}, [DAY], None, BMKG)
        verif = load_forecast(FakeConn(official), 1, {"a": 1}, [DAY], 0, BMKG)
        assert np.array_equal(live.cat3, verif.cat3, equal_nan=True) and live.wx3 == verif.wx3
        assert live.official == verif.official


def test_grid_text_category_and_comparison_series_come_from_the_same_entry():
    conn = FakeConn(entries())
    grid = load_forecast(conn, 1, {"a": 1}, [DAY], None, BMKG)
    assert grid.cat3[0, 4] == 1 and grid.wx3[0][4] == "Hujan Ringan"
    assert grid.cat3[0, 5] == 1 and np.isnan(grid.cat3[0, 3]) and grid.wx3[0][3] is None
    assert all("ORDER BY" in sql for sql in conn.queries)
    axis = grid.times.ravel()
    series = _official_series(grid, axis)
    shown = {datetime.fromtimestamp(int(t), WIB).hour: r for t, r in zip(axis, series["rain"]) if r is not None}
    assert shown == {13: 1, 16: 1}, "satu entri per blok; entri terbitan lama tidak ikut tampil"
    assert series["issued_at"] == int(NEW.timestamp()) and [t for t in series["t"] if t is not None] == [28.0, 28.0]


def test_comparison_series_is_absent_without_official_entries():
    grid = load_forecast(FakeConn(), 1, {"a": 1}, [DAY], None, BMKG)
    assert grid.official == {} and _official_series(grid, grid.times.ravel()) is None


# --------------------------------------------------------------------------- hujan menurut stasiun

def _reports(codes: dict[int, str]) -> list[tuple]:
    """Laporan tiap 30 menit selama sehari. Baris lama: kolom `rain` masih menghitung TS sebagai hujan."""
    out = []
    for i in range(48):
        raw = codes.get(i // 2)
        out.append((wib(i // 2, 30 * (i % 2)), 27.0, int(bool(raw) and not raw.startswith("VC")), raw))
    return out


def test_stored_rows_with_thunder_alone_load_as_dry():
    truth = load_truth(FakeConn(observations=_reports({13: "TS", 16: "VCTS"})), "WARR", [DAY])
    assert truth.Od[0] == 0 and not truth.O3.any()


def test_stored_rows_with_rain_or_drizzle_load_as_rain():
    truth = load_truth(FakeConn(observations=_reports({7: "-DZ", 13: "TS", 16: "-TSRA"})), "WARR", [DAY])
    assert truth.Od[0] == 1 and list(truth.O3[0]) == [0, 0, 1, 0, 0, 1, 0, 0]


def test_a_day_without_any_weather_code_is_dry_not_missing():
    truth = load_truth(FakeConn(observations=_reports({})), "WADY", [DAY])
    assert truth.Od[0] == 0 and np.isfinite(truth.O3).all()


def test_latest_report_and_comparison_strip_use_the_same_definition():
    rows = _load_obs(FakeConn(observations=[(wib(13), 27.0, 1, "TS"), (wib(13, 30), 26.0, 1, "-RA"), (wib(14), 26.0, None, None)]), "WARR", 0, 1)
    assert [r[2] for r in rows] == [0, 1, None]
    now = int(wib(13, 10).timestamp())
    assert observed_now_data(rows, "WARR", now)["rain"] == 0
