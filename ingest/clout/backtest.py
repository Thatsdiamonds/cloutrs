"""Backtest di luar sampel: gabungan walk-forward dibanding model tunggal, rata-rata sederhana, dan klimatologi."""
from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta

import numpy as np
import psycopg

from clout import blending, stats, text
from clout import blendmath as bm
from clout.config import RAIN_3H_MM, RAIN_DAILY_MM, ROOT, WIB, Settings
from clout.dataset import Grid, Truth, load_forecast, load_truth, local_days
from clout.db import load_ids

LEADS = (1, 2)
LEAD_LABEL = {1: "sehari sebelumnya", 2: "dua hari sebelumnya"}
SEED = 20261222

T_MAE, RAIN_3H, RAIN_DAILY = "t_mae", "rain_brier_3h", "rain_brier_daily"
METRICS = {T_MAE: "MAE suhu (°C)", RAIN_3H: "Brier hujan 3 jam", RAIN_DAILY: "Brier hujan harian"}
# Kolom skor yang dihitung dari kasus tiap metrik
METRIC_COLUMNS = {
    T_MAE: ("t_mae", "t_bias", "t_mae_debiased"),
    RAIN_3H: ("rain_csi_3h", "rain_brier_3h"),
    RAIN_DAILY: ("rain_csi_daily", "rain_pod_daily", "rain_far_daily", "rain_acc_daily", "rain_brier_daily"),
}
SINGLE, MEAN, CLIMATOLOGY = "single", "ens_mean", "climatology"
REFERENCES = {SINGLE: "model tunggal terbaik", MEAN: "rata-rata semua model", CLIMATOLOGY: "klimatologi"}
RELIABILITY_EDGES = (0, 5, 20, 40, 60, 80, 95)      # persen: batas bawah kelompok pada tabel keandalan rinci


@dataclass
class Test:
    metric: str
    kind: str                   # SINGLE | MEAN | CLIMATOLOGY
    code: str                   # kode sumber pembandingnya
    result: stats.Comparison


@dataclass
class DailyCall:
    """Satu peluang hujan per hari di luar sampel dan kejadiannya, untuk memeriksa peluang dan label keyakinan."""
    days: list[date]
    prob: np.ndarray
    observed: np.ndarray
    label: list[str | None]


@dataclass
class Evaluation:
    n_test: int
    first: date | None = None
    last: date | None = None
    rain_days: int = 0
    obs_days: int = 0
    rows: dict[str, dict] = field(default_factory=dict)
    tests: list[Test] = field(default_factory=list)
    left_out: dict[str, list[str]] = field(default_factory=dict)    # metrik → model yang datanya terlalu bolong
    daily: DailyCall | None = None
    blocks: list[DailyCall] = field(default_factory=list)           # satu deret per blok 3 jam (00, 03, ...)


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


def temp_climatology(truth: Truth, gap: int) -> np.ndarray:
    """(D, 24) suhu rata-rata tiap jam dari jendela latih yang sama dengan jendela gabungan."""
    out = np.full_like(truth.To, np.nan)
    for i in range(len(out)):
        hi = max(0, i - gap)
        window = truth.To[max(0, hi - blending.WINDOW_DAYS):hi]
        if len(window) >= blending.MIN_TRAIN_DAYS:
            out[i] = bm.nanmean(window, axis=0)
    return out


def _compare_metric(
    metric: str, loss: Callable[[np.ndarray, np.ndarray], np.ndarray], obs: np.ndarray, blend: np.ndarray,
    refs: dict[str, np.ndarray], models: dict[str, np.ndarray], h: int, rng: np.random.Generator,
) -> tuple[np.ndarray, list[str], list[Test]]:
    """Semua sumber dinilai pada kasus yang persis sama: (topeng kasus, model yang ikut, hasil uji)."""
    mask, kept = stats.shared_cases([obs, blend, *refs.values()], models)

    def errors(fc: np.ndarray) -> np.ndarray:
        return np.where(mask, loss(fc, obs), np.nan)

    def by_day(err: np.ndarray) -> np.ndarray:
        return err if err.ndim == 1 else bm.nanmean(err, axis=1)

    against = [(kind, kind, fc) for kind, fc in refs.items()]
    if kept and mask.any():
        best = min(kept, key=lambda m: np.nanmean(errors(models[m])))
        against.insert(0, (SINGLE, best, models[best]))
    ours = by_day(errors(blend))
    return mask, kept, [Test(metric, kind, code, stats.compare(ours - by_day(errors(fc)), h, rng)) for kind, code, fc in against]


