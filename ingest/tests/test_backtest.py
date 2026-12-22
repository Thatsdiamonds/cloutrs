"""Backtest: semua sumber dinilai pada kasus yang sama, dan laporannya tidak mengklaim lebih dari hasil ujinya."""
import re
from datetime import UTC, date, datetime, timedelta

import numpy as np
import pytest
from clout import stats, text
from clout.backtest import (
    CLIMATOLOGY,
    MEAN,
    METRICS,
    RAIN_3H,
    RAIN_DAILY,
    SINGLE,
    T_MAE,
    DailyCall,
    evaluate,
    label_gap,
    pool,
    reliability,
    render,
    temp_climatology,
)
from clout.dataset import Grid, Truth

NAN = float("nan")
D = 60
START = date(2026, 10, 1)
DAYS = [START + timedelta(days=i) for i in range(D)]
LABELS = {"a": "Model A", "b": "Model B", "c": "Model C", "blend": "Gabungan Clout", MEAN: "Rata-rata model", CLIMATOLOGY: "Klimatologi"}


def _site(seed: int = 1) -> tuple[Grid, Truth]:
    """A baik, B bias +2 °C dan selalu hujan, C baik tetapi mati pada separuh pertama masa uji."""
    rng = np.random.default_rng(seed)
    wave = 28 + 3 * np.sin((np.arange(24) - 8) / 24 * 2 * np.pi)
    truth_t = wave[None, :] + rng.normal(0, 1.0, (D, 1)) + rng.normal(0, 0.3, (D, 24))
    wet = rng.uniform(size=D) < 0.5
    T = np.stack([truth_t + off + rng.normal(0, 0.4, (D, 24)) for off in (0.0, 2.0, 0.0)])
    P = np.zeros((3, D, 24))
    P[0, wet, 12:15] = P[2, wet, 12:15] = 2.0
    P[1, :, 12:15] = 2.0
    T[2, :40], P[2, :40] = NAN, NAN
    o3 = np.zeros((D, 8))
    o3[wet, 4] = 1
    return Grid(DAYS, ["a", "b", "c"], T, P), Truth(truth_t, o3, wet.astype(float))


@pytest.fixture(scope="module")
def result():
    return evaluate(*_site(), gap=1)


def test_blend_is_compared_with_model_average_and_climatology_for_every_metric(result):
    assert {(t.metric, t.kind) for t in result.tests} == {(m, k) for m in METRICS for k in (SINGLE, MEAN, CLIMATOLOGY)}


def test_a_model_with_a_long_outage_neither_competes_nor_erases_cases(result):
    assert result.left_out == {T_MAE: ["c"], RAIN_3H: ["c"], RAIN_DAILY: ["c"]}
    assert result.rows["c"]["t_mae"] is None and result.rows["c"]["rain_brier_daily"] is None
    assert result.n_test == 49 and all(t.result.n_days == 49 for t in result.tests)
    assert {t.code for t in result.tests if t.kind == SINGLE} == {"a"}


def test_every_source_in_the_table_is_scored_on_the_same_hours():
    grid, truth = _site()
    grid.T[0, 45:47] = NAN                      # model A kosong dua hari: hari itu tidak dipakai untuk siapa pun
    out = evaluate(grid, truth, gap=1)
    assert {out.rows[code]["n_hours"] for code in ("a", "b", "blend", MEAN)} == {47 * 24}
    assert {t.result.n_days for t in out.tests if t.metric == T_MAE} == {47}


def test_verdicts_match_the_synthetic_truth(result):
    verdicts = {(t.metric, t.kind): t.result.verdict for t in result.tests}
    assert verdicts[(T_MAE, MEAN)] == stats.BETTER and verdicts[(T_MAE, CLIMATOLOGY)] == stats.BETTER
    assert verdicts[(RAIN_DAILY, CLIMATOLOGY)] == stats.BETTER


def test_temperature_climatology_never_sees_the_day_it_predicts():
    _, truth = _site()
    before = temp_climatology(truth, gap=2)
    truth.To[30:] += 50.0
    after = temp_climatology(truth, gap=2)
    assert np.array_equal(before[:33], after[:33], equal_nan=True) and not np.allclose(before[33], after[33])
    assert np.isnan(before[:12]).all() and np.isfinite(before[12:]).all()


def test_rain_climatology_is_a_reference_that_knows_the_hour(result):
    # Hujan hanya pernah turun di satu blok; porsi per jam (±0,5 di blok itu, ±0 di blok lain) jauh lebih sulit
    # dikalahkan daripada satu porsi untuk semua blok (1/16, Brier ±0,059).
    assert result.rows[CLIMATOLOGY]["rain_brier_3h"] < 0.045


def test_too_little_data_gives_no_test_days():
    grid, truth = _site()
    short = Grid(DAYS[:8], grid.models, grid.T[:, :8], grid.P[:, :8])
    out = evaluate(short, Truth(truth.To[:8], truth.O3[:8], truth.Od[:8]), gap=1)
    assert out.n_test == 0
    assert "Data belum cukup" in render([("Uji", 1, out)], {"Uji": "TTTT"}, LABELS, datetime(2026, 12, 22, tzinfo=UTC))


def test_pool_aligns_calls_by_date_and_groups_by_the_printed_percentage():
    first = DailyCall(DAYS[:3], np.array([0.596, 0.2, NAN]), np.array([1.0, 0.0, 1.0]), ["tinggi", None, "sedang"])
    second = DailyCall(DAYS[1:4], np.array([0.7, 0.8, 0.1]), np.array([1.0, NAN, 0.0]), ["sedang", "tinggi", "rendah"])
    data = pool([first, second])
    assert data.prob.shape == (2, 4) and np.isnan(data.prob[1, 0]) and data.prob[1, 1] == 0.7 and data.label[1, 3] == "rendah"
    counts = {lo: r[0] for lo, _, _, r in reliability(data, (0, 20, 60), np.random.default_rng(0))}
    assert counts == {0: 1, 20: 1, 60: 2}, "59,6% tampil sebagai 60%, dan hari tanpa peluang atau observasi tidak dihitung"
    table, gap = label_gap(data, np.random.default_rng(0))
    assert table["tinggi"][0] == 1 and np.isnan(gap.lo)


def test_report_states_method_dates_and_terms_in_indonesian(result):
    report = render([("Uji", 1, result)], {"Uji": "TTTT"}, LABELS, datetime(2026, 12, 22, 12, 0, tzinfo=UTC))
    assert report.startswith("# Backtest Gabungan Clout — 22 Des 2026 19.00 WIB\n")
    assert "11 Okt 2026" not in report and "12 Okt 2026 – 29 Nov 2026 (49 hari" in report
    assert "RA" in report and "Diebold-Mariano" in report and "klimatologi" in report
    assert "Tidak ikut dibandingkan untuk MAE suhu (°C) karena datanya kurang: Model C." in report
    assert "Blend" not in report and " Oct " not in report and not re.search(r"\bnan\b", report)
    for _, phrase in text.RAIN_PHRASES:
        assert f"| {phrase} (" in report
