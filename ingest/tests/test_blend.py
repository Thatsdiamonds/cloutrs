"""Matematika blend: benar pada kasus sederhana dan tidak pernah menghasilkan NaN yang bocor ke payload."""
import json
from datetime import date, timedelta

import numpy as np
import pytest
from clout import blending
from clout import blendmath as bm
from clout.dataset import Grid, Truth, block_sums, day_sums, rain_events
from clout.publish import bits, lst, val

NAN = float("nan")


def test_wmean_renormalises_over_available_models():
    x = np.array([[10.0, NAN], [20.0, 30.0], [NAN, NAN]])
    out = bm.wmean(x, np.array([0.5, 0.25, 0.25]))
    assert out[0] == pytest.approx((10 * 0.5 + 20 * 0.25) / 0.75) and out[1] == pytest.approx(30.0)
    assert np.isnan(bm.wmean(np.full((2, 1), NAN), np.array([0.5, 0.5]))[0])


def test_zero_weight_models_are_ignored():
    x = np.array([[10.0], [1000.0]])
    assert bm.wmean(x, np.array([1.0, 0.0]))[0] == 10.0
    assert bm.count_models(x, np.array([1.0, 0.0]))[0] == 1
    assert np.isnan(bm.wstd(x, np.array([1.0, 0.0]))[0])


def test_hourly_bias_shrinks_small_samples():
    fc = np.full((1, 5, 24), 2.0)
    obs = np.zeros((5, 24))
    obs[:, 1] = NAN
    bias = bm.hourly_bias(fc, obs, shrink=5.0)
    assert bias[0, 0] == pytest.approx(2.0 * 5 / 10) and bias[0, 1] == 0.0


def test_inverse_error_weights_prefer_accurate_models_and_drop_thin_ones():
    w = bm.inverse_error_weights(np.array([0.5, 1.0, NAN, 0.8]), np.array([100, 100, 0, 3]), min_n=72)
    assert w.sum() == pytest.approx(1.0) and w[0] == pytest.approx(2 / 3) and w[2] == 0 and w[3] == 0
    assert bm.inverse_error_weights(np.array([NAN, NAN]), np.array([0, 0]), 72).sum() == 0


def test_skill_weights_fall_back_to_equal_when_climatology_is_degenerate():
    bs, n = np.array([0.1, 0.2, NAN]), np.array([30, 30, 0])
    assert list(bm.skill_weights(bs, n, rate=1.0, min_n=8)) == pytest.approx([0.5, 0.5, 0.0])
    w = bm.skill_weights(bs, n, rate=0.5, min_n=8)
    assert w[0] > w[1] > 0 and w[2] == 0
    worse = bm.skill_weights(np.array([0.1, 0.4]), np.array([30, 30]), rate=0.5, min_n=8)
    assert worse[1] > 0, "model tanpa skill tetap mendapat bobot lantai, bukan nol"


def test_calibration_is_monotone_and_bounded():
    rng = np.random.default_rng(1)
    p = rng.uniform(0, 1, 400)
    o = (rng.uniform(0, 1, 400) < 0.2 + 0.2 * (p > 0.5) - 0.3 * ((p > 0.7) & (p < 0.8))).astype(float)
    cal = bm.fit_calibration(p, o)
    assert all(a <= b + 1e-9 for a, b in zip(cal["y"], cal["y"][1:]))
    out = bm.apply_calibration(np.array([0.0, 0.5, 1.0, NAN]), cal)
    assert 0.02 <= out[0] <= out[1] <= out[2] <= 0.98 and np.isnan(out[3])


def test_calibration_with_no_data_stays_close_to_identity():
    cal = bm.fit_calibration(np.array([NAN]), np.array([NAN]))
    assert cal["n"] == 0
    assert bm.apply_calibration(np.array([0.5]), cal)[0] == pytest.approx(0.5)
    assert bm.apply_calibration(np.array([0.3]), bm.IDENTITY_CAL)[0] == pytest.approx(0.3)


def test_day_chance_stays_between_its_wettest_block_and_the_sum_of_its_blocks():
    blocks = np.array([[0.1, 0.4], [0.1, 0.4], [0.1, 0.4], [NAN, 0.4], [NAN, NAN], [0.1, 0.4]])
    out = blending.within_blocks(np.array([0.2, 0.45, 0.9, 0.9, 0.7, NAN]), blocks)
    assert out[:5] == pytest.approx([0.4, 0.45, 0.5, 0.9, 0.7]) and np.isnan(out[5])