def evaluate(grid: Grid, truth: Truth, gap: int = 1, hind: blending.Hindcast | None = None) -> Evaluation:
    """Skor di luar sampel + uji selisih gabungan terhadap tiga pembanding, pada kasus yang sama untuk semua sumber.

    `hind` = hasil `walk_forward` dengan `gap` yang sama bila sudah dihitung.
    """
    hind = hind or blending.walk_forward(grid, truth, gap=gap)
    idx = np.flatnonzero(hind.trained)
    if idx.size == 0:
        return Evaluation(0)
    sl = slice(int(idx[0]), len(grid.days))
    days, on = grid.days[sl], hind.trained[sl]
    To = np.where(on[:, None], truth.To[sl], np.nan)
    O3 = np.where(on[:, None], truth.O3[sl], np.nan)
    Od = np.where(on, truth.Od[sl], np.nan)
    e3, ed = blending.voters(grid.P[:, sl], None)
    clim_t = temp_climatology(truth, gap)[sl]
    rng, h = np.random.default_rng(SEED), gap + 1

    def absolute(fc, obs):
        return np.abs(fc - obs)

    def squared(fc, obs):
        return (fc - obs) ** 2

    def per_model(values):
        return dict(zip(grid.models, values))

    mask_t, kept_t, tests_t = _compare_metric(
        T_MAE, absolute, To, hind.blend.t[sl], {MEAN: hind.ens.t[sl], CLIMATOLOGY: clim_t}, per_model(grid.T[:, sl]), h, rng)
    mask_3, kept_3, tests_3 = _compare_metric(
        RAIN_3H, squared, O3, hind.blend.p3[sl], {MEAN: hind.ens.p3[sl], CLIMATOLOGY: hind.clim3[sl]}, per_model(e3), h, rng)
    mask_d, kept_d, tests_d = _compare_metric(
        RAIN_DAILY, squared, Od, hind.blend.pd[sl], {MEAN: hind.ens.pd[sl], CLIMATOLOGY: hind.climd[sl]}, per_model(ed), h, rng)

    # Tabel skor memakai kasus yang sama dengan ujinya.
    full = replace(truth, To=truth.To.copy(), O3=truth.O3.copy(), Od=truth.Od.copy())
    full.To[sl], full.O3[sl], full.Od[sl] = (np.where(m, o, np.nan) for m, o in ((mask_t, To), (mask_3, O3), (mask_d, Od)))
    rows = blending.score_rows(grid, full, hind, sl)
    err = np.where(mask_t, clim_t - To, np.nan)
    if mask_t.any():
        rows[CLIMATOLOGY]["t_mae"], rows[CLIMATOLOGY]["t_bias"] = float(np.nanmean(np.abs(err))), float(np.nanmean(err))
    left_out = {}
    for metric, kept in ((T_MAE, kept_t), (RAIN_3H, kept_3), (RAIN_DAILY, kept_d)):
        left_out[metric] = [m for m in grid.models if m not in kept]
        for code in left_out[metric]:
            rows[code].update(dict.fromkeys(METRIC_COLUMNS[metric]))

    pd = np.where(on, hind.blend.pd[sl], np.nan)
    return Evaluation(
        n_test=int(on.sum()), first=days[0], last=days[-1], rain_days=int(np.nansum(Od)), obs_days=int(np.isfinite(Od).sum()),
        rows=rows, tests=[*tests_t, *tests_3, *tests_d], left_out=left_out,
        daily=DailyCall(days, pd, Od, [blending.confidence_label(c) for c in hind.blend.confd[sl]]),
        blocks=[DailyCall(days, hind.blend.p3[sl, j], O3[:, j], [None] * len(days)) for j in range(8)],
    )


# --------------------------------------------------------------------------- pemeriksaan peluang dan label

@dataclass
class Pool:
    """Prakiraan harian beberapa deret (stasiun × lead) pada kalender yang sama: (K, D)."""
    prob: np.ndarray
    observed: np.ndarray
    label: np.ndarray

    @property
    def scored(self) -> np.ndarray:
        return np.isfinite(self.prob) & np.isfinite(self.observed)


def pool(calls: list[DailyCall]) -> Pool:
    """Sejajarkan menurut tanggal, supaya hari yang sama di semua stasiun diacak bersama."""
    days = local_days(min(c.days[0] for c in calls), max(c.days[-1] for c in calls))
    at = {day: i for i, day in enumerate(days)}
    shape = (len(calls), len(days))
    out = Pool(np.full(shape, np.nan), np.full(shape, np.nan), np.full(shape, "", dtype=object))
    for k, call in enumerate(calls):
        cols = [at[d] for d in call.days]
        out.prob[k, cols], out.observed[k, cols] = call.prob, call.observed
        out.label[k, cols] = [label or "" for label in call.label]
    return out


