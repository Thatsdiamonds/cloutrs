"""Uji transfer antarstasiun: parameter blend disetel di stasiun A, lalu diterapkan dan dinilai di stasiun B.

Pertanyaannya: seberapa banyak hasil verifikasi di satu stasiun masih berguna di tempat lain yang tidak punya
observasi? Jawabannya menjadi dasar tingkat jangkauan observasi (lihat `coverage.py`).
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

import numpy as np
import psycopg

from clout import blending, stats, text
from clout import blendmath as bm
from clout.backtest import history_days, result_cell
from clout.blending import Params
from clout.config import RAIN_3H_MM, RAIN_DAILY_MM, ROOT, WIB, Settings, distance_km
from clout.coverage import OBSERVED, resolve_settings
from clout.dataset import Grid, Truth, load_forecast, load_truth
from clout.db import load_ids

LEAD = 1                 # prakiraan sehari sebelumnya, lead yang sama dengan parameter blend live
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
    cells: list[stats.Comparison]               # per metrik: selisih terhadap bobot rata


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


def case_errors(params: Params, grid: Grid, truth: Truth, i: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Galat per kasus pada satu hari: suhu (24 jam), Brier blok (8), Brier harian (1). Sumber resmi tidak ikut (tidak punya arsip)."""
    b = blending.apply(params, grid.T[:, i:i + 1], grid.P[:, i:i + 1], None)
    return np.abs(b.t[0] - truth.To[i]), (b.p3[0] - truth.O3[i]) ** 2, (b.pd - truth.Od[i]) ** 2


def _errors(params: Sequence[Params | None], grid: Grid, truth: Truth, idx: np.ndarray) -> list[np.ndarray]:
    """Per metrik: galat (D, kasus) dengan parameter hari itu; NaN di luar hari `idx`."""
    out = [np.full((len(grid.days), n), np.nan) for n in (24, 8, 1)]
    for i in idx:
        for m, err in enumerate(case_errors(params[i], grid, truth, i)):
            out[m][i] = err
    return out


def _daily(err: np.ndarray, mask: np.ndarray) -> np.ndarray:
    return bm.nanmean(np.where(mask, err, np.nan), axis=1)


def evaluate(data: dict[str, tuple[Grid, Truth]], distances: dict[tuple[str, str], float], seed: int = SEED) -> Result:
    """Bandingkan tiap cara dengan bobot rata di stasiun tujuan, pada kasus yang sama untuk semua cara dan semua sumber.

    data: kode → (kisi prakiraan, observasi) pada deret hari yang sama. Selisih negatif = lebih baik dari bobot rata.
    Stasiun sumber yang parameternya hanya tersedia pada sebagian kecil hari dikeluarkan (barisnya "data kurang"),
    supaya tidak menghapus hari milik pasangan lain.
    """
    rng = np.random.default_rng(seed)
    codes = list(data)
    days = data[codes[0]][0].days if codes else []
    trained = {code: walk_params(*data[code]) for code in codes}
    ready = {code: np.array([1.0 if p is not None else np.nan for p in trained[code]]) for code in codes}
    rows: list[Row] = []
    base: dict[str, tuple[int, list[float]]] = {}
    for target in codes:
        grid, truth = data[target]
        others = {code: ready[code] for code in codes if code != target}
        shared, usable = stats.shared_cases([ready[target]], others)
        idx = np.flatnonzero(shared)
        ref = _errors([blending.equal_params(grid.models)] * len(days), grid, truth, idx)
        scored = {(target, OWN): _errors(trained[target], grid, truth, idx)}
        for source in usable:
            scored[(source, WEIGHTS)] = _errors([p and p.borrowed() for p in trained[source]], grid, truth, idx)
            scored[(source, FULL)] = _errors(trained[source], grid, truth, idx)
        # Satu topeng kasus per metrik untuk bobot rata dan semua cara di stasiun tujuan ini
        masks = [np.logical_and.reduce([np.isfinite(ref[m]), *(np.isfinite(err[m]) for err in scored.values())]) for m in range(3)]
        flat = [_daily(ref[m], masks[m]) for m in range(3)]
        base[target] = (idx.size, [float(bm.nanmean(day)) for day in flat])
        for source in codes:
            for mode in ((OWN,) if source == target else (WEIGHTS, FULL)):
                err = scored.get((source, mode))
                cells = [stats.Comparison()] * 3 if err is None else [
                    stats.compare(_daily(err[m], masks[m]) - flat[m], LEAD + 1, rng) for m in range(3)
                ]
                rows.append(Row(target, source, distances.get((target, source), 0.0), mode, 0 if err is None else idx.size, cells))
    return Result(days, rows, base)


def summarise(rows: list[Row]) -> dict[tuple[str, int], dict]:
    """Per cara × metrik: rata-rata selisih dan jumlah pasangan yang terbukti lebih baik atau lebih buruk."""
    out: dict[tuple[str, int], dict] = {}
    for mode in (OWN, WEIGHTS, FULL):
        for m in range(3):
            cells = [r.cells[m] for r in rows if r.mode == mode and r.cells[m].verdict != stats.TOO_FEW]
            if not cells:
                continue
            verdicts = [c.verdict for c in cells]
            out[(mode, m)] = {
                "mean": float(np.mean([c.mean for c in cells])), "n": len(cells),
                "better": verdicts.count(stats.BETTER), "worse": verdicts.count(stats.WORSE),
            }
    return out


