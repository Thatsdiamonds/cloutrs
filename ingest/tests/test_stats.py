"""Uji signifikansi: benar pada kasus yang jawabannya diketahui, dan tidak memutuskan apa pun dari data yang kurang."""
import numpy as np
import pytest
from clout import stats
from clout.stats import BETTER, TOO_FEW, UNPROVEN, WORSE, Comparison

NAN = float("nan")


def rng(seed: int = 0) -> np.random.Generator:
    return np.random.default_rng(seed)


@pytest.mark.parametrize("t,df,p", [(2.0, 61, 0.0499), (2.228, 10, 0.05), (1.962, 1000, 0.05), (0.0, 20, 1.0), (-2.228, 10, 0.05)])
def test_student_t_matches_published_tables(t, df, p):
    assert stats.student_t_p(t, df) == pytest.approx(p, abs=2e-4)


def test_clear_differences_are_called_in_the_right_direction():
    noise = rng(1).normal(0, 0.1, 60)
    assert stats.compare(noise - 0.2, 2, rng()).verdict == BETTER
    assert stats.compare(noise + 0.2, 2, rng()).verdict == WORSE
    assert stats.compare(noise, 2, rng()).verdict == UNPROVEN


def test_both_tests_must_agree():
    assert Comparison(-0.1, -0.2, -0.01, 0.2, 60).verdict == UNPROVEN
    assert Comparison(-0.1, -0.2, 0.01, 0.01, 60).verdict == UNPROVEN
    assert Comparison(-0.1, -0.2, -0.01, 0.01, 60).verdict == BETTER


@pytest.mark.parametrize("diff", [
    np.array([]), np.full(60, NAN), np.array([0.1, NAN, 0.2]), np.full(60, -0.5), np.zeros(60),
    np.where(np.arange(60) < 13, 0.1 * np.arange(60), NAN),
])
def test_degenerate_input_gives_no_verdict(diff):
    assert stats.compare(diff, 2, rng()).verdict == TOO_FEW


def test_missing_days_are_skipped_not_counted_as_zero():
    diff = rng(2).normal(-0.3, 0.1, 60)
    diff[10:25] = NAN
    out = stats.compare(diff, 2, rng())
    assert out.n_days == 45 and out.mean == pytest.approx(np.nanmean(diff)) and out.lo < out.mean < out.hi


def test_alternating_days_still_get_a_variance():
    # Kaitan hari berurutan yang berlawanan arah membuat taksiran ragam biasa negatif; itu bukan "data kurang".
    diff = np.tile([1.0, -0.9], 30) + rng(3).normal(0, 0.05, 60)
    t, p = stats.diebold_mariano(diff, 2)
    assert np.isfinite(t) and 0 <= p <= 1


def test_runs_of_similar_days_widen_the_interval():
    """Galat yang bertahan seminggu: mengacak hari satu per satu membuat selang terlalu sempit."""
    diff = np.repeat(rng(4).normal(0, 1, 10), 7)
    single = np.percentile(diff[stats.circular_blocks(70, rng(), block=1)].mean(axis=1), [2.5, 97.5])
    out = stats.compare(diff, 2, rng())
    assert out.hi - out.lo > 1.5 * (single[1] - single[0])


def test_false_alarms_stay_rare_when_nothing_differs():
    alarms = 0
    for seed in range(200):
        e = rng(seed).normal(0, 1, 63)
        diff = e.copy()
        diff[1:] += 0.4 * e[:-1]
        alarms += stats.compare(diff, 2, rng(seed + 1000)).verdict != UNPROVEN
    assert alarms <= 20, "sekitar 5% yang diharapkan, 10% batas toleransi sampel kecil"


def test_blocks_are_consecutive_and_wrap_around():
    idx = stats.circular_blocks(10, rng(), n=50, block=7)
    assert idx.shape == (50, 10) and idx.min() >= 0 and idx.max() < 10
    assert ((np.diff(idx[:, :7], axis=1) % 10) == 1).all()


def test_shared_cases_drop_a_model_with_a_long_outage_but_not_a_short_one():
    obs = np.zeros(100)
    short, long = np.zeros(100), np.zeros(100)
    short[:5], long[:60] = NAN, NAN
    mask, kept = stats.shared_cases([obs], {"singkat": short, "lama": long})
    assert kept == ["singkat"] and mask.sum() == 95 and not mask[:5].any()
    mask, kept = stats.shared_cases([np.full(5, NAN)], {"a": np.zeros(5)})
    assert kept == [] and not mask.any()


def test_rate_and_gap_between_groups():
    hit = np.zeros((2, 60), dtype=bool)
    a, b = np.zeros_like(hit), np.zeros_like(hit)
    a[0], b[1] = True, True
    hit[0] = rng(5).uniform(size=60) < 0.95
    hit[1] = rng(6).uniform(size=60) < 0.40
    n, share, lo, hi = stats.rate(hit, a, rng())
    assert n == 60 and lo <= share <= hi
    gap = stats.rate_gap(hit, a, b, rng())
    assert gap.lo > 0 and gap.gap == pytest.approx(hit[0].mean() - hit[1].mean())
    b[1, 5:] = False
    assert np.isnan(stats.rate_gap(hit, a, b, rng()).lo), "lima hari tidak cukup untuk membandingkan label"
    assert stats.rate(hit, np.zeros_like(hit), rng())[0] == 0