def reliability(data: Pool, floors: tuple[int, ...], rng: np.random.Generator) -> list[tuple[int, int, float, tuple]]:
    """Per kelompok peluang terbit (persen bulat): (batas bawah, batas atas, rata-rata peluang, hasil `stats.rate`)."""
    percent = np.array([[int(text.half_up(p * 100)) if np.isfinite(p) else -1 for p in row] for row in data.prob])
    floors = tuple(sorted(floors))
    out = []
    for lo, hi in zip(floors, (*floors[1:], 101)):
        member = data.scored & (percent >= lo) & (percent < hi)
        mean = float(data.prob[member].mean()) if member.any() else float("nan")
        out.append((lo, hi - 1, mean, stats.rate(data.observed == 1, member, rng)))
    return out


def label_gap(data: Pool, rng: np.random.Generator) -> tuple[dict[str, tuple[int, float]], stats.RateGap]:
    """Porsi panggilan hujan/tidak harian yang benar per label, dan beda 'tinggi' dikurangi 'sedang'."""
    right = (data.prob >= 0.5) == (data.observed >= 0.5)
    member = {label: data.scored & (data.label == label) for label in ("tinggi", "sedang", "rendah")}
    table = {label: (int(m.sum()), float(right[m].mean()) if m.any() else float("nan")) for label, m in member.items()}
    return table, stats.rate_gap(right, member["tinggi"], member["sedang"], rng)


# --------------------------------------------------------------------------- laporan

def _fmt(v: float | None, digits: int = 2) -> str:
    return "–" if v is None or not np.isfinite(v) else text.num(v, digits)


def result_cell(c: stats.Comparison) -> str:
    """'-0,158 [-0,216; -0,098], p 0,001'."""
    if c.verdict == stats.TOO_FEW:
        return "–"
    return f"{text.signed(c.mean, 3)} [{text.signed(c.lo, 3)}; {text.signed(c.hi, 3)}], p {p_value(c.p)}"


def p_value(p: float) -> str:
    return "< 0,001" if p < 0.001 else text.num(p, 3)


def _verdict_table(results: list[tuple[str, int, Evaluation]]) -> list[str]:
    counts = Counter((t.metric, t.kind, t.result.verdict) for _, _, r in results for t in r.tests)
    out = ["| Metrik | Pembanding | " + " | ".join(v.capitalize() for v in stats.VERDICTS) + " |", "|---|---|" + "---|" * len(stats.VERDICTS)]
    for metric, name in METRICS.items():
        for kind, ref in REFERENCES.items():
            out.append(f"| {name} | {ref} | " + " | ".join(str(counts[(metric, kind, v)]) for v in stats.VERDICTS) + " |")
    return out


def _reliability_table(rows, first_column: str, name: Callable[[int, int], str]) -> list[str]:
    out = [f"| {first_column} | Kasus | Rata-rata peluang | Hujan tercatat | Selang 95% |", "|---|---|---|---|---|"]
    for lo, hi, mean, (n, share, a, b) in rows:
        interval = f"{text.percent(a)}–{text.percent(b)}" if np.isfinite(a) else "–"
        cells = (text.percent(mean), text.percent(share), interval) if n else ("–", "–", "–")
        out.append(f"| {name(lo, hi)} | {n} | " + " | ".join(cells) + " |")
    return out


