"""Uji transfer: parameter satu stasiun diterapkan di stasiun lain dan dibandingkan dengan bobot rata."""
from datetime import UTC, date, datetime, timedelta

import numpy as np
from clout import blending
from clout.dataset import Grid, Truth
from clout.stats import BETTER, TOO_FEW, WORSE
from clout.transfer import FULL, OWN, WEIGHTS, evaluate, render, summarise, walk_params

NAN = float("nan")
DAYS = 50


def _site(bias_b: float, seed: int) -> tuple[Grid, Truth]:
    """Model A akurat; model B selalu memprakirakan hujan dan punya bias suhu `bias_b` yang khas stasiun ini."""
    rng = np.random.default_rng(seed)
    hours = np.arange(24)
    truth_t = 28 + 3 * np.sin((hours - 8) / 24 * 2 * np.pi)[None, :] + rng.normal(0, 0.3, (DAYS, 24))
    rain_day = rng.uniform(0, 1, DAYS) < 0.5
    T = np.stack([truth_t + rng.normal(0, 0.3, (DAYS, 24)), truth_t + bias_b + rng.normal(0, 0.3, (DAYS, 24))])
    P = np.zeros((2, DAYS, 24))
    P[0, rain_day, 12:18] = 2.0
    P[1, :, 12:18] = 2.0
    o3 = np.zeros((DAYS, 8))
    o3[rain_day, 4:6] = 1
    start = date(2026, 10, 1)
    grid = Grid([start + timedelta(days=i) for i in range(DAYS)], ["a", "b"], T, P, cat3=np.full((DAYS, 8), NAN))
    return grid, Truth(truth_t, o3, rain_day.astype(float))


def _result():
    data = {"timur": _site(+2.0, 1), "barat": _site(-2.0, 2)}
    return evaluate(data, {("timur", "barat"): 150.0, ("barat", "timur"): 150.0})


def test_walk_params_only_returns_fitted_parameters():
    grid, truth = _site(2.0, 1)
    params = walk_params(grid, truth, gap=1)
    first = blending.MIN_TRAIN_DAYS + 1
    assert all(p is None for p in params[:first]) and all(p is not None and p.basis == "verified" for p in params[first:])
    empty = Truth(np.full((DAYS, 24), NAN), np.full((DAYS, 8), NAN), np.full(DAYS, NAN))
    assert all(p is None for p in walk_params(grid, empty)), "tanpa observasi tidak ada parameter untuk dipinjamkan"


def test_local_bias_correction_does_not_transfer_but_rain_weights_do():
    result = _result()
    rows = {(r.target, r.source, r.mode): r for r in result.rows}
    assert set(rows) == {("timur", "timur", OWN), ("timur", "barat", WEIGHTS), ("timur", "barat", FULL),
                         ("barat", "barat", OWN), ("barat", "timur", WEIGHTS), ("barat", "timur", FULL)}
    for target, source in (("timur", "barat"), ("barat", "timur")):
        own, lent, full = rows[(target, target, OWN)], rows[(target, source, WEIGHTS)], rows[(target, source, FULL)]
        assert own.n_days == lent.n_days == full.n_days == result.base[target][0] > 30, "ketiga cara dinilai pada hari yang sama"
        assert own.cells[0].verdict == BETTER
        assert full.cells[0].verdict == WORSE, "bias stasiun lain memperburuk suhu di sini"
        assert lent.cells[0].mean < full.cells[0].mean, "tanpa bias pinjaman, suhu tidak ikut rusak"
        assert lent.cells[2].verdict == BETTER, "bobot hujan tetap berguna di stasiun lain"
        assert lent.km == 150.0 and own.km == 0.0


def test_summary_counts_pairs_per_mode_and_metric():
    summary = summarise(_result().rows)
    assert summary[(OWN, 0)]["n"] == 2 and summary[(OWN, 0)]["better"] == 2 and summary[(OWN, 0)]["mean"] < 0
    assert summary[(FULL, 0)]["worse"] == 2 and summary[(WEIGHTS, 2)]["better"] == 2


def test_all_ways_are_scored_on_the_same_cases():
    # Model B kosong pada separuh jam. Bobot rata masih punya angka dari model A di jam itu, begitu juga semua cara lain.
    data = {"timur": _site(+2.0, 1), "barat": _site(-2.0, 2)}
    data["timur"][1].To[:, ::2] = NAN
    distances = {("timur", "barat"): 150.0, ("barat", "timur"): 150.0}
    rows = [r for r in evaluate(data, distances).rows if r.target == "timur"]
    assert len({r.cells[0].n_days for r in rows}) == 1 and len({r.n_days for r in rows}) == 1


def test_a_station_with_a_long_outage_does_not_shorten_the_other_pairs():
    data = {"timur": _site(+2.0, 1), "barat": _site(-2.0, 2), "mati": _site(0.0, 3)}
    off = data["mati"][1]
    off.To[:], off.O3[:], off.Od[:] = NAN, NAN, NAN
    distances = {(a, b): 150.0 for a in data for b in data if a != b}
    rows = {(r.target, r.source, r.mode): r for r in evaluate(data, distances).rows}
    alone = {(r.target, r.source, r.mode): r for r in _result().rows}
    assert rows[("timur", "barat", WEIGHTS)].n_days == alone[("timur", "barat", WEIGHTS)].n_days
    dead = rows[("timur", "mati", WEIGHTS)]
    assert dead.n_days == 0 and all(c.verdict == TOO_FEW for c in dead.cells)
    names = {"timur": "Timur", "barat": "Barat", "mati": "Mati"}
    assert "| Mati | 150 | pinjam bobot + kalibrasi | – | – | – |" in render(evaluate(data, distances), names, datetime(2026, 12, 22, tzinfo=UTC))


def test_report_has_method_table_summary_and_limits():
    names = {"timur": "Timur (stasiun TTTT)", "barat": "Barat (stasiun BBBB)"}
    report = render(_result(), names, datetime(2026, 12, 22, 12, 0, tzinfo=UTC))
    assert report.startswith("# Uji transfer antarstasiun — 22 Des 2026 19.00 WIB\n")
    for heading in ("Metode:", "## Ringkasan", "## Hasil per pasangan", "### Tujuan: Timur (stasiun TTTT)", "## Batasan"):
        assert heading in report
    assert "| Barat (stasiun BBBB) | 150 | pinjam bobot + kalibrasi |" in report
    assert "Perbaikan suhu tidak ikut berpindah" in report and "Jarak terpendek antarstasiun 150 km" in report
    assert "Data belum cukup" in render(evaluate({}, {}), {}, datetime(2026, 12, 22, tzinfo=UTC))
