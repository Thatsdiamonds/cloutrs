"""Backtest di luar sampel: blend walk-forward dibanding model tunggal dan rata-rata sederhana."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import numpy as np
import psycopg

from clout import blending
from clout.config import ROOT, WIB, Settings
from clout.dataset import load_forecast, load_truth, local_days
from clout.db import load_ids

LEAD_LABEL = {0: "run terakhir sebelum kejadian", 1: "±1 hari sebelumnya", 2: "±2 hari sebelumnya"}


def history_days(conn: psycopg.Connection, location_id: int, now: datetime) -> list:
    """Hari lokal dari data pertama sampai kemarin."""
    with conn.cursor() as cur:
        cur.execute("SELECT min(valid_at) FROM forecast_values WHERE location_id = %s", (location_id,))
        first = cur.fetchone()[0]
    if first is None:
        return []
    start = first.astimezone(WIB).date() + timedelta(days=1)
    end = now.astimezone(WIB).date() - timedelta(days=1)
    return local_days(start, end) if end >= start else []


def _fmt(v, digits=2):
    return "–" if v is None else f"{v:.{digits}f}"


def _bootstrap(diff: np.ndarray, rng: np.random.Generator, n: int = 4000) -> tuple[float, float, float]:
    """Rata-rata selisih harian dan selang 95% (resampling per hari)."""
    diff = diff[np.isfinite(diff)]
    if diff.size < 5:
        return float("nan"), float("nan"), float("nan")
    means = diff[rng.integers(0, diff.size, size=(n, diff.size))].mean(axis=1)
    return float(diff.mean()), float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def _verdict(mean: float, lo: float, hi: float) -> str:
    if not np.isfinite(mean):
        return "data kurang"
    if hi < 0:
        return "blend lebih baik (signifikan)"
    if lo > 0:
        return "blend lebih buruk (signifikan)"
    return "blend lebih baik, belum signifikan" if mean < 0 else "blend lebih buruk, belum signifikan"


def evaluate(grid, truth, gap: int = 0) -> dict:
    """Skor di luar sampel + uji selisih blend terhadap model tunggal terbaik."""
    hind = blending.walk_forward(grid, truth, gap=gap)
    test = hind.trained
    idx = np.flatnonzero(test)
    if idx.size == 0:
        return {"n_test": 0}
    sl = slice(int(idx[0]), len(grid.days))
    rows = blending.score_rows(grid, truth, hind, sl)
    To, O3, Od = truth.To[sl], truth.O3[sl], truth.Od[sl]
    e3, ed = blending.voters(grid.P[:, sl], None)
    rng = np.random.default_rng(20261222)
    models = grid.models

    def best(metric, lower=True):
        cand = [(rows[m][metric], m) for m in models if rows[m][metric] is not None]
        if not cand:
            return None
        return (min(cand) if lower else max(cand))[1]

    tests = {}
    b = best("t_mae")
    if b is not None:
        day_mae = lambda fc: np.nanmean(np.abs(fc - To), axis=1)
        with np.errstate(all="ignore"), __import__("warnings").catch_warnings():
            __import__("warnings").simplefilter("ignore")
            d = day_mae(hind.blend.t[sl]) - day_mae(grid.T[models.index(b), sl])
        tests["t_mae"] = (b, *_bootstrap(d, rng))
    b = best("rain_brier_daily")
    if b is not None:
        d = (hind.blend.pd[sl] - Od) ** 2 - (ed[models.index(b)] - Od) ** 2
        tests["rain_brier_daily"] = (b, *_bootstrap(d, rng))
    b = best("rain_brier_3h")
    if b is not None:
        with np.errstate(all="ignore"), __import__("warnings").catch_warnings():
            __import__("warnings").simplefilter("ignore")
            d = np.nanmean((hind.blend.p3[sl] - O3) ** 2, axis=1) - np.nanmean((e3[models.index(b)] - O3) ** 2, axis=1)
        tests["rain_brier_3h"] = (b, *_bootstrap(d, rng))

    # Validasi label keyakinan: seberapa sering panggilan harian benar pada tiap label
    conf_table = {}
    call = hind.blend.pd[sl] >= 0.5
    ok = np.isfinite(hind.blend.pd[sl]) & np.isfinite(Od)
    for label in ("tinggi", "sedang", "rendah"):
        sel = ok & np.array([blending.confidence_label(c) == label for c in hind.blend.confd[sl]])
        conf_table[label] = (int(sel.sum()), float((call[sel] == (Od[sel] >= 0.5)).mean()) if sel.any() else None)
    return {
        "n_test": int(test[sl].sum()), "first_test": grid.days[sl.start], "last_test": grid.days[-1], "rows": rows, "tests": tests,
        "confidence": conf_table, "rain_days": int(np.nansum(Od)), "obs_days": int(np.isfinite(Od).sum()),
    }


def run_backtest(conn: psycopg.Connection, settings: Settings, write: bool = True, now: datetime | None = None) -> str:
    now = now or datetime.now(UTC)
    ids = load_ids(conn)
    model_ids = {m.code: ids.source[m.code] for m in settings.models}
    labels = {s.code: s.label for s in settings.sources}
    out = [
        f"# Backtest blend Clout — {now.astimezone(WIB):%d %b %Y %H:%M} WIB",
        "",
        ("Metode: *walk-forward*. Untuk setiap hari uji, koreksi bias, bobot, dan kalibrasi disetel hanya dari "
        f"{blending.WINDOW_DAYS} hari sebelumnya (minimal {blending.MIN_TRAIN_DAYS} hari), lalu diterapkan ke hari itu. Jendela latih berakhir sejauh lead-nya (1 atau 2 hari) sebelum hari uji, seperti saat operasi nyata. "
        "Semua angka di bawah berasal dari hari uji, jadi di luar sampel."),
        "",
        "- Observasi: METAR (suhu pada jam tepat; hujan = kode RA/DZ/TS tanpa VC).",
        "- Prakiraan lampau: Open-Meteo Previous Runs API.",
        "- Hujan harian ≥ 1 mm per hari WIB; hujan 3 jam ≥ 0,5 mm per blok.",
        ("- Brier model tunggal dihitung dari prakiraan ya/tidak (0 atau 1), sedangkan blend berupa peluang; "
        "CSI membandingkan keduanya sebagai ya/tidak (blend: peluang ≥ 50%)."),
        "- \"Terbaik\" dipilih setelah melihat hasil uji, jadi pembandingnya sengaja dibuat menguntungkan model tunggal.",
        "",
    ]
    summary = []
    for loc in settings.locations:
        if not loc.station:
            continue
        days = history_days(conn, ids.location[loc.code], now)
        truth = load_truth(conn, loc.station, days)
        for bucket in (1, 2):
            grid = load_forecast(conn, ids.location[loc.code], model_ids, days, bucket)
            res = evaluate(grid, truth, gap=bucket)
            out.append(f"## {loc.name} — stasiun {loc.station}, lead {LEAD_LABEL[bucket]}")
            if not res["n_test"]:
                out += ["", "Data belum cukup untuk hari uji.", ""]
                continue
            out += [
                "",
                (f"Hari uji: {res['first_test']:%d %b} – {res['last_test']:%d %b %Y} ({res['n_test']} hari; "
                f"{res['rain_days']} hari hujan dari {res['obs_days']} hari teramati)."),
                "",
                "| Sumber | MAE suhu | Bias | MAE tanpa bias | CSI harian | FAR harian | Brier harian | CSI 3 jam | Brier 3 jam |",
                "|---|---|---|---|---|---|---|---|---|",
            ]
            order = sorted(grid.models, key=lambda m: (res["rows"][m]["t_mae"] is None, res["rows"][m]["t_mae"] or 0))
            for code in [*order, "ens_mean", "blend", "climatology"]:
                r = res["rows"][code]
                name = f"**{labels[code]}**" if code == "blend" else labels[code]
                out.append(
                    f"| {name} | {_fmt(r['t_mae'])} | {_fmt(r['t_bias'])} | {_fmt(r['t_mae_debiased'])} | {_fmt(r['rain_csi_daily'])} | "
                    f"{_fmt(r['rain_far_daily'])} | {_fmt(r['rain_brier_daily'], 3)} | {_fmt(r['rain_csi_3h'])} | {_fmt(r['rain_brier_3h'], 3)} |"
                )
            out += ["", "Blend dikurangi model tunggal terbaik (negatif = blend lebih baik), selang 95% bootstrap per hari:", ""]
            names = {"t_mae": "MAE suhu (°C)", "rain_brier_daily": "Brier hujan harian", "rain_brier_3h": "Brier hujan 3 jam"}
            for key, (bestm, mean, lo, hi) in res["tests"].items():
                verdict = _verdict(mean, lo, hi)
                out.append(f"- {names[key]} vs {labels[bestm]}: {mean:+.3f} [{lo:+.3f}, {hi:+.3f}] → {verdict}")
                summary.append((loc.name, bucket, names[key], labels[bestm], mean, lo, hi, verdict))
            csi_b = res["rows"]["blend"]["rain_csi_daily"]
            csi_best = max((res["rows"][m]["rain_csi_daily"] or 0, labels[m]) for m in grid.models)
            out.append(f"- CSI hujan harian: blend {_fmt(csi_b)} vs terbaik {csi_best[1]} {_fmt(csi_best[0])}")
            out += ["", "Label keyakinan harian (jumlah hari, porsi panggilan hujan/tidak yang benar): "
                    + "; ".join(f"{k}: {n} hari, {_fmt(acc)}" for k, (n, acc) in res["confidence"].items()), ""]
    head = ["## Ringkasan gerbang F0", "", "| Lokasi | Lead | Metrik | Model tunggal terbaik | Selisih blend | Selang 95% | Putusan |", "|---|---|---|---|---|---|---|"]
    for name, bucket, metric, bestm, mean, lo, hi, verdict in summary:
        head.append(f"| {name} | d{bucket} | {metric} | {bestm} | {mean:+.3f} | [{lo:+.3f}, {hi:+.3f}] | {verdict} |")
    out[12:12] = [*head, ""]
    out += [
        "## Batasan",
        "- Periode pendek (±2 bulan) dan hanya awal musim hujan; 4 stasiun bandara.",
        "- Lead dari Previous Runs API bersifat nominal (run sekitar 1 atau 2 hari sebelum waktu berlaku).",
        "- Keputih diverifikasi dengan Juanda (±10 km). Malang dan Solo tidak punya observasi, jadi tidak diuji.",
        "- BMKG belum ikut diuji karena tidak punya arsip; baru bisa dinilai setelah run-nya terkumpul.",
        "- Rumus keyakinan masih heuristik; tabel label keyakinan di atas adalah satu-satunya validasinya.",
    ]
    report = "\n".join(out) + "\n"
    if write:
        path = ROOT / "notebooks" / f"backtest-{now.astimezone(WIB):%Y%m%d}.md"
        path.write_text(report, encoding="utf-8")
    return report