def _checks(results: list[tuple[str, int, Evaluation]]) -> list[str]:
    rng = np.random.default_rng(SEED)
    everything = pool([r.daily for _, _, r in results])
    phrases = dict(text.RAIN_PHRASES)
    out = [
        "## Keandalan peluang hujan harian", "",
        ("Dari hari-hari yang diberi peluang tertentu, seberapa sering hujan benar-benar tercatat di stasiun. Semua stasiun dan kedua "
         "lead digabung; selang memakai bootstrap blok 7 hari yang mengacak hari yang sama di semua stasiun sekaligus."), "",
        *_reliability_table(reliability(everything, RELIABILITY_EDGES, rng), "Peluang terbit", lambda lo, hi: f"{lo}–{hi}%"), "",
        "Kelompok yang sama dengan frasa yang dipakai di kalimat prakiraan:", "",
        *_reliability_table(reliability(everything, tuple(phrases), rng), "Frasa", lambda lo, hi: f"{phrases[lo]} ({lo}–{hi}%)"), "",
        "Peluang per blok 3 jam, dengan cara yang sama:", "",
        *_reliability_table(reliability(pool([c for _, _, r in results for c in r.blocks]), RELIABILITY_EDGES, rng),
                            "Peluang terbit per blok", lambda lo, hi: f"{lo}–{hi}%"), "",
        "## Label keyakinan harian", "",
        "Label berguna bila panggilan hujan/tidak (peluang ≥ 50% atau tidak) lebih sering benar pada label \"tinggi\" daripada \"sedang\".",
        "Label tetap ditandai eksperimental selama hal itu belum terbukti pada semua lead.", "",
        "| Lead | Tinggi | Sedang | Rendah | Tinggi − sedang | Putusan |", "|---|---|---|---|---|---|",
    ]
    for lead in LEADS:
        calls = [r.daily for _, bucket, r in results if bucket == lead]
        if not calls:
            continue
        table, gap = label_gap(pool(calls), rng)
        cells = [f"{text.percent(acc)} benar dari {n}" if n else "–" for n, acc in table.values()]
        if np.isfinite(gap.lo):
            diff = f"{text.signed(gap.gap * 100)} poin [{text.signed(gap.lo * 100)}; {text.signed(gap.hi * 100)}]"
            verdict = "terbukti membedakan" if gap.lo > 0 else "belum terbukti membedakan"
        else:
            diff, verdict = "–", stats.TOO_FEW
        out.append(f"| {LEAD_LABEL[lead]} | " + " | ".join(cells) + f" | {diff} | {verdict} |")
    return [*out, ""]