def test_past_live_and_training_scores_use_the_same_bounded_chance():
    # Model B selalu memberi 0,6 mm di satu blok: hujan per blok, kering per hari. Hujan memang turun tiap hari ketiga.
    days = 40
    grid, truth = _synthetic(days)
    grid.P[1], grid.P[0] = 0.0, 0.0
    grid.P[:2, :, 14:17] = 0.0
    grid.P[:2, :, 15:18] = 0.2
    truth.O3[:], truth.Od[:] = 0, 0
    truth.O3[::3, 5], truth.Od[::3] = 1, 1
    hind = blending.walk_forward(grid, truth, gap=1)
    on = hind.trained
    assert (hind.blend.pd[on] >= hind.blend.p3[on].max(axis=1) - 1e-12).all() and hind.blend.pd[on].max() > 0.2
    params = blending.fit(grid, truth, slice(0, 30))
    out = blending.apply(params, grid.T[:, :30], grid.P[:, :30], None)
    assert params.hist_bsd == pytest.approx(float(np.mean((out.pd - truth.Od[:30]) ** 2)))


def test_block_climatology_knows_the_time_of_day():
    obs = np.zeros((30, 8))
    obs[:15, 5] = 1
    obs[3, 0] = NAN
    rate = bm.block_climatology(obs)
    flat = 15 / 239
    assert rate[5] == pytest.approx((15 + 5 * flat) / 35) and rate[0] == pytest.approx(5 * flat / 34)
    assert np.isnan(bm.block_climatology(np.full((3, 8), NAN))).all()


def test_contingency_scores():
    c = bm.contingency(np.array([1, 1, 0, 0, NAN]), np.array([1, 0, 1, 0, 1]))
    assert c == {"n": 4, "csi": pytest.approx(1 / 3), "pod": 0.5, "far": 0.5, "acc": 0.5}
    assert bm.contingency(np.array([NAN]), np.array([1.0]))["csi"] is None


def test_circular_mean_wraps_north():
    assert bm.circular_mean_deg(np.array([[350.0], [10.0]]))[0] == pytest.approx(0.0, abs=1e-6) or \
        bm.circular_mean_deg(np.array([[350.0], [10.0]]))[0] == pytest.approx(360.0, abs=1e-6)
    assert np.isnan(bm.circular_mean_deg(np.array([[NAN], [NAN]]))[0])


def test_block_and_day_sums_respect_missing_hours():
    p = np.zeros((1, 1, 24))
    p[0, 0, 0:3] = [0.2, 0.2, 0.2]
    p[0, 0, 4] = NAN
    assert block_sums(p)[0, 0, 0] == pytest.approx(0.6) and np.isnan(block_sums(p)[0, 0, 1])
    assert day_sums(p)[0, 0] == pytest.approx(0.6)
    p[0, 0, 5:9] = NAN
    assert np.isnan(day_sums(p)[0, 0]), "hari dengan terlalu banyak jam kosong tidak boleh dijumlah"
    e3, ed = rain_events(np.full((1, 1, 24), 0.1))
    assert e3[0, 0, 0] == 0 and ed[0, 0] == 1


def _synthetic(days=40, seed=3):
    """Dua model: A akurat, B bias +2 °C dan selalu memprakirakan hujan. Model C tidak punya data."""
    rng = np.random.default_rng(seed)
    hours = np.arange(24)
    truth_t = 28 + 3 * np.sin((hours - 8) / 24 * 2 * np.pi)[None, :] + rng.normal(0, 0.3, (days, 24))
    rain_day = rng.uniform(0, 1, days) < 0.5
    T = np.stack([truth_t + rng.normal(0, 0.4, (days, 24)), truth_t + 2 + rng.normal(0, 0.4, (days, 24)), np.full((days, 24), NAN)])
    P = np.zeros((3, days, 24))
    P[0, rain_day, 14:17] = 2.0
    P[1, :, 14:17] = 2.0
    P[2] = NAN
    o3 = np.zeros((days, 8))
    o3[rain_day, 4:6] = 1
    start = date(2026, 11, 1)
    grid = Grid([start + timedelta(days=i) for i in range(days)], ["a", "b", "c"], T, P, cat3=np.full((days, 8), NAN))
    return grid, Truth(truth_t, o3, rain_day.astype(float))


