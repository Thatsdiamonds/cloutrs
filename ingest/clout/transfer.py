"""Uji transfer antarstasiun: parameter blend disetel di stasiun A, lalu diterapkan dan dinilai di stasiun B.

Pertanyaannya: seberapa banyak hasil verifikasi di satu stasiun masih berguna di tempat lain yang tidak punya
observasi? Jawabannya menjadi dasar tingkat jangkauan observasi (lihat `coverage.py`).
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass
from datetime import UTC, datetime

import numpy as np
import psycopg

from clout import blending
from clout.backtest import history_days
from clout.blending import Params
from clout.config import ROOT, WIB, Settings, distance_km
from clout.coverage import OBSERVED, resolve_settings
from clout.dataset import Grid, Truth, load_forecast, load_truth
from clout.db import load_ids
from clout.text import MONTHS

LEAD = 1                 # prakiraan sehari sebelumnya, lead yang sama dengan parameter blend live
MIN_PAIRED_DAYS = 10     # di bawah ini selisih tidak dilaporkan
BOOTSTRAP_N = 4000
SEED = 20261222

OWN, WEIGHTS, FULL = "own", "weights", "full"
MODE_LABEL = {
    OWN: "parameter sendiri",
    WEIGHTS: "pinjam bobot + kalibrasi",
    FULL: "pinjam bobot + kalibrasi + bias",
}
METRICS = ("MAE suhu (°C)", "Brier hujan 3 jam", "Brier hujan harian")


@dataclass
class Row:
    target: str
    source: str
    km: float
    mode: str
    n_days: int
    cells: list[tuple[float, float, float]]     # per metrik: (rata-rata selisih, batas bawah, batas atas)


@dataclass
class Result:
    days: list
    rows: list[Row]
    base: dict[str, tuple[int, list[float]]]    # tujuan → (jumlah hari, skor bobot rata per metrik)


def walk_params(grid: Grid, truth: Truth, gap: int = LEAD) -> list[Params | None]:
    """Parameter untuk tiap hari, disetel hanya dari jendela sebelum hari itu. None = data latih belum cukup."""
    out: list[Params | None] = []
    for i in range(len(grid.days)):
        hi = max(0, i - gap)
        lo = max(0, hi - blending.WINDOW_DAYS)
        params = blending.fit(grid, truth, slice(lo, hi)) if hi - lo >= blending.MIN_TRAIN_DAYS else None
        out.append(params if params is not None and params.basis == "verified" else None)
    return out


def _nanmean(a: np.ndarray) -> float:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return float(np.nanmean(a))


def day_errors(params: Params, grid: Grid, truth: Truth, i: int) -> tuple[float, float, float]:
    """Galat satu hari: MAE suhu, Brier blok 3 jam, Brier harian. Sumber resmi tidak ikut (tidak punya arsip)."""
    b = blending.apply(params, grid.T[:, i:i + 1], grid.P[:, i:i + 1], None)
    return (_nanmean(np.abs(b.t[0] - truth.To[i])), _nanmean((b.p3[0] - truth.O3[i]) ** 2), float((b.pd[0] - truth.Od[i]) ** 2))


def bootstrap(diff: np.ndarray, rng: np.random.Generator, n: int = BOOTSTRAP_N) -> tuple[float, float, float]:
    """Rata-rata selisih harian berpasangan dan selang 95% (resampling per hari)."""
    diff = diff[np.isfinite(diff)]
    if diff.size < MIN_PAIRED_DAYS:
        return float("nan"), float("nan"), float("nan")
    means = diff[rng.integers(0, diff.size, size=(n, diff.size))].mean(axis=1)
    return float(diff.mean()), float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def verdict(cell: tuple[float, float, float]) -> str:
    mean, lo, hi = cell
    if not np.isfinite(mean):
        return "data kurang"
    return "lebih baik (signifikan)" if hi < 0 else "lebih buruk (signifikan)" if lo > 0 else "setara"


def evaluate(data: dict[str, tuple[Grid, Truth]], distances: dict[tuple[str, str], float], seed: int = SEED) -> Result:
    """Bandingkan tiap cara dengan bobot rata di stasiun tujuan, pada hari yang sama.

    data: kode → (kisi prakiraan, observasi) pada deret hari yang sama. Selisih negatif = lebih baik dari bobot rata.
    Hari hanya dipakai bila parameter sumber dan parameter tujuan sama-sama sudah tersetel, supaya ketiga cara
    dinilai pada hari yang persis sama.
    """
    rng = np.random.default_rng(seed)
    codes = list(data)
    days = data[codes[0]][0].days if codes else []
    trained = {code: walk_params(*data[code]) for code in codes}
    rows: list[Row] = []
    base: dict[str, tuple[int, list[float]]] = {}
    for target in codes:
        grid, truth = data[target]
        equal = blending.equal_params(grid.models)
        for source in codes:
            idx = [i for i in range(len(days)) if trained[source][i] is not None and trained[target][i] is not None]
            ref = np.array([day_errors(equal, grid, truth, i) for i in idx]).reshape(-1, 3)
            if source == target:
                base[target] = (len(idx), [_nanmean(ref[:, m]) if len(idx) else float("nan") for m in range(3)])
            for mode in ((OWN,) if source == target else (WEIGHTS, FULL)):
                err = np.array([
                    day_errors(trained[source][i].borrowed() if mode == WEIGHTS else trained[source][i], grid, truth, i) for i in idx
                ]).reshape(-1, 3)
                cells = [bootstrap(err[:, m] - ref[:, m], rng) for m in range(3)]
                rows.append(Row(target, source, distances.get((target, source), 0.0), mode, len(idx), cells))
    return Result(days, rows, base)


def summarise(rows: list[Row]) -> dict[tuple[str, int], dict]:
    """Per cara × metrik: rata-rata selisih dan jumlah pasangan lebih baik / setara / lebih buruk."""
    out: dict[tuple[str, int], dict] = {}
    for mode in (OWN, WEIGHTS, FULL):
        for m in range(3):
            cells = [r.cells[m] for r in rows if r.mode == mode and np.isfinite(r.cells[m][0])]
            if not cells:
                continue
            verdicts = [verdict(c) for c in cells]
            out[(mode, m)] = {
                "mean": float(np.mean([c[0] for c in cells])), "n": len(cells),
                "better": sum(v.startswith("lebih baik") for v in verdicts),
                "worse": sum(v.startswith("lebih buruk") for v in verdicts),
            }
    return out


def _cell(cell: tuple[float, float, float]) -> str:
    mean, lo, hi = cell
    if not np.isfinite(mean):
        return "–"
    return f"{mean:+.3f} [{lo:+.3f}, {hi:+.3f}] {verdict(cell)}"


def _date(day) -> str:
    return f"{day.day} {MONTHS[day.month - 1]} {day.year}"


def render(result: Result, names: dict[str, str], now: datetime) -> str:
    local = now.astimezone(WIB)
    out = [f"# Uji transfer antarstasiun — {_date(local)} {local:%H:%M} WIB", ""]
    if not result.rows or not any(r.n_days >= MIN_PAIRED_DAYS for r in result.rows):
        return "\n".join([*out, "Data belum cukup: butuh minimal dua stasiun dengan hari uji yang sama.", ""])
    summary = summarise(result.rows)
    borrowed = [r for r in result.rows if r.mode != OWN]
    km_min, km_max = min(r.km for r in borrowed), max(r.km for r in borrowed)
    n_stations = len(result.base)
    out += [
        ("Metode: parameter blend (koreksi bias per jam, bobot, kalibrasi peluang) disetel *walk-forward* di stasiun sumber, "
         f"lalu diterapkan ke prakiraan stasiun tujuan dan dinilai dengan observasi stasiun tujuan. Jendela latih {blending.WINDOW_DAYS} hari "
         f"(minimal {blending.MIN_TRAIN_DAYS} hari) dan berakhir sehari sebelum hari uji, sama seperti blend yang berjalan. "
         "Semua angka berasal dari hari uji, jadi di luar sampel."),
        "",
        f"- Hari bersama: {_date(result.days[0])} – {_date(result.days[-1])} ({len(result.days)} hari), prakiraan sehari sebelumnya.",
        "- Pembanding: rata-rata sederhana semua model di stasiun tujuan (bobot rata, tanpa koreksi apa pun), pada hari yang sama.",
        "- Selisih = skor cara yang diuji dikurangi skor bobot rata. Negatif berarti lebih baik daripada bobot rata.",
        f"- Selang 95% dari bootstrap berpasangan per hari ({BOOTSTRAP_N} ulangan). \"Signifikan\" = selang tidak memuat nol.",
        ("- Tiga cara: **parameter sendiri** (acuan, seperti lokasi yang teramati stasiun), **pinjam bobot + kalibrasi** "
         "(tanpa koreksi bias, seperti lokasi yang diturunkan dari stasiun terdekat), dan **pinjam bobot + kalibrasi + bias**."),
        "- Observasi: METAR (suhu pada jam tepat; hujan = kode RA/DZ/TS tanpa VC). Hujan harian ≥ 1 mm, hujan 3 jam ≥ 0,5 mm.",
        f"- Jarak antarstasiun yang teruji: {km_min:.0f}–{km_max:.0f} km ({n_stations} stasiun, {len(borrowed) // 2} pasangan berarah).",
        "",
        "## Ringkasan",
        "",
        "| Cara | Metrik | Rata-rata selisih | Lebih baik (signifikan) | Setara | Lebih buruk (signifikan) | Pasangan |",
        "|---|---|---|---|---|---|---|",
    ]
    for (mode, m), s in summary.items():
        out.append(f"| {MODE_LABEL[mode]} | {METRICS[m]} | {s['mean']:+.3f} | {s['better']} | {s['n'] - s['better'] - s['worse']} | {s['worse']} | {s['n']} |")
    out += ["", *_reading(summary), "", "## Hasil per pasangan", ""]
    for target, (n_days, scores) in result.base.items():
        out += [
            f"### Tujuan: {names[target]}",
            "",
            (f"Bobot rata di stasiun ini ({n_days} hari uji): MAE suhu {scores[0]:.3f} °C, Brier 3 jam {scores[1]:.3f}, "
             f"Brier harian {scores[2]:.3f}."),
            "",
            "| Sumber parameter | Jarak (km) | Cara | MAE suhu (°C) | Brier hujan 3 jam | Brier hujan harian |",
            "|---|---|---|---|---|---|",
        ]
        mine = sorted((r for r in result.rows if r.target == target), key=lambda r: (r.km, r.mode != WEIGHTS))
        for r in mine:
            source = "stasiun ini" if r.mode == OWN else names[r.source]
            out.append(f"| {source} | {r.km:.0f} | {MODE_LABEL[r.mode]} | {_cell(r.cells[0])} | {_cell(r.cells[1])} | {_cell(r.cells[2])} |")
        out.append("")
    out += ["## Batasan", *_limits(summary, km_min, n_stations)]
    return "\n".join(out) + "\n"


def _reading(summary: dict[tuple[str, int], dict]) -> list[str]:
    """Kalimat ringkas yang seluruhnya diturunkan dari tabel ringkasan."""
    def line(mode: str, m: int) -> str:
        s = summary.get((mode, m))
        if s is None:
            return "data kurang"
        return (f"rata-rata {s['mean']:+.3f}; {s['better']} lebih baik, {s['n'] - s['better'] - s['worse']} setara, "
                f"{s['worse']} lebih buruk dari {s['n']} pasangan")

    return [
        "Cara membacanya:",
        "",
        (f"- **Suhu**, parameter sendiri: {line(OWN, 0)}. Pinjam bobot + kalibrasi: {line(WEIGHTS, 0)}. "
         f"Pinjam juga biasnya: {line(FULL, 0)}."),
        f"- **Hujan 3 jam**, parameter sendiri: {line(OWN, 1)}. Pinjam bobot + kalibrasi: {line(WEIGHTS, 1)}.",
        f"- **Hujan harian**, parameter sendiri: {line(OWN, 2)}. Pinjam bobot + kalibrasi: {line(WEIGHTS, 2)}.",
    ]


def _limits(summary: dict[tuple[str, int], dict], km_min: float, n_stations: int) -> list[str]:
    own, lent, full = (summary.get((mode, 0)) for mode in (OWN, WEIGHTS, FULL))
    out = [
        f"- Semua stasiun uji ({n_stations}) adalah bandara dataran rendah dekat pantai. Lokasi dataran tinggi dan pedalaman belum teruji.",
        (f"- Jarak terpendek antarstasiun {km_min:.0f} km. Transfer pada jarak yang lebih pendek belum pernah diukur; batas "
         "jangkauan \"diturunkan\" bersandar pada anggapan bahwa stasiun yang lebih dekat tidak lebih buruk daripada yang teruji."),
        "- Uji ini tidak mengukur radius \"teramati\": seberapa jauh observasi satu stasiun masih mewakili sekitarnya belum diuji.",
    ]
    if own and lent and full:
        if own["mean"] < 0 and lent["mean"] > own["mean"] / 2:
            out.append(
                f"- Perbaikan suhu tidak ikut berpindah. Dengan parameter sendiri MAE suhu berubah {own['mean']:+.3f} °C terhadap bobot rata; "
                f"dengan bobot pinjaman {lent['mean']:+.3f} °C, dan bila bias ikut dipinjam {full['mean']:+.3f} °C. Perbaikannya "
                "berasal dari koreksi bias setempat, jadi lokasi turunan tidak memakai koreksi bias.")
        else:
            out.append(
                f"- Suhu: parameter sendiri {own['mean']:+.3f} °C, bobot pinjaman {lent['mean']:+.3f} °C, bias pinjaman {full['mean']:+.3f} °C "
                "terhadap bobot rata.")
    out += [
        "- Periode pendek dan hanya satu musim; hasil bisa berbeda di musim kemarau.",
        "- Sumber resmi (BMKG) tidak ikut karena prakiraannya belum punya arsip.",
        "- Banyak pasangan diuji sekaligus tanpa koreksi uji ganda; satu-dua hasil \"signifikan\" bisa muncul karena kebetulan.",
    ]
    return out


def run_transfer(conn: psycopg.Connection, settings: Settings, write: bool = True, now: datetime | None = None) -> str:
    now = now or datetime.now(UTC)
    ids = load_ids(conn)
    model_ids = {m.code: ids.source[m.code] for m in settings.models}
    plans = resolve_settings(settings).plans
    sites = [loc for loc in settings.locations if plans[loc.code].coverage == OBSERVED]
    days: list | None = None
    for loc in sites:
        own = history_days(conn, ids.location[loc.code], now)
        days = own if days is None else [d for d in days if d in set(own)]
    days = days or []
    data = {
        loc.code: (load_forecast(conn, ids.location[loc.code], model_ids, days, LEAD), load_truth(conn, plans[loc.code].station, days))
        for loc in sites
    }
    stations = {loc.code: plans[loc.code].nearest for loc in sites}
    distances = {
        (a, b): distance_km(stations[a].lat, stations[a].lon, stations[b].lat, stations[b].lon)
        for a in stations for b in stations if a != b
    }
    names = {loc.code: f"{loc.name} (stasiun {stations[loc.code].icao})" for loc in sites}
    report = render(evaluate(data, distances), names, now)
    if write:
        path = ROOT / "notebooks" / f"transfer-{now.astimezone(WIB):%Y%m%d}.md"
        path.write_text(report, encoding="utf-8")
    return report
