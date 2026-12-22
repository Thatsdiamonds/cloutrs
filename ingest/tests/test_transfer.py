"""Uji transfer: parameter satu stasiun diterapkan di stasiun lain dan dibandingkan dengan bobot rata."""
from datetime import UTC, date, datetime, timedelta

import numpy as np
from clout import blending
from clout.dataset import Grid, Truth
from clout.transfer import FULL, OWN, WEIGHTS, bootstrap, evaluate, render, summarise, verdict, walk_params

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
        assert verdict(own.cells[0]) == "lebih baik (signifikan)"
        assert verdict(full.cells[0]) == "lebih buruk (signifikan)", "bias stasiun lain memperburuk suhu di sini"
        assert lent.cells[0][0] < full.cells[0][0], "tanpa bias pinjaman, suhu tidak ikut rusak"
        assert verdict(lent.cells[2]) == "lebih baik (signifikan)", "bobot hujan tetap berguna di stasiun lain"
        assert lent.km == 150.0 and own.km == 0.0


def test_summary_counts_pairs_per_mode_and_metric():
    summary = summarise(_result().rows)
    assert summary[(OWN, 0)]["n"] == 2 and summary[(OWN, 0)]["better"] == 2 and summary[(OWN, 0)]["mean"] < 0
    assert summary[(FULL, 0)]["worse"] == 2 and summary[(WEIGHTS, 2)]["better"] == 2


def test_bootstrap_needs_enough_paired_days_and_brackets_the_mean():
    rng = np.random.default_rng(0)
    assert np.isnan(bootstrap(np.array([0.1, NAN, 0.2]), rng)[0])
    mean, lo, hi = bootstrap(np.full(20, -0.5), rng)
    assert mean == lo == hi == -0.5 and verdict((mean, lo, hi)) == "lebih baik (signifikan)"
    assert verdict((0.01, -0.02, 0.03)) == "setara" and verdict((NAN, NAN, NAN)) == "data kurang"


def test_report_has_method_table_summary_and_limits():
    names = {"timur": "Timur (stasiun TTTT)", "barat": "Barat (stasiun BBBB)"}
    report = render(_result(), names, datetime(2026, 12, 22, 12, 0, tzinfo=UTC))
    assert report.startswith("# Uji transfer antarstasiun — 22 Des 2026 19:00 WIB\n")
    for heading in ("Metode:", "## Ringkasan", "## Hasil per pasangan", "### Tujuan: Timur (stasiun TTTT)", "## Batasan"):
        assert heading in report
    assert "| Barat (stasiun BBBB) | 150 | pinjam bobot + kalibrasi |" in report
    assert "Perbaikan suhu tidak ikut berpindah" in report and "Jarak terpendek antarstasiun 150 km" in report
    assert "Data belum cukup" in render(evaluate({}, {}), {}, datetime(2026, 12, 22, tzinfo=UTC))
