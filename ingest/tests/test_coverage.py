"""Jangkauan observasi: tingkat ditentukan jarak, dan sumber parameter selalu punya verifikasi di belakangnya."""
from types import SimpleNamespace

import numpy as np
import pytest
from clout import blending
from clout.config import Location, Station, settings
from clout.coverage import DERIVED, NONE, OBSERVED, Plan, classify, resolve, resolve_settings
from clout.pipeline import choose_params

KM_PER_DEG = 111.195        # satu derajat lintang pada bola berjari-jari 6371 km


def _station(icao: str, km_north: float = 0.0, lon: float = 0.0, **kw) -> Station:
    return Station(icao, f"Stasiun {icao}", km_north / KM_PER_DEG, lon, **kw)


def _loc(code: str, km_north: float, lon: float = 0.0, **kw) -> Location:
    return Location(code, code.title(), "Uji", km_north / KM_PER_DEG, lon, **kw)


def _resolve(locations, stations):
    return resolve(locations, stations, observed_km=25, derived_km=100)


@pytest.mark.parametrize("distance,expected", [
    (0.0, OBSERVED), (25.0, OBSERVED), (25.1, DERIVED), (100.0, DERIVED), (100.1, NONE), (None, NONE),
])
def test_classify_uses_inclusive_radii(distance, expected):
    assert classify(distance, 25, 100) == expected


def test_three_tiers_follow_distance_to_the_nearest_active_station():
    out = _resolve(
        [_loc("dekat", 10, station="AAAA"), _loc("sedang", 60, weights_from="dekat"), _loc("jauh", 111, weights_from="dekat")],
        [_station("AAAA")],
    )
    near, mid, far = out.plans["dekat"], out.plans["sedang"], out.plans["jauh"]
    assert (near.coverage, near.station, near.donor, near.weights_from) == (OBSERVED, "AAAA", "dekat", None)
    assert (mid.coverage, mid.station, mid.donor, mid.weights_from) == (DERIVED, None, "dekat", "dekat")
    assert (far.coverage, far.station, far.donor, far.weights_from) == (NONE, None, None, None)
    assert far.nearest.icao == "AAAA" and far.distance_km == pytest.approx(111, abs=0.5)
    assert [s.icao for s in out.stations] == ["AAAA"]


def test_location_near_a_station_is_observed_even_without_a_configured_station():
    plan = _resolve([_loc("dekat", 5)], [_station("AAAA")]).plans["dekat"]
    assert (plan.coverage, plan.station, plan.donor) == (OBSERVED, "AAAA", "dekat")


def test_configured_station_loses_to_a_nearer_one():
    out = _resolve([_loc("kota", 5, station="BBBB"), _loc("lain", 300, station="BBBB")], [_station("AAAA"), _station("BBBB", 300)])
    assert out.plans["kota"].station == "AAAA" and out.plans["kota"].coverage == OBSERVED


def test_own_station_beyond_the_observed_radius_is_derived_and_verified_against_that_station():
    plan = _resolve([_loc("desa", 40, station="AAAA")], [_station("AAAA")]).plans["desa"]
    # Stasiun 40 km jauhnya tidak mewakili lokasi: bobot boleh disetel terhadapnya, koreksi bias tidak.
    assert (plan.coverage, plan.station, plan.donor, plan.weights_from) == (DERIVED, "AAAA", "desa", None)

    fitted = blending.equal_params(["a", "b"])
    fitted.basis, fitted.bias = "verified", np.ones((2, 24))
    basis, p1, _ = choose_params(plan, {1: SimpleNamespace(params=fitted), 2: SimpleNamespace(params=fitted)}, ["a", "b"])
    assert basis == "borrowed" and p1.basis == "borrowed" and np.allclose(p1.bias, 0)


def test_own_station_beyond_the_observed_radius_borrows_from_the_location_at_that_station():
    out = _resolve([_loc("bandara", 2, station="AAAA"), _loc("desa", 40, station="AAAA")], [_station("AAAA")])
    plan = out.plans["desa"]
    assert (plan.coverage, plan.station, plan.donor, plan.weights_from) == (DERIVED, None, "bandara", "bandara")