def render(results: list[tuple[str, int, Evaluation]], stations: dict[str, str], labels: dict[str, str], now: datetime) -> str:
    """`results` = (nama lokasi, lead dalam hari, hasil), `stations` = nama lokasi → ICAO."""
    local = now.astimezone(WIB)
    out = [f"# Backtest Gabungan Clout — {text.long_date(local)} {local:%H.%M} WIB", ""]
    scored = [r for r in results if r[2].n_test]
    if not scored:
        return "\n".join([*out, "Data belum cukup untuk satu pun hari uji.", ""])
    out += [
        ("Metode: *walk-forward*. Untuk setiap hari uji, koreksi bias, bobot, dan kalibrasi disetel hanya dari "
         f"{blending.WINDOW_DAYS} hari sebelumnya (minimal {blending.MIN_TRAIN_DAYS} hari), lalu diterapkan ke hari itu. Jendela latih "
         "berakhir sejauh lead-nya (1 atau 2 hari) sebelum hari uji, seperti saat operasi nyata. Semua angka berasal dari hari uji, "
         "jadi di luar sampel."),
        "",
        "- Observasi: METAR. Suhu pada jam tepat; hujan = stasiun melaporkan hujan (RA) atau gerimis (DZ), berapa pun lebatnya.",
        "  Guntur tanpa hujan (TS) dan hujan di sekitar bandara (VC) tidak dihitung. Stasiun tidak melaporkan takaran (mm).",
        "- Prakiraan lampau: Open-Meteo Previous Runs API.",
        (f"- Model tunggal dianggap memprakirakan hujan bila takarannya ≥ {text.num(RAIN_DAILY_MM)} mm sehari atau "
         f"≥ {text.num(RAIN_3H_MM, 1)} mm per blok 3 jam."),
        ("- Brier model tunggal dihitung dari prakiraan ya/tidak (0 atau 1), Brier Gabungan Clout dari peluang; perbandingan ini "
         "menguntungkan Gabungan Clout. Pembanding yang adil untuk peluang adalah rata-rata semua model dan klimatologi."),
        ("- Klimatologi, dari jendela latih yang sama: suhu rata-rata tiap jam, porsi hari hujan, dan porsi hujan tiap blok 3 jam menurut "
         "jamnya (disusutkan ke porsi semua blok karena satu blok hanya punya ±30 hari contoh)."),
        "- Model tunggal \"terbaik\" dipilih setelah melihat hasil uji, jadi pembandingnya sengaja dibuat menguntungkan model tunggal.",
        (f"- Semua sumber dinilai pada kasus yang sama. Model yang datanya kurang dari {text.percent(stats.MIN_COVERAGE)} kasus tidak "
         "ikut dibandingkan dan tidak mengurangi kasus sumber lain."),
        (f"- Uji selisih: bootstrap blok {stats.BLOCK_DAYS} hari ({stats.BOOTSTRAP_N} ulangan) dan uji Diebold-Mariano dengan koreksi "
         "sampel kecil (Student t). \"Signifikan\" hanya bila keduanya sepakat."),
        "",
        "## Ringkasan", "",
        f"Jumlah kasus dari {len(scored)} kombinasi lokasi × lead; Gabungan Clout dibanding tiap pembanding:", "",
        *_verdict_table(scored), "",
        "Selisih = skor Gabungan Clout dikurangi pembanding (negatif = Gabungan Clout lebih baik), dengan selang 95% bootstrap:", "",
        "| Lokasi | Lead | Metrik | Pembanding | Selisih | Putusan |", "|---|---|---|---|---|---|",
    ]
    for name, lead, res in scored:
        for t in res.tests:
            ref = f"{labels[t.code]} (terbaik)" if t.kind == SINGLE else REFERENCES[t.kind]
            out.append(f"| {name} | {lead} hari | {METRICS[t.metric]} | {ref} | {result_cell(t.result)} | {t.result.verdict} |")
    out += ["", *_checks(scored)]
    for name, lead, res in results:
        out += [f"## {name} — stasiun {stations[name]}, prakiraan {LEAD_LABEL[lead]}", ""]
        if not res.n_test:
            out += ["Data belum cukup untuk hari uji.", ""]
            continue
        out += [
            (f"Hari uji: {text.long_date(res.first)} – {text.long_date(res.last)} ({res.n_test} hari; hujan tercatat pada "
             f"{res.rain_days} dari {res.obs_days} hari yang teramati)."),
            "",
            "| Sumber | MAE suhu | Bias | MAE tanpa bias | CSI harian | FAR harian | Brier harian | CSI 3 jam | Brier 3 jam |",
            "|---|---|---|---|---|---|---|---|---|",
        ]
        models = [c for c in res.rows if c not in ("blend", MEAN, CLIMATOLOGY, "bmkg")]
        models.sort(key=lambda m: (res.rows[m]["t_mae"] is None, res.rows[m]["t_mae"] or 0))
        for code in [*models, MEAN, "blend", CLIMATOLOGY]:
            r = res.rows[code]
            label = f"**{labels[code]}**" if code == "blend" else labels[code]
            out.append(
                f"| {label} | {_fmt(r['t_mae'])} | {_fmt(r['t_bias'])} | {_fmt(r['t_mae_debiased'])} | {_fmt(r['rain_csi_daily'])} | "
                f"{_fmt(r['rain_far_daily'])} | {_fmt(r['rain_brier_daily'], 3)} | {_fmt(r['rain_csi_3h'])} | {_fmt(r['rain_brier_3h'], 3)} |"
            )
        out.append("")
        for metric, codes in res.left_out.items():
            if codes:
                out += [f"Tidak ikut dibandingkan untuk {METRICS[metric]} karena datanya kurang: {', '.join(labels[c] for c in codes)}.", ""]
    out += [
        "## Batasan",
        "- Periode pendek (±2 bulan) dan hanya awal musim hujan; 4 stasiun bandara.",
        "- \"Belum terbukti berbeda\" bukan berarti terbukti sama: dengan sampel sekecil ini selisih yang kecil tidak terlihat.",
        f"- {sum(len(r.tests) for *_, r in scored)} uji dijalankan tanpa koreksi uji ganda; satu-dua hasil \"signifikan\" bisa muncul karena kebetulan.",
        "- Lead dari Previous Runs API bersifat nominal (run sekitar 1 atau 2 hari sebelum waktu berlaku).",
        "- Keputih diverifikasi dengan Juanda (±10 km). Lokasi tanpa observasi tidak diuji.",
        "- BMKG belum ikut diuji karena arsip prakiraannya baru mulai dikumpulkan.",
        "- Rumus keyakinan masih heuristik; tabel label keyakinan di atas adalah satu-satunya validasinya.",
    ]
    return "\n".join(out) + "\n"


def run_backtest(conn: psycopg.Connection, settings: Settings, write: bool = True, now: datetime | None = None) -> str:
    now = now or datetime.now(UTC)
    ids = load_ids(conn)
    model_ids = {m.code: ids.source[m.code] for m in settings.models}
    results, stations = [], {}
    for loc in settings.locations:
        if not loc.station:
            continue
        stations[loc.name] = loc.station
        days = history_days(conn, ids.location[loc.code], now)
        truth = load_truth(conn, loc.station, days)
        for lead in LEADS:
            grid = load_forecast(conn, ids.location[loc.code], model_ids, days, lead)
            results.append((loc.name, lead, evaluate(grid, truth, gap=lead)))
    report = render(results, stations, {s.code: s.label for s in settings.sources}, now)
    if write:
        path = ROOT / "notebooks" / f"backtest-{now.astimezone(WIB):%Y%m%d}.md"
        path.write_text(report, encoding="utf-8", newline="\n")
    return report