def _cell(cell: stats.Comparison) -> str:
    return "–" if cell.verdict == stats.TOO_FEW else f"{result_cell(cell)}: {cell.verdict}"


def render(result: Result, names: dict[str, str], now: datetime) -> str:
    local = now.astimezone(WIB)
    out = [f"# Uji transfer antarstasiun — {text.long_date(local)} {local:%H.%M} WIB", ""]
    if not result.rows or not any(r.n_days >= stats.MIN_DAYS for r in result.rows):
        return "\n".join([*out, "Data belum cukup: butuh minimal dua stasiun dengan hari uji yang sama.", ""])
    summary = summarise(result.rows)
    borrowed = [r for r in result.rows if r.mode != OWN and r.n_days]
    if not borrowed:
        return "\n".join([*out, "Data belum cukup: butuh minimal dua stasiun dengan hari uji yang sama.", ""])
    km_min, km_max = min(r.km for r in borrowed), max(r.km for r in borrowed)
    n_stations = len(result.base)
    out += [
        ("Metode: parameter blend (koreksi bias per jam, bobot, kalibrasi peluang) disetel *walk-forward* di stasiun sumber, "
         f"lalu diterapkan ke prakiraan stasiun tujuan dan dinilai dengan observasi stasiun tujuan. Jendela latih {blending.WINDOW_DAYS} hari "
         f"(minimal {blending.MIN_TRAIN_DAYS} hari) dan berakhir sehari sebelum hari uji, sama seperti blend yang berjalan. "
         "Semua angka berasal dari hari uji, jadi di luar sampel."),
        "",
        f"- Hari bersama: {text.long_date(result.days[0])} – {text.long_date(result.days[-1])} ({len(result.days)} hari), prakiraan sehari sebelumnya.",
        "- Pembanding: rata-rata sederhana semua model di stasiun tujuan (bobot rata, tanpa koreksi apa pun), pada kasus yang sama.",
        "- Selisih = skor cara yang diuji dikurangi skor bobot rata. Negatif berarti lebih baik daripada bobot rata.",
        (f"- Uji selisih: bootstrap blok {stats.BLOCK_DAYS} hari ({stats.BOOTSTRAP_N} ulangan, selang 95% di dalam kurung) dan uji "
         "Diebold-Mariano dengan koreksi sampel kecil (nilai p). \"Signifikan\" hanya bila keduanya sepakat."),
        ("- Tiga cara: **parameter sendiri** (acuan, seperti lokasi yang teramati stasiun), **pinjam bobot + kalibrasi** "
         "(tanpa koreksi bias, seperti lokasi yang diturunkan dari stasiun terdekat), dan **pinjam bobot + kalibrasi + bias**."),
        ("- Observasi: METAR (suhu pada jam tepat; hujan = stasiun melaporkan RA atau DZ, berapa pun lebatnya; guntur tanpa hujan "
         f"tidak dihitung). Model dianggap memprakirakan hujan bila ≥ {text.num(RAIN_DAILY_MM)} mm sehari atau "
         f"≥ {text.num(RAIN_3H_MM, 1)} mm per 3 jam."),
        f"- Jarak antarstasiun yang teruji: {km_min:.0f}–{km_max:.0f} km ({n_stations} stasiun, {len(borrowed) // 2} pasangan berarah).",
        "",
        "## Ringkasan",
        "",
        "| Cara | Metrik | Rata-rata selisih | Lebih baik (signifikan) | Belum terbukti berbeda | Lebih buruk (signifikan) | Pasangan |",
        "|---|---|---|---|---|---|---|",
    ]
    for (mode, m), s in summary.items():
        out.append(f"| {MODE_LABEL[mode]} | {METRICS[m]} | {text.signed(s['mean'], 3)} | {s['better']} | {s['n'] - s['better'] - s['worse']} | {s['worse']} | {s['n']} |")
    out += ["", *_reading(summary), "", "## Hasil per pasangan", ""]
    for target, (n_days, scores) in result.base.items():
        out += [
            f"### Tujuan: {names[target]}",
            "",
            (f"Bobot rata di stasiun ini ({n_days} hari uji): MAE suhu {text.num(scores[0], 3)} °C, Brier 3 jam {text.num(scores[1], 3)}, "
             f"Brier harian {text.num(scores[2], 3)}."),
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
        return (f"rata-rata {text.signed(s['mean'], 3)}; {s['better']} lebih baik, {s['worse']} lebih buruk, "
                f"{s['n'] - s['better'] - s['worse']} belum terbukti berbeda dari {s['n']} pasangan")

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
                f"- Perbaikan suhu tidak ikut berpindah. Dengan parameter sendiri MAE suhu berubah {text.signed(own['mean'], 3)} °C terhadap bobot rata; "
                f"dengan bobot pinjaman {text.signed(lent['mean'], 3)} °C, dan bila bias ikut dipinjam {text.signed(full['mean'], 3)} °C. Perbaikannya "
                "berasal dari koreksi bias setempat, jadi lokasi turunan tidak memakai koreksi bias.")
        else:
            out.append(
                f"- Suhu: parameter sendiri {text.signed(own['mean'], 3)} °C, bobot pinjaman {text.signed(lent['mean'], 3)} °C, bias pinjaman {text.signed(full['mean'], 3)} °C "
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
        path.write_text(report, encoding="utf-8", newline="\n")
    return report