def test_weights_from_must_belong_to_the_nearest_station():
    stations = [_station("AAAA"), _station("BBBB", 300)]
    locations = [_loc("a", 1, station="AAAA"), _loc("b", 301, station="BBBB"), _loc("tengah", 60, weights_from="b")]
    plan = _resolve(locations, stations).plans["tengah"]
    assert plan.nearest.icao == "AAAA" and plan.donor == "a" and plan.weights_from == "a"


def test_weights_from_picks_between_locations_of_the_same_station_and_defaults_to_the_closest():
    stations = [_station("AAAA")]
    base = [_loc("bandara", 1), _loc("kota", 20)]
    assert _resolve([*base, _loc("desa", 60, weights_from="kota")], stations).plans["desa"].donor == "kota"
    assert _resolve([*base, _loc("desa", 60)], stations).plans["desa"].donor == "bandara"
    assert _resolve([*base, _loc("desa", 60, weights_from="tidak-ada")], stations).plans["desa"].donor == "bandara"


def test_inactive_and_unusable_stations_do_not_count():
    silent = _station("MATI", 50, active=False)
    assert _resolve([_loc("desa", 55)], [silent]).plans["desa"] == Plan(NONE, None, None, None, None)
    # Stasiun aktif tanpa lokasi yang bisa diverifikasi terhadapnya tidak memberi apa pun untuk dipinjam.
    out = _resolve([_loc("desa", 60)], [_station("AAAA")])
    assert out.plans["desa"].coverage == NONE and out.stations == ()
    # Setelah stasiun kosong dibuang, stasiun berikutnya yang terdekat yang menentukan tingkatnya.
    out = _resolve([_loc("bandara", 141, station="BBBB"), _loc("desa", 60)], [_station("AAAA"), _station("BBBB", 140)])
    assert [s.icao for s in out.stations] == ["BBBB"]
    assert (out.plans["desa"].coverage, out.plans["desa"].donor) == (DERIVED, "bandara")


def test_choose_params_per_tier():
    fitted = blending.equal_params(["a"])
    fitted.basis, fitted.bias = "verified", np.ones((1, 24))
    untrained = blending.equal_params(["a"])
    verif = {1: SimpleNamespace(params=fitted), 2: SimpleNamespace(params=untrained)}
    station = _station("AAAA")

    basis, p1, p2 = choose_params(Plan(OBSERVED, station, 3.0, "AAAA", "x"), verif, ["a"])
    assert basis == "verified" and p1 is fitted and p2 is untrained
    basis, p1, p2 = choose_params(Plan(DERIVED, station, 60.0, None, "x"), verif, ["a"])
    assert basis == "borrowed" and p1.basis == "borrowed" and np.allclose(p1.bias, 0)
    assert p2.basis == "equal", "parameter yang belum tersetel tidak boleh berlabel pinjaman"
    for plan, v in ((Plan(NONE, station, 111.0, None, None), verif), (Plan(OBSERVED, station, 3.0, "AAAA", "x"), None)):
        basis, p1, p2 = choose_params(plan, v, ["a"])
        assert basis == "none" and p1.basis == p2.basis == "equal" and np.allclose(p1.w_t, 1.0)


def test_repository_config_tiers():
    cfg = settings()
    assert (cfg.observed_radius_km, cfg.derived_radius_km) == (25, 100)
    out = resolve_settings(cfg)
    tiers = {code: plan.coverage for code, plan in out.plans.items()}
    assert {c for c, t in tiers.items() if t == OBSERVED} == {"keputih", "semarang", "kulonprogo", "banyuwangi"}
    assert {c for c, t in tiers.items() if t == DERIVED} == {"malang", "solo", "pati", "juwana"}
    assert {c for c, t in tiers.items() if t == NONE} == {"rembang"}
    assert out.plans["rembang"].nearest.icao == "WAHS" and out.plans["rembang"].distance_km > cfg.derived_radius_km
    assert out.plans["malang"].weights_from == "keputih" and out.plans["pati"].weights_from == "semarang"
    assert {s.icao for s in out.stations} == {"WARR", "WAHS", "WAHI", "WADY"}