def test_fit_learns_bias_and_prefers_the_skilful_model():
    grid, truth = _synthetic()
    params = blending.fit(grid, truth, slice(0, 30))
    assert params.basis == "verified" and params.n_days == 30
    # bias +2 °C disusutkan n/(n+5) = 30/35 karena sampel per jam hanya 30
    assert params.bias[1].mean() == pytest.approx(2.0 * 30 / 35, abs=0.15) and abs(params.bias[0].mean()) < 0.15
    assert params.w_t[2] == 0 and params.w_t[:2].sum() == pytest.approx(1.0)
    assert params.w_rd[0] > params.w_rd[1] and params.w_rd[2] == 0 and params.w_rd[3] == 0
    json.dumps(params.to_json(), allow_nan=False)


def test_walk_forward_never_uses_the_day_it_predicts():
    grid, truth = _synthetic()
    base = blending.walk_forward(grid, truth)
    truth.To[35] += 50.0                      # ubah observasi hari ke-35 saja
    truth.Od[35] = 1 - truth.Od[35]
    changed = blending.walk_forward(grid, truth)
    assert np.allclose(base.blend.t[:36], changed.blend.t[:36], equal_nan=True), "hari <= 35 tidak boleh terpengaruh"
    assert np.allclose(base.blend.pd[:36], changed.blend.pd[:36], equal_nan=True)
    assert not np.allclose(base.blend.t[36:], changed.blend.t[36:], equal_nan=True), "hari sesudahnya harus ikut berubah"
    assert not base.trained[: blending.MIN_TRAIN_DAYS].any() and base.trained[blending.MIN_TRAIN_DAYS :].all()


def test_blend_beats_the_biased_model_out_of_sample():
    grid, truth = _synthetic()
    hind = blending.walk_forward(grid, truth)
    rows = blending.score_rows(grid, truth, hind, slice(blending.MIN_TRAIN_DAYS, 40))
    assert rows["blend"]["t_mae"] < rows["b"]["t_mae"] and rows["blend"]["t_mae"] < 0.6
    assert rows["blend"]["rain_brier_daily"] < rows["b"]["rain_brier_daily"]
    assert rows["c"]["n_hours"] == 0 and rows["c"]["t_mae"] is None


def test_no_observations_means_equal_weights_and_no_high_confidence():
    grid, _ = _synthetic(days=20)
    empty = Truth(np.full((20, 24), NAN), np.full((20, 8), NAN), np.full(20, NAN))
    params = blending.fit(grid, empty, slice(0, 20))
    assert params.basis == "equal" and np.allclose(params.bias, 0)
    out = blending.apply(params, grid.T, grid.P, grid.cat3)
    assert np.nanmax(out.confd) <= 0.6 + 1e-9
    assert blending.confidence_label(float(np.nanmax(out.confd))) != "tinggi"
    assert blending.confidence_label(None) is None and blending.confidence_label(NAN) is None


def test_all_models_missing_gives_nulls_not_crashes():
    grid, truth = _synthetic(days=12)
    grid.T[:], grid.P[:] = NAN, NAN
    out = blending.apply(blending.fit(grid, truth, slice(0, 12)), grid.T, grid.P, grid.cat3)
    assert np.isnan(out.t).all() and np.isnan(out.pd).all() and (out.n_models == 0).all()
    payload = {"t": lst(out.t), "p": lst(out.pd, 2), "c": lst(out.conf, 2), "one": val(out.confd[0]), "bits": bits(out.p3)}
    assert set(payload["t"]) == {None} and payload["one"] is None
    json.dumps(payload, allow_nan=False)


def test_borrowed_params_drop_bias_but_keep_weights():
    grid, truth = _synthetic()
    own = blending.fit(grid, truth, slice(0, 30))
    lent = own.borrowed()
    assert lent.basis == "borrowed" and np.allclose(lent.bias, 0) and np.allclose(lent.w_t, own.w_t)
    a = blending.apply(own, grid.T[:, 30:], grid.P[:, 30:], None)
    b = blending.apply(lent, grid.T[:, 30:], grid.P[:, 30:], None)
    assert np.nanmean(b.confd) < np.nanmean(a.confd), "bobot pinjaman harus menurunkan keyakinan"


def test_walk_forward_gap_keeps_the_latest_days_out_of_training():
    grid, truth = _synthetic()
    base = blending.walk_forward(grid, truth, gap=2)
    truth.To[33:35] += 50.0                   # dua hari tepat sebelum hari ke-35
    changed = blending.walk_forward(grid, truth, gap=2)
    assert np.allclose(base.blend.t[35], changed.blend.t[35], equal_nan=True), "dengan gap 2, hari 33-34 belum boleh dipakai untuk hari 35"
    assert not np.allclose(base.blend.t[36], changed.blend.t[36], equal_nan=True)
