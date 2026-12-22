/**
 * Payload `analysis` SIMULASI (kontrak 3.11). Prakiraan lampau, pengamatan, dan skornya dihitung dari
 * "kebenaran" dan model simulasi yang sama dengan payload lain, jadi angkanya saling cocok
 * (mis. jumlah empat sel kontingensi = n, `blocks_3h.rain_prob` = milik `forecast`).
 */
import type {
	AnalysisData,
	AnalysisExtra,
	AnalysisMethod,
	AnalysisRun,
	AnalysisStation,
	AnalysisVerification,
	Bit,
	CalibrationBin,
	Contingency,
	Evaluation,
	EvaluationMetric,
	EvaluationVerdict,
	ExtraVar,
	HourlyStat,
	Lead,
	Location,
	Matrix,
	N,
	Reliability,
	ScoreDetail,
	WindRose
} from '../types';
import {
	blendAt,
	blockStart,
	clampProb,
	confidenceAt,
	findLoc,
	hash,
	isoDay,
	localHour,
	MOCK_MODELS,
	modelP,
	modelT,
	obsReport,
	r1,
	r2,
	r3,
	rainProbBlock,
	rnd,
	site,
	smooth,
	truthP,
	truthRh,
	truthT,
	truthTcc,
	truthWd,
	truthWs,
	weighted,
	weightsFor,
	type FixtureOptions,
	type ModelDef,
	type Site,
	type Weights
} from './fixtures';

const H = 3600;
const OFFSET = 25200;
const LEADS: Lead[] = ['d0', 'd1', 'd2'];
/** hari dengan arsip prakiraan dan pengamatan; hari uji dimulai setelah hari latih minimal */
const ARCHIVE_DAYS = 74;
/** Pengertian "hujan" berubah pada saat ini; peluang yang terbit sebelumnya tidak dikirim. */
const RAIN_DEFINITION_SINCE = Date.UTC(2026, 11, 23) / 1000;

const METHOD: AnalysisMethod = {
	window_days: 30,
	min_train_days: 10,
	rain_block_mm: 0.5,
	rain_day_mm: 1,
	min_hours_day: 22,
	min_reports_day: 20,
	min_reports_block: 2,
	bias_shrink: 5,
	calibration_strength: 6,
	bootstrap_block_days: 7,
	bootstrap_n: 4000,
	alpha: 0.05,
	confidence: { status: 'experimental', high: 0.66, mid: 0.4, agreement_weight: 0.6, history_weight: 0.4, spread_zero_c: 2, mae_zero_c: 2, brier_zero: 0.25, borrowed_factor: 0.5 }
};

/* ---------- alat kecil ---------- */

const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
const meanOr = (v: readonly number[], round: (x: number) => number): N => (v.length ? round(mean(v)) : null);
const present = (v: readonly N[]): number[] => v.filter((x): x is number => x !== null);
const quantile = (sorted: readonly number[], q: number): number => {
	const x = (sorted.length - 1) * q;
	const i = Math.floor(x);
	return sorted[i] + ((sorted[i + 1] ?? sorted[i]) - sorted[i]) * (x - i);
};

function dewPoint(t: number, rh: number): number {
	const g = Math.log(Math.max(1, rh) / 100) + (17.625 * t) / (243.04 + t);
	return (243.04 * g) / (17.625 - g);
}

/** Indeks panas NWS (Rothfusz); di bawah 80 °F rumus sederhana Steadman. */
function heatIndex(tc: number, rh: number): number {
	const t = tc * 1.8 + 32;
	let f = 0.5 * (t + 61 + (t - 68) * 1.2 + rh * 0.094);
	if ((f + t) / 2 >= 80) {
		f = -42.379 + 2.04901523 * t + 10.14333127 * rh - 0.22475541 * t * rh - 0.00683783 * t * t - 0.05481717 * rh * rh + 0.00122874 * t * t * rh + 0.00085282 * t * rh * rh - 0.00000199 * t * t * rh * rh;
	}
	return (f - 32) / 1.8;
}

// nilai per model dengan rumus yang sama seperti deret di `compare`
const mRh = (s: Site, m: ModelDef, h: number): number => Math.round(truthRh(s, h) + smooth(s.seed + hash(m.id) + 3, h, 6) * 6);
const mWs = (s: Site, m: ModelDef, h: number): number => r1(Math.max(0, truthWs(s, h) + smooth(s.seed + hash(m.id) + 7, h, 5) * 3));
const mWd = (s: Site, m: ModelDef, h: number): number => Math.round((truthWd(s, h) + smooth(s.seed + hash(m.id) + 11, h, 6) * 40 + 360) % 360);
const mTcc = (s: Site, m: ModelDef, h: number): number => Math.round(Math.min(100, Math.max(0, truthTcc(s, h) + smooth(s.seed + hash(m.id) + 9, h, 5) * 15)));

/* variabel tambahan: tidak semua model punya semuanya, sama seperti sumber aslinya */
const NO_VAR: Partial<Record<ExtraVar, string[]>> = {
	gust: ['ecmwf_aifs025_single'],
	cape: ['ecmwf_aifs025_single'],
	vis: ['icon_global', 'meteofrance_arpege_world', 'ecmwf_aifs025_single']
};
const VIS_CAP = 10_000;
const truthPmsl = (s: Site, h: number): number => 1010 + 1.6 * Math.cos(((localHour(h) - 9.5) / 12) * 2 * Math.PI) + smooth(s.seed + 401, h, 60) * 2;
/** pagi berkabut tipis, siang jernih */
const truthVis = (s: Site, h: number): number => Math.max(800, 12_000 - 7000 * Math.max(0, Math.cos(((localHour(h) - 5) / 24) * 2 * Math.PI)) + smooth(s.seed + 402, h, 5) * 3000);
const obsQnh = (s: Site, h: number): number => Math.floor(truthPmsl(s, h));
const obsVis = (s: Site, h: number): number => Math.min(VIS_CAP, Math.round(truthVis(s, h) / 1000) * 1000);
const pct100 = (x: number): number => Math.round(Math.min(100, Math.max(0, x)));
const X_VALUE: Record<ExtraVar, (s: Site, m: ModelDef, h: number) => number> = {
	pmsl: (s, m, h) => r1(truthPmsl(s, h) + smooth(s.seed + hash(m.id) + 21, h, 9) * 0.8),
	gust: (s, m, h) => r1(mWs(s, m, h) * 1.7 + 4),
	vis: (s, m, h) => Math.round((truthVis(s, h) + 9000 + smooth(s.seed + hash(m.id) + 22, h, 6) * 6000) / 20) * 20,
	cape: (s, m, h) => Math.round(Math.max(0, (900 + 700 * Math.sin(((localHour(h) - 9) / 24) * 2 * Math.PI)) * (0.4 + (hash(m.id) % 5) * 0.6)) / 10) * 10,
	lcc: (s, m, h) => pct100(mTcc(s, m, h) * 0.5 + smooth(s.seed + hash(m.id) + 23, h, 6) * 30),
	mcc: (s, m, h) => pct100(mTcc(s, m, h) * 0.6 + smooth(s.seed + hash(m.id) + 24, h, 6) * 35),
	hcc: (s, m, h) => pct100(mTcc(s, m, h) * 1.1 + smooth(s.seed + hash(m.id) + 25, h, 6) * 20)
};
const xValue = (k: ExtraVar, s: Site, m: ModelDef, h: number): N => (NO_VAR[k]?.includes(m.id) ? null : X_VALUE[k](s, m, h));

/** prakiraan lampau menurut jaraknya: makin jauh, makin menyimpang */
const pastT = (s: Site, m: ModelDef, h: number, li: number): number => modelT(s, m, h) + li * 0.35 * smooth(s.seed + hash(m.id) + 200 + li, h, 7);
const pastP = (s: Site, m: ModelDef, h: number, li: number): number => modelP(s, m, h) * Math.max(0, 1 + li * 0.5 * smooth(s.seed + hash(m.id) + 300 + li, h, 6));

/* ---------- mawar angin ---------- */

const EDGES = [0.9, 5.5, 11.9, 19.6, 28.4, 38.8];

function windRose(from: number, to: number, samples: ReadonlyArray<{ ws: N; wd: N }>): WindRose {
	const counts = EDGES.map(() => Array<number>(12).fill(0));
	let calm = 0;
	let variable = 0;
	for (const x of samples) {
		if (x.ws === null) continue;
		const cls = EDGES.findLastIndex((e) => (x.ws as number) >= e);
		if (cls < 0) calm++;
		else if (x.wd === null) variable++;
		else counts[cls][Math.round(x.wd / 30) % 12]++;
	}
	return { from, to, sectors: Array.from({ length: 12 }, (_, i) => i * 30), edges_kmh: EDGES, counts, calm, variable, n: counts.flat().reduce((a, b) => a + b, 0) + calm + variable };
}

/* ---------- arsip dan skor ---------- */

interface DayCase {
	date: string;
	from: number;
	/** suhu dan hujan stasiun per jam, 24 slot */
	tObs: N[];
	wet: Bit;
	blockWet: Bit[];
}

interface LeadCase {
	/** [sumber][hari][jam] galat suhu; urut blend, ens_mean, climatology, model */
	err: N[][][];
	/** [blend, ens, klim][hari] */
	pDay: number[][];
	/** [blend, ens, klim][hari][blok] */
	pBlock: number[][][];
	/** [model][hari] mm */
	mm: number[][];
	/** [model][hari][blok] mm */
	mmBlock: number[][][];
}

function observedDays(s: Site, day0: number): DayCase[] {
	return Array.from({ length: ARCHIVE_DAYS }, (_, i) => {
		const from = day0 - (ARCHIVE_DAYS - i) * 86400;
		const hours = Array.from({ length: 24 }, (_, k) => from / H + k + 1);
		const reports = hours.map((h) => obsReport(s, h));
		const blockWet = Array.from({ length: 8 }, (_, b): Bit => (reports.slice(b * 3, b * 3 + 3).some((r) => r?.rain === 1) ? 1 : 0));
		return { date: isoDay(from), from, tObs: reports.map((r) => r?.t ?? null), wet: blockWet.includes(1) ? 1 : 0, blockWet };
	});
}

function leadCases(s: Site, w: Weights, models: readonly ModelDef[], days: readonly DayCase[], li: number): LeadCase {
	const clim = Array.from({ length: 24 }, (_, k) => mean(present(days.map((d) => d.tObs[k]))));
	const climBlock = Array.from({ length: 8 }, (_, b) => mean(days.map((d) => d.blockWet[b] as number)));
	const climDay = mean(days.map((d) => d.wet as number));
	const n = models.length;
	const err: N[][][] = Array.from({ length: 3 + n }, () => []);
	const mm: number[][] = models.map(() => []);
	const mmBlock: number[][][] = models.map(() => []);
	const pDay: number[][] = [[], [], []];
	const pBlock: number[][][] = [[], [], []];
	for (const d of days) {
		const h0 = d.from / H + 1;
		const t = models.map((m) => Array.from({ length: 24 }, (_, k) => pastT(s, m, h0 + k, li)));
		const p = models.map((m) => Array.from({ length: 8 }, (_, b) => pastP(s, m, h0 + b * 3, li) + pastP(s, m, h0 + b * 3 + 1, li) + pastP(s, m, h0 + b * 3 + 2, li)));
		const rows = [Array.from({ length: 24 }, (_, k) => models.reduce((a, m, i) => a + (w.t[m.id] ?? 0) * (t[i][k] - m.bias), 0)), Array.from({ length: 24 }, (_, k) => mean(t.map((x) => x[k]))), clim, ...t];
		rows.forEach((r, i) => err[i].push(r.map((v, k) => (d.tObs[k] === null ? null : v - (d.tObs[k] as number)))));
		const sums = p.map((x) => x.reduce((a, b) => a + b, 0));
		sums.forEach((v, i) => mm[i].push(v));
		p.forEach((v, i) => mmBlock[i].push(v));
		const vote = (x: readonly number[], limit: number, weight: (m: ModelDef) => number): number => clampProb(models.reduce((a, m, i) => a + (x[i] >= limit ? weight(m) : 0), 0));
		const wr = (m: ModelDef): number => w.rain[m.id] ?? 0;
		const eq = (): number => 1 / n;
		pDay[0].push(vote(sums, METHOD.rain_day_mm, wr));
		pDay[1].push(vote(sums, METHOD.rain_day_mm, eq));
		pDay[2].push(climDay);
		const perBlock = (weight: (m: ModelDef) => number) => Array.from({ length: 8 }, (_, b) => vote(p.map((x) => x[b]), METHOD.rain_block_mm, weight));
		pBlock[0].push(perBlock(wr));
		pBlock[1].push(perBlock(eq));
		pBlock[2].push(climBlock);
	}
	return { err, pDay, pBlock, mm, mmBlock };
}

function contingency(pairs: ReadonlyArray<readonly [boolean, Bit]>): Contingency {
	const c: Contingency = { n: 0, hits: 0, misses: 0, false_alarms: 0, correct_negatives: 0, freq_bias: null, ets: null };
	for (const [yes, obs] of pairs) {
		if (obs === null) continue;
		c.n++;
		if (yes) obs ? c.hits++ : c.false_alarms++;
		else obs ? c.misses++ : c.correct_negatives++;
	}
	const wet = c.hits + c.misses;
	if (wet) c.freq_bias = r2((c.hits + c.false_alarms) / wet);
	const chance = c.n ? (wet * (c.hits + c.false_alarms)) / c.n : 0;
	const den = c.hits + c.misses + c.false_alarms - chance;
	if (den > 0) c.ets = r2((c.hits - chance) / den);
	return c;
}

const brier = (p: readonly number[], obs: readonly Bit[]): number => mean(p.map((x, i) => (x - (obs[i] as number)) ** 2));

function calibrationBins(p: readonly number[], obs: readonly Bit[]): CalibrationBin[] {
	const base = mean(obs as number[]);
	return Array.from({ length: 5 }, (_, i) => {
		const lo = i / 5;
		const hi = (i + 1) / 5;
		const hit = p.map((x, j) => [x, j] as const).filter(([x]) => x >= lo && (x < hi || i === 4));
		const o = hit.map(([, j]) => obs[j] as number);
		const x = (hit.reduce((a, [v]) => a + v, 0) + METHOD.calibration_strength * (lo + 0.1)) / (hit.length + METHOD.calibration_strength);
		const y = (o.reduce((a, b) => a + b, 0) + METHOD.calibration_strength * (0.5 * base + 0.5 * (lo + 0.1))) / (o.length + METHOD.calibration_strength);
		return { lo: r1(lo), hi: r1(hi), n: o.length, observed: o.length ? r3(mean(o)) : null, x: r3(x), y: r3(y) };
	});
}

function reliabilityBins(p: readonly number[], obs: readonly Bit[]): Reliability['bins'] {
	const edges = [0, 5, 15, 25, 40, 60, 80, 101];
	return edges.slice(0, -1).flatMap((lo, i) => {
		const hi = edges[i + 1] - 1;
		const idx = p.map((x, j) => (Math.round(x * 100) >= lo && Math.round(x * 100) <= hi ? j : -1)).filter((j) => j >= 0);
		if (!idx.length) return [];
		const o = mean(idx.map((j) => obs[j] as number));
		const half = 1.96 * Math.sqrt((o * (1 - o)) / idx.length);
		const ci = idx.length >= 10 && o > 0 && o < 1;
		return [{ lo, hi, n: idx.length, mean_prob: r2(mean(idx.map((j) => p[j]))), observed: r2(o), ci_lo: ci ? r2(Math.max(0, o - half)) : null, ci_hi: ci ? r2(Math.min(1, o + half)) : null }];
	});
}

/** pendekatan sebaran normal, cukup untuk data simulasi */
function compareDays(metric: EvaluationMetric, against: 'single' | 'ens_mean' | 'climatology', id: string, diffs: readonly number[]): Evaluation['tests'][number] {
	const d = mean(diffs);
	const se = Math.sqrt(mean(diffs.map((x) => (x - d) ** 2)) / diffs.length) * 1.3;
	const z = se > 0 ? Math.abs(d) / se : 0;
	const p = Math.min(1, 2 * Math.exp(-0.717 * z - 0.416 * z * z) * 0.5);
	const lo = d - 1.96 * se;
	const hi = d + 1.96 * se;
	const verdict: EvaluationVerdict = hi < 0 && p < METHOD.alpha ? 'better' : lo > 0 && p < METHOD.alpha ? 'worse' : 'unproven';
	return { metric, against, id, diff: r3(d), lo: r3(lo), hi: r3(hi), p: Math.round(p * 1e4) / 1e4, n_days: diffs.length, verdict };
}

function evaluationOf(lead: Lead, days: readonly DayCase[], c: LeadCase, ids: string[]): Evaluation {
	const from = METHOD.min_train_days;
	const idx = days.map((_, i) => i).slice(from);
	const test = idx.map((i) => days[i]);
	const obsDay = test.map((d) => d.wet);
	const sources = ids.length;
	const hourErr = (i: number, k: number): number[] => present(idx.map((d) => c.err[i][d][k]));
	const dayMae = (i: number, d: number): N => meanOr(present(c.err[i][d]).map(Math.abs), r2);
	const share = (k: 0 | 1 | 2 | number, d: number): number => (k < 3 ? c.pDay[k][d] : c.mm[k - 3][d] >= METHOD.rain_day_mm ? 1 : 0);
	const blockShare = (k: number, d: number, b: number): number => (k < 3 ? c.pBlock[k][d][b] : c.mmBlock[k - 3][d][b] >= METHOD.rain_block_mm ? 1 : 0);
	const all = Array.from({ length: sources }, (_, k) => k);
	const tDaily = all.map((k) => idx.map((d) => mean(present(c.err[k][d]).map(Math.abs))));
	const bDaily = all.map((k) => idx.map((d) => (share(k, d) - (days[d].wet as number)) ** 2));
	const bBlock = all.map((k) => idx.map((d) => mean(days[d].blockWet.map((o, b) => (blockShare(k, d, b) - (o as number)) ** 2))));
	const best = (v: number[][]): number => 3 + v.slice(3).reduce((a, r, i, l) => (mean(r) < mean(l[a]) ? i : a), 0);
	const tests = (
		[
			['t_mae', tDaily],
			['rain_brier_3h', bBlock],
			['rain_brier_daily', bDaily]
		] as Array<[EvaluationMetric, number[][]]>
	).flatMap(([metric, v]) =>
		([['single', best(v)], ['ens_mean', 1], ['climatology', 2]] as Array<['single' | 'ens_mean' | 'climatology', number]>).map(([against, k]) =>
			compareDays(metric, against, ids[k], v[0].map((x, i) => x - v[k][i]))
		)
	);
	const roll = (v: number[][]): Matrix => v.map((r) => r.slice(METHOD.window_days - 1).map((_, i) => r3(mean(r.slice(i, i + METHOD.window_days)))));
	const rolled = test.slice(METHOD.window_days - 1).map((d) => d.date);
	return {
		lead,
		n_test: test.length,
		from: test[0].date,
		to: test[test.length - 1].date,
		rain_days: obsDay.filter((o) => o === 1).length,
		obs_days: obsDay.length,
		tests,
		left_out: { t_mae: [], rain_brier_3h: [], rain_brier_daily: [] },
		ids,
		by_hour: {
			mae: all.map((i) => Array.from({ length: 24 }, (_, k) => meanOr(hourErr(i, k).map(Math.abs), r2))),
			bias: all.map((i) => Array.from({ length: 24 }, (_, k) => meanOr(hourErr(i, k), r2))),
			n: all.map((i) => Array.from({ length: 24 }, (_, k) => hourErr(i, k).length))
		},
		by_block: {
			n: Array(8).fill(test.length),
			observed: Array.from({ length: 8 }, (_, b) => r2(mean(test.map((d) => d.blockWet[b] as number)))),
			mean_prob: Array.from({ length: 8 }, (_, b) => r2(mean(idx.map((d) => c.pBlock[0][d][b])))),
			brier: Object.fromEntries((['blend', 'ens_mean', 'climatology'] as const).map((key, k) => [key, Array.from({ length: 8 }, (_, b) => r3(brier(idx.map((d) => c.pBlock[k][d][b]), test.map((d) => d.blockWet[b]))))])) as Evaluation['by_block']['brier']
		},
		by_day: {
			dates: test.map((d) => d.date),
			n_hours: test.map((d) => present(d.tObs).length),
			t_mae: all.map((i) => idx.map((d) => dayMae(i, d))),
			rain_obs: obsDay,
			rain_prob: { blend: idx.map((d) => r2(c.pDay[0][d])), ens_mean: idx.map((d) => r2(c.pDay[1][d])), climatology: idx.map((d) => r2(c.pDay[2][d])) },
			rain_model: c.mm.map((r) => idx.map((d): Bit => (r[d] >= METHOD.rain_day_mm ? 1 : 0)))
		},
		rolling: { dates: rolled, n_days: rolled.map(() => METHOD.window_days), t_mae: roll(tDaily), brier_daily: roll(bDaily), brier_3h: roll(bBlock) }
	};
}

function correlation(c: LeadCase, nModels: number): AnalysisVerification['error_corr'] {
	const flat = Array.from({ length: nModels }, (_, m) => {
		const rows = c.err[3 + m];
		const byHour = Array.from({ length: 24 }, (_, k) => mean(present(rows.map((d) => d[k]))));
		return rows.flatMap((d) => d.flatMap((v, k) => (v === null ? [] : [v - byHour[k]])));
	});
	const dot = (a: number[], b: number[]): number => a.reduce((x, v, i) => x + v * b[i], 0);
	return { n_hours: flat[0].length, r: flat.map((a) => flat.map((b) => r2(dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b))))) };
}

interface Archive {
	days: DayCase[];
	cases: LeadCase[];
}
/** Arsip satu stasiun tidak berubah dalam sehari, dan dipakai ulang oleh lokasi yang meminjamnya. */
const ARCHIVES = new Map<string, Archive>();

function archiveOf(src: Location, w: Weights, models: readonly ModelDef[], day0: number): Archive {
	const key = `${src.id}:${day0}:${Object.keys(w.t).length}`;
	let a = ARCHIVES.get(key);
	if (!a) {
		const s = site(src);
		const days = observedDays(s, day0);
		a = { days, cases: LEADS.map((_, li) => leadCases(s, w, models, days, li)) };
		if (ARCHIVES.size > 12) ARCHIVES.clear();
		ARCHIVES.set(key, a);
	}
	return a;
}

function verificationOf(loc: Location, o: FixtureOptions, models: readonly ModelDef[], day0: number): AnalysisVerification | null {
	if (loc.coverage === 'none') return null;
	const src = loc.verified ? loc : (findLoc(loc.weights_from ?? '') ?? loc);
	if (!src.station) return null;
	const w = weightsFor(o);
	const { days, cases } = archiveOf(src, w, models, day0);
	const win = days.slice(-METHOD.window_days);
	const off = days.length - win.length;
	const wetDay = win.map((d) => d.wet);
	const wetBlock = win.flatMap((d) => d.blockWet);
	const ids = ['blend', 'ens_mean', 'climatology', ...models.map((m) => m.id)];
	const climB = { day: brier(win.map(() => mean(wetDay as number[])), wetDay), block: brier(win.flatMap((d) => d.blockWet.map((_, b) => mean(win.map((x) => x.blockWet[b] as number)))), wetBlock) };

	const leads = LEADS.map((lead, li): AnalysisVerification['leads'][number] => {
		const c = cases[li];
		const pd = c.pDay[0].slice(off);
		const pb = c.pBlock[0].slice(off).flat();
		const detail = (id: string, err: N[][] | null, day: number[] | null, block: number[] | null): ScoreDetail => {
			const e = err ? present(err.slice(off).flat()).sort((a, b) => a - b) : [];
			return {
				id,
				n_hours: e.length,
				t_rmse: e.length ? r2(Math.sqrt(mean(e.map((x) => x * x)))) : null,
				t_err_q: e.length ? ([0.05, 0.25, 0.5, 0.75, 0.95].map((q) => r2(quantile(e, q))) as [number, number, number, number, number]) : null,
				daily: contingency(day ? day.map((p, i) => [p >= 0.5, wetDay[i]] as const) : []),
				block: contingency(block ? block.map((p, i) => [p >= 0.5, wetBlock[i]] as const) : []),
				bss_daily: day && climB.day ? r2(1 - brier(day, wetDay) / climB.day) : null,
				bss_block: block && climB.block ? r2(1 - brier(block, wetBlock) / climB.block) : null
			};
		};
		const modelDay = (i: number): number[] => c.mm[i].slice(off).map((x) => (x >= METHOD.rain_day_mm ? 1 : 0));
		const modelBlock = (i: number): number[] => c.mmBlock[i].slice(off).flatMap((x) => x.map((v) => (v >= METHOD.rain_block_mm ? 1 : 0)));
		return {
			lead,
			in_use: li > 0,
			tuned: true,
			window_from: win[0].date,
			window_to: win[win.length - 1].date,
			n_days: win.length,
			voter_ids: [...models.map((m) => m.id), 'bmkg'],
			weights: { t: models.map((m) => w.t[m.id] ?? 0), rain_block: [...models.map((m) => w.rain[m.id] ?? 0), 0], rain_daily: [...models.map((m) => w.rain[m.id] ?? 0), 0] },
			t_mae_fit: models.map((m, i) => meanOr(present(c.err[3 + i].slice(off).flat()).map((e) => Math.abs(e - m.bias)), r2)),
			blend_fit: { t_mae: meanOr(present(c.err[0].slice(off).flat()).map(Math.abs), r2), brier_block: r3(brier(pb, wetBlock)), brier_daily: r3(brier(pd, wetDay)) },
			rain_rate: { block: r2(mean(wetBlock as number[])), daily: r2(mean(wetDay as number[])), by_block: Array.from({ length: 8 }, (_, b) => r2(mean(win.map((d) => d.blockWet[b] as number)))) },
			bias: models.map((_, i) => Array.from({ length: 24 }, (_, k) => {
				const e = present(c.err[3 + i].slice(off).map((d) => d[k]));
				return r2(e.reduce((a, b) => a + b, 0) / (e.length + METHOD.bias_shrink));
			})),
			bias_n: models.map((_, i) => Array.from({ length: 24 }, (_, k) => present(c.err[3 + i].slice(off).map((d) => d[k])).length)),
			calibration: { block: calibrationBins(pb, wetBlock), daily: calibrationBins(pd, wetDay) },
			scores: [
				detail('blend', c.err[0], pd, pb),
				...models.map((m, i) => detail(m.id, c.err[3 + i], modelDay(i), modelBlock(i))),
				// BMKG hanya punya prakiraan hari yang sama
				...(li === 0 && src.adm4 !== null ? [detail('bmkg', c.err[1], null, modelBlock(0))] : []),
				detail('climatology', null, win.map(() => mean(wetDay as number[])), win.flatMap((d) => d.blockWet.map((_, b) => mean(win.map((x) => x.blockWet[b] as number)))))
			]
		};
	});

	const evaluation = ([1, 2] as const).map((li) => evaluationOf(LEADS[li], days, cases[li], ids));
	const from = days[METHOD.min_train_days].date;
	const to = days[days.length - 1].date;
	const pool = (kind: 'daily' | 'block', scope: 'here' | 'all'): Reliability => {
		const donors = scope === 'here' ? [src] : (['keputih', 'semarang', 'kulonprogo', 'banyuwangi'] as const).map((id) => findLoc(id) as Location);
		const p: number[] = [];
		const obs: Bit[] = [];
		for (const d of donors) {
			const { days: dd, cases: dc } = archiveOf(d, w, models, day0);
			for (const li of [1, 2] as const) {
				const c = dc[li];
				const t = METHOD.min_train_days;
				p.push(...(kind === 'daily' ? c.pDay[0].slice(t) : c.pBlock[0].slice(t).flat()));
				obs.push(...(kind === 'daily' ? dd.slice(t).map((x) => x.wet) : dd.slice(t).flatMap((x) => x.blockWet)));
			}
		}
		return { scope, kind, leads: ['d1', 'd2'], n_stations: donors.length, from, to, bins: reliabilityBins(p, obs) };
	};
	const at = loc.verified ? src.station.distance_km : (loc.nearest_station?.distance_km ?? src.station.distance_km);
	return {
		basis: loc.verified ? 'verified' : 'borrowed',
		measured_at: { location_id: src.id, location_name: src.name, icao: src.station.icao, station_name: src.station.name, distance_km: at },
		bias_applied: loc.verified,
		leads,
		evaluation,
		reliability: [pool('daily', 'here'), pool('block', 'here'), pool('daily', 'all'), pool('block', 'all')],
		error_corr: correlation(cases[1], models.length)
	};
}

/* ---------- stasiun ---------- */

const CODES: Array<[string, 0 | 1]> = [['HZ', 0], ['-RA', 1], ['BR', 0], ['RA', 1], ['TS', 0], ['TSRA', 1], ['VCTS', 0], ['-DZ', 1]];

function stationOf(loc: Location, h0: number, day0: number): AnalysisStation | null {
	if (loc.coverage !== 'observed' || !loc.station) return null;
	const s = site(loc);
	const from = day0 / H - ARCHIVE_DAYS * 24;
	const hours = Array.from({ length: h0 - from + 1 }, (_, i) => from + i);
	const rows = hours.flatMap((h) => {
		const r = obsReport(s, h);
		const thunder = r?.rain === 1 && truthP(s, h) > 2;
		return r ? [{ h, day: isoDay(h * H), ...r, thunder }] : [];
	});
	const dates = [...new Set(hours.map((h) => isoDay(h * H)))];
	const distinct = (x: typeof rows): number => new Set(x.map((r) => r.day)).size;
	const nums = (x: typeof rows, k: 't' | 'rh' | 'ws'): number[] => present(x.map((r) => r[k]));
	const max = (v: number[]): N => (v.length ? Math.max(...v) : null);
	const min = (v: number[]): N => (v.length ? Math.min(...v) : null);
	const byHour = Array.from({ length: 24 }, (_, k) => rows.filter((r) => localHour(r.h) === k));
	const byDay = dates.map((d) => rows.filter((r) => r.day === d));
	const full = <T>(d: typeof rows, v: T): T | null => (d.length >= METHOD.min_reports_day ? v : null);
	const recent = rows.filter((r) => r.h > h0 - 48);
	const code = (r: (typeof rows)[number]): string | null => (r.thunder ? 'TSRA' : r.rain === 1 ? '-RA' : rnd(s.seed + 131, r.h) < 0.2 ? 'HZ' : null);
	const codes = new Map<string, number>();
	for (const r of rows) {
		const c = code(r);
		if (c) codes.set(c, (codes.get(c) ?? 0) + 1);
	}
	return {
		icao: loc.station.icao,
		name: loc.station.name,
		from: from * H,
		to: rows[rows.length - 1].h * H,
		n_reports: rows.length,
		n_days: distinct(rows),
		by_hour: {
			n_reports: byHour.map((x) => x.length),
			n_days: byHour.map(distinct),
			t_mean: byHour.map((x) => meanOr(nums(x, 't'), r1)),
			t_min: byHour.map((x) => min(nums(x, 't'))),
			t_max: byHour.map((x) => max(nums(x, 't'))),
			rh_mean: byHour.map((x) => meanOr(nums(x, 'rh'), Math.round)),
			ws_mean: byHour.map((x) => meanOr(nums(x, 'ws'), r1)),
			rain_days: byHour.map((x) => distinct(x.filter((r) => r.rain === 1))),
			thunder_days: byHour.map((x) => distinct(x.filter((r) => r.thunder)))
		},
		by_month: [...new Set(dates.map((d) => d.slice(0, 7)))].map((month) => {
			const x = rows.filter((r) => r.day.startsWith(month));
			return { month, n_days: distinct(x), rain_days: distinct(x.filter((r) => r.rain === 1)), thunder_days: distinct(x.filter((r) => r.thunder)), t_mean: meanOr(nums(x, 't'), r1), t_min: min(nums(x, 't')), t_max: max(nums(x, 't')) };
		}),
		days: {
			dates,
			n_reports: byDay.map((x) => x.length),
			t_min: byDay.map((x) => full(x, min(nums(x, 't')))),
			t_max: byDay.map((x) => full(x, max(nums(x, 't')))),
			rh_mean: byDay.map((x) => full(x, meanOr(nums(x, 'rh'), Math.round))),
			ws_max: byDay.map((x) => full(x, max(nums(x, 'ws')))),
			rain_reports: byDay.map((x) => full(x, x.filter((r) => r.rain === 1).length)),
			thunder_reports: byDay.map((x) => full(x, x.filter((r) => r.thunder).length))
		},
		rose: windRose(from * H, h0 * H, rows.map((r) => ({ ws: r.ws, wd: rnd(s.seed + 133, r.h) < 0.08 ? null : r.wd }))),
		codes: [...codes].sort((a, b) => b[1] - a[1]).map(([c, n]) => ({ code: c, n, rain: CODES.find((x) => x[0] === c)?.[1] ?? 0 })),
		recent: {
			times: recent.map((r) => r.h * H),
			t: recent.map((r) => r.t),
			rh: recent.map((r) => r.rh),
			dew: recent.map((r) => (r.t !== null && r.rh !== null ? r1(dewPoint(r.t, r.rh)) : null)),
			heat: recent.map((r) => (r.t !== null && r.rh !== null ? r1(heatIndex(r.t, r.rh)) : null)),
			ws: recent.map((r) => r.ws),
			wd: recent.map((r) => (rnd(s.seed + 133, r.h) < 0.08 ? null : r.wd)),
			wx: recent.map(code),
			rain: recent.map((r) => r.rain)
		}
	};
}

/* ---------- variabel tambahan ---------- */

const SKY = ['FEW018', 'SCT020 BKN100', 'BKN016', 'NSC', 'FEW015CB SCT018'];

function extraStation(s: Site, station: AnalysisStation): NonNullable<AnalysisExtra['station']> {
	const from = station.from / H;
	const hours = Array.from({ length: station.to / H - from + 1 }, (_, i) => from + i).filter((h) => obsReport(s, h));
	const byHour = Array.from({ length: 24 }, (_, k) => hours.filter((h) => localHour(h) === k));
	const perDay = (f: (hs: number[]) => number): N[] => station.days.dates.map((d, i) => (station.days.n_reports[i] >= METHOD.min_reports_day ? f(hours.filter((h) => isoDay(h * H) === d)) : null));
	const recent = station.recent.times.map((t) => t / H);
	const sky = recent.map((h) => SKY[Math.floor(rnd(s.seed + 137, h) * SKY.length)]);
	const base = (x: string): N => {
		const feet = [...x.matchAll(/[A-Z](\d{3})/g)].map((m) => Number(m[1]) * 100);
		return feet.length ? Math.round(Math.min(...feet) * 0.3048) : null;
	};
	return {
		by_hour: { qnh_mean: byHour.map((x) => meanOr(x.map((h) => obsQnh(s, h)), r1)), vis_n: byHour.map((x) => x.length), vis_below: byHour.map((x) => x.filter((h) => obsVis(s, h) < VIS_CAP).length) },
		days: { qnh_mean: perDay((x) => r1(mean(x.map((h) => obsQnh(s, h))))), vis_min: perDay((x) => Math.min(...x.map((h) => obsVis(s, h)))) },
		recent: { qnh: recent.map((h) => obsQnh(s, h)), gust: recent.map((h) => (rnd(s.seed + 138, h) < 0.03 ? 46.3 : null)), vis: recent.map((h) => obsVis(s, h)), sky, base_m: sky.map(base) }
	};
}

function extraCheck(s: Site, station: AnalysisStation, day0: number): NonNullable<AnalysisExtra['check']> {
	const from = day0 / H - ARCHIVE_DAYS * 24 + 1;
	const hours = Array.from({ length: ARCHIVE_DAYS * 24 }, (_, i) => from + i).filter((h) => obsReport(s, h));
	const n_days = new Set(hours.map((h) => isoDay(h * H))).size;
	const rows: NonNullable<AnalysisExtra['check']>['rows'] = [];
	for (const name of ['pmsl', 'vis'] as const)
		LEADS.forEach((lead, li) => {
			for (const m of MOCK_MODELS) {
				if (NO_VAR[name]?.includes(m.id) || (name === 'vis' && li > 0 && !m.id.startsWith('ukmo'))) continue;
				const wobble = (h: number): number => li * smooth(s.seed + hash(m.id) + 210 + li, h, 7);
				const err = hours.map((h) => (name === 'pmsl' ? X_VALUE.pmsl(s, m, h) + wobble(h) * 0.4 - obsQnh(s, h) : Math.min(VIS_CAP, X_VALUE.vis(s, m, h) + wobble(h) * 500) - obsVis(s, h)));
				const round = name === 'pmsl' ? r2 : Math.round;
				rows.push({
					var: name, lead, id: m.id, n_hours: hours.length, n_days, bias: round(mean(err)), mae: round(mean(err.map(Math.abs))),
					n_below: name === 'vis' ? hours.filter((h) => obsVis(s, h) < VIS_CAP).length : null, mae_cap: name === 'vis' ? Math.round(mean(hours.map((h) => VIS_CAP - obsVis(s, h)))) : null
				});
			}
		});
	return { station: station.icao, elevation_m: 3, from: hours[0] * H, to: hours[hours.length - 1] * H, min_days: 14, rows };
}

/* ---------- payload ---------- */

export function analysis(loc: Location, o: FixtureOptions): AnalysisData {
	const s = site(loc);
	const w = weightsFor(o, loc);
	const used = weighted(w);
	const h0 = Math.floor(o.now / H);
	const day0 = Math.floor((o.now + OFFSET) / 86400) * 86400 - OFFSET;
	const ids = MOCK_MODELS.map((m) => m.id);
	const hours = Array.from({ length: 97 }, (_, i) => h0 - 24 + i);
	const beyondOne = h0 + 30;

	const series = (f: (m: ModelDef, h: number) => number): Matrix => MOCK_MODELS.map((m) => hours.map((h) => f(m, h)));
	const t = series((m, h) => r1(modelT(s, m, h)));
	const rh = series((m, h) => mRh(s, m, h));
	const dew = t.map((r, i) => r.map((v, j) => r1(dewPoint(v as number, Math.min(100, rh[i][j] as number)))));
	const heat = t.map((r, i) => r.map((v, j) => r1(heatIndex(v as number, rh[i][j] as number))));
	const usedRow = MOCK_MODELS.map((m) => used.includes(m));
	const stat = (rows: Matrix, round: (x: number) => number): HourlyStat => {
		const out: HourlyStat = { n: [], min: [], max: [], median: [], mean: [], sd: [] };
		hours.forEach((_, j) => {
			const v = present(rows.filter((_, i) => usedRow[i]).map((r) => r[j])).sort((a, b) => a - b);
			const many = v.length >= 2;
			const mu = v.length ? mean(v) : 0;
			out.n.push(v.length);
			out.min.push(many ? v[0] : null);
			out.max.push(many ? v[v.length - 1] : null);
			out.median.push(many ? round(quantile(v, 0.5)) : null);
			out.mean.push(v.length ? round(mu) : null);
			out.sd.push(many ? r2(Math.sqrt(mean(v.map((x) => (x - mu) ** 2)))) : null);
		});
		return out;
	};
	const uv = hours.map((h) => {
		const parts = used.map((m) => {
			const a = (mWd(s, m, h) * Math.PI) / 180;
			const v = mWs(s, m, h);
			return { u: -v * Math.sin(a), v: -v * Math.cos(a), x: Math.sin(a), y: Math.cos(a) };
		});
		const u = mean(parts.map((p) => p.u));
		const v = mean(parts.map((p) => p.v));
		return { u, v, speed: Math.hypot(u, v), dir: ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360, agree: Math.hypot(mean(parts.map((p) => p.x)), mean(parts.map((p) => p.y))) };
	});

	const blocks: number[] = [];
	for (let h = blockStart(h0); h < h0 + 60; h += 3) blocks.push(h);
	const blockMm = (m: ModelDef, hb: number): number => modelP(s, m, hb + 1) + modelP(s, m, hb + 2) + modelP(s, m, hb + 3);

	const dates = [0, 1, 2].map((d) => isoDay(day0 + d * 86400));
	const dayHours = [0, 1, 2].map((d) => Array.from({ length: 24 }, (_, k) => day0 / H + d * 24 + k + 1));
	const perDay = (f: (m: ModelDef, hs: number[]) => number): Matrix => MOCK_MODELS.map((m) => dayHours.map((hs) => f(m, hs)));
	const blendDay = dayHours.map((hs) => hs.map((h) => blendAt(s, w, h)));
	const dayVotes = dayHours.map((hs) => used.filter((m) => hs.reduce((a, h) => a + modelP(s, m, h), 0) >= METHOD.rain_day_mm));
	const dayProb = dayVotes.map((v, d) => {
		const p = v.reduce((a, m) => a + w.rain[m.id], 0);
		if (loc.coverage === 'none') return r2(clampProb(p));
		// batas yang sama dengan payload prakiraan: di antara blok tertinggi dan jumlah blok
		const probs = Array.from({ length: 8 }, (_, b) => rainProbBlock(s, w, dayHours[d][0] - 1 + b * 3));
		return r2(clampProb(Math.max(...probs, Math.min(p, probs.reduce((x, y) => x + y, 0)))));
	});

	const archiveDays = Array.from({ length: ARCHIVE_DAYS + 3 }, (_, i) => day0 - (ARCHIVE_DAYS - i) * 86400);
	const verification = verificationOf(loc, o, MOCK_MODELS, day0);
	const own = verification?.leads.find((l) => l.lead === 'd1') ?? null;
	const station = stationOf(loc, h0, day0);

	const runs: AnalysisRun[] = MOCK_MODELS.flatMap((m) => {
		const late = o.frozen && !used.includes(m) ? 50 : 3 + (hash(m.id) % 4);
		return Array.from({ length: 4 }, (_, k) => ({ source: m.id, issued_at: (h0 - late - k * 6) * H, issued_est: m.id !== 'icon_global', fetched_at: (h0 - k * 6) * H, n_values: 72 }));
	});
	if (loc.adm4 !== null && !o.bmkgDown) runs.push({ source: 'bmkg', issued_at: (h0 - 5) * H, issued_est: false, fetched_at: h0 * H, n_values: 24 });

	const extraRows = (k: ExtraVar): Matrix => MOCK_MODELS.map((m) => hours.map((h) => xValue(k, s, m, h)));
	const extraDay = (k: ExtraVar, f: (v: number[]) => number): Matrix => MOCK_MODELS.map((m) => dayHours.map((hs) => meanOr(NO_VAR[k]?.includes(m.id) ? [] : [f(present(hs.map((h) => xValue(k, s, m, h))))], k === 'pmsl' || k === 'gust' ? r1 : Math.round)));
	const [pmsl, gust, vis, cape, lcc, mcc, hcc] = (['pmsl', 'gust', 'vis', 'cape', 'lcc', 'mcc', 'hcc'] as const).map(extraRows);
	const low = (v: number[]): number => Math.min(...v);
	const high = (v: number[]): number => Math.max(...v);
	const extra: AnalysisExtra = {
		vis_cap_m: VIS_CAP,
		hourly: { pmsl, gust, vis, cape, lcc, mcc, hcc, stats: { pmsl: stat(pmsl, r1), gust: stat(gust, r1), vis: stat(vis, Math.round), lcc: stat(lcc, Math.round), mcc: stat(mcc, Math.round), hcc: stat(hcc, Math.round) } },
		daily: {
			pmsl_mean: extraDay('pmsl', mean), gust_max: extraDay('gust', high), vis_min: extraDay('vis', low), cape_max: extraDay('cape', high),
			lcc_mean: extraDay('lcc', mean), mcc_mean: extraDay('mcc', mean), hcc_mean: extraDay('hcc', mean)
		},
		station: station ? extraStation(s, station) : null,
		check: station ? extraCheck(s, station, day0) : null
	};
	/** baris terisi: arsip tidak punya awan per lapisan, dan jarak pandangnya hanya UKMO selain pada d0 */
	const extraFilled = (m: ModelDef, n: number, archive: boolean, lead: Lead): Record<ExtraVar, N> => {
		const has = (k: ExtraVar): number => (NO_VAR[k]?.includes(m.id) ? 0 : n);
		const cloud = archive ? 0 : n;
		return { pmsl: n, gust: has('gust'), vis: archive && lead !== 'd0' && !m.id.startsWith('ukmo') ? 0 : has('vis'), cape: has('cape'), lcc: cloud, mcc: cloud, hcc: cloud };
	};

	const nObs = station ? station.n_reports : 0;
	const probAt = (h: number, li: number): N => ((h - li * 24) * H >= RAIN_DEFINITION_SINCE ? r2(rainProbBlock(s, w, blockStart(h - 1))) : null);

	return {
		location_id: loc.id,
		model_ids: ids,
		method: METHOD,
		sources: [
			...MOCK_MODELS.map((m, i) => ({ id: m.id, label: m.label, role: 'model' as const, provider: 'open-meteo', tier: i < 5 ? ('core' as const) : ('complement' as const), resolution_km: [13, 10, 25, 13, 9, 25][i], in_blend: used.includes(m), stale_after_h: 24, drop_after_h: 48, consecutive_failures: 0 })),
			...(loc.adm4 !== null ? [{ id: 'bmkg', label: 'BMKG', role: 'official' as const, provider: 'bmkg', tier: 'none' as const, resolution_km: null, in_blend: false, stale_after_h: 24, drop_after_h: null, consecutive_failures: o.bmkgDown ? 26 : 0 }] : [])
		],
		runs,
		inventory: {
			forecasts: MOCK_MODELS.flatMap((m) =>
				LEADS.flatMap((lead) => {
					const old = ARCHIVE_DAYS * 24;
					const fresh = lead === 'd0' ? 36 : 24;
					return [
						{ source: m.id, lead, origin: 'live' as const, rows: fresh, from: (h0 - 12) * H, to: (h0 + fresh - 12) * H, filled: { t: fresh, rh: fresh, precip: fresh, ws: fresh, wd: fresh, tcc: fresh, rain: 0, ...extraFilled(m, fresh, false, lead) } },
						{ source: m.id, lead, origin: 'backfill' as const, rows: old, from: day0 - old * H, to: (h0 - 13) * H, filled: { t: old, rh: 0, precip: old, ws: 0, wd: 0, tcc: 0, rain: 0, ...extraFilled(m, old, true, lead) } }
					];
				})
			),
			observations: station ? { station: station.icao, rows: nObs, from: station.from, to: station.to, filled: { t: nObs, rh: nObs, ws: nObs, wd: Math.round(nObs * 0.92), wx: Math.round(nObs * 0.33), qnh: nObs, gust: Math.round(nObs * 0.003), vis: nObs, sky: nObs } } : null
		},
		hourly: {
			times: hours.map((h) => h * H),
			now_index: 24,
			param_lead: hours.map((h) => (h <= beyondOne ? 1 : 2)),
			stats: {
				t: stat(t, r1),
				rh: stat(rh, r1),
				precip: stat(series((m, h) => r1(modelP(s, m, h))), r2),
				ws: stat(series((m, h) => mWs(s, m, h)), r1),
				tcc: stat(series((m, h) => mTcc(s, m, h)), r1),
				dew: stat(dew, r1),
				heat: stat(heat, r1)
			},
			t_corrected: verification?.bias_applied ? MOCK_MODELS.map((m) => hours.map((h) => r1(modelT(s, m, h) - m.bias))) : null,
			dew,
			heat,
			wind: {
				u: uv.map((x) => r1(x.u)),
				v: uv.map((x) => r1(x.v)),
				speed: uv.map((x) => r1(x.speed)),
				dir: uv.map((x) => Math.round(x.dir) % 360),
				dir_agreement: uv.map((x) => r2(x.agree)),
				rose: windRose(h0 * H, (h0 + 72) * H, used.flatMap((m) => hours.filter((h) => h > h0).map((h) => ({ ws: mWs(s, m, h), wd: mWd(s, m, h) }))))
			}
		},
		blocks_3h: {
			times: blocks.map((h) => h * H),
			votes_yes: blocks.map((h) => used.filter((m) => blockMm(m, h) >= METHOD.rain_block_mm).length),
			votes_n: blocks.map(() => used.length),
			raw: blocks.map((h) => r2(used.filter((m) => blockMm(m, h) >= METHOD.rain_block_mm).reduce((a, m) => a + w.rain[m.id], 0))),
			rain_prob: blocks.map((h) => r2(rainProbBlock(s, w, h))),
			climatology: own ? blocks.map((h) => own.rain_rate.by_block[Math.floor(localHour(h) / 3)]) : null,
			param_lead: blocks.map((h) => (h <= beyondOne ? 1 : 2))
		},
		daily: {
			dates,
			hours: MOCK_MODELS.map(() => [24, 24, 24]),
			t_min: perDay((m, hs) => r1(Math.min(...hs.map((h) => modelT(s, m, h))))),
			t_max: perDay((m, hs) => r1(Math.max(...hs.map((h) => modelT(s, m, h))))),
			precip: perDay((m, hs) => r1(hs.reduce((a, h) => a + modelP(s, m, h), 0))),
			ws_mean: perDay((m, hs) => r1(mean(hs.map((h) => mWs(s, m, h))))),
			ws_max: perDay((m, hs) => r1(Math.max(...hs.map((h) => mWs(s, m, h))))),
			rh_mean: perDay((m, hs) => Math.round(mean(hs.map((h) => mRh(s, m, h))))),
			tcc_mean: perDay((m, hs) => Math.round(mean(hs.map((h) => mTcc(s, m, h))))),
			dew_mean: perDay((m, hs) => r1(mean(hs.map((h) => dewPoint(modelT(s, m, h), Math.min(100, mRh(s, m, h))))))),
			heat_max: perDay((m, hs) => r1(Math.max(...hs.map((h) => heatIndex(modelT(s, m, h), mRh(s, m, h)))))),
			blend: {
				t_min: blendDay.map((d) => r1(Math.min(...d.map((b) => b.t)))),
				t_max: blendDay.map((d) => r1(Math.max(...d.map((b) => b.t)))),
				precip: blendDay.map((d) => r1(d.reduce((a, b) => a + b.precip, 0))),
				rain_prob: dayProb,
				votes_yes: dayVotes.map((v) => v.length),
				votes_n: dayVotes.map(() => used.length),
				confidence: dayProb.map((p) => (loc.coverage === 'none' ? null : r2(confidenceAt(p, 0.6))))
			}
		},
		archive: {
			dates: archiveDays.map(isoDay),
			leads: LEADS.map((lead, li) => {
				// hari yang belum bisa diprakirakan pada jarak itu belum ada isinya
				const known = (i: number): boolean => i - ARCHIVE_DAYS <= li;
				const each = (f: (m: ModelDef, hs: number[]) => number): Matrix => MOCK_MODELS.map((m) => archiveDays.map((d, i) => (known(i) ? r1(f(m, Array.from({ length: 24 }, (_, k) => d / H + k + 1))) : null)));
				return { lead, t_min: each((m, hs) => Math.min(...hs.map((h) => pastT(s, m, h, li)))), t_max: each((m, hs) => Math.max(...hs.map((h) => pastT(s, m, h, li)))), precip: each((m, hs) => hs.reduce((a, h) => a + pastP(s, m, h, li), 0)) };
			}),
			change: ([[2, 1], [1, 0]] as const).map(([a, b]) => {
				const from = day0 / H - METHOD.window_days * 24 + 1;
				const hs = Array.from({ length: METHOD.window_days * 24 }, (_, k) => from + k);
				const wetOn = (m: ModelDef, d: number, li: number): boolean => hs.slice(d * 24, d * 24 + 24).reduce((x, h) => x + pastP(s, m, h, li), 0) >= METHOD.rain_day_mm;
				return {
					from: LEADS[a],
					to: LEADS[b],
					t_abs: MOCK_MODELS.map((m) => r2(mean(hs.map((h) => Math.abs(pastT(s, m, h, a) - pastT(s, m, h, b)))))),
					n_hours: MOCK_MODELS.map(() => hs.length),
					rain_flips: MOCK_MODELS.map((m) => Array.from({ length: METHOD.window_days }, (_, d) => d).filter((d) => wetOn(m, d, a) !== wetOn(m, d, b)).length),
					n_days: MOCK_MODELS.map(() => METHOD.window_days)
				};
			})
		},
		published: {
			leads: LEADS,
			hourly: {
				t: LEADS.map((_, li) => hours.map((h) => (h > h0 + (li + 1) * 24 || h < h0 - 14 ? null : r1(blendAt(s, w, h).t + li * 0.3 * smooth(s.seed + 400 + li, h, 6))))),
				precip: LEADS.map((_, li) => hours.map((h) => (h > h0 + (li + 1) * 24 || h < h0 - 14 ? null : r2(blendAt(s, w, h).precip * Math.max(0, 1 + li * 0.3 * smooth(s.seed + 410 + li, h, 5)))))),
				rain_prob: LEADS.map((_, li) => hours.map((h) => (h > h0 + (li + 1) * 24 || h < h0 - 14 ? null : probAt(h, li))))
			},
			daily: LEADS.flatMap((lead, li) =>
				[-1, 0, 1, 2].filter((d) => d <= li).map((d) => {
					const from = day0 + d * 86400;
					const b = Array.from({ length: 24 }, (_, k) => blendAt(s, w, from / H + k + 1));
					const i = Math.max(0, d);
					return { date: isoDay(from), lead, t_min: r1(Math.min(...b.map((x) => x.t))), t_max: r1(Math.max(...b.map((x) => x.t))), precip: r1(b.reduce((a, x) => a + x.precip, 0)), rain_prob: from - li * 86400 >= RAIN_DEFINITION_SINCE ? dayProb[i] : null };
				})
			)
		},
		verification,
		station,
		extra,
		alert_log: {
			since: o.alertsDown ? null : day0 - 20 * 86400,
			items: o.alertsDown || loc.id !== 'keputih'
				? []
				: [
						{ id: 'mock-jatim-001', event: 'Hujan Lebat', headline: 'Peringatan dini hujan sedang hingga lebat disertai petir di Surabaya bagian timur dan Sidoarjo', severity: 'Moderate', urgency: 'Immediate', certainty: 'Observed', sent: h0 * H - 2400, onset: h0 * H - 1800, expires: h0 * H + 3 * H, active: true },
						{ id: 'mock-jatim-000', event: 'Hujan Lebat dan Petir', headline: 'Hujan lebat disertai petir di Jawa Timur', severity: 'Moderate', urgency: 'Immediate', certainty: 'Observed', sent: h0 * H - 30 * H, onset: h0 * H - 29 * H, expires: h0 * H - 26 * H, active: false }
					],
			unmapped: 1
		},
		notes: {
			verification:
				verification === null
					? `Verifikasi tidak tersedia di ${loc.name}: stasiun cuaca terdekat (${loc.nearest_station?.name ?? '–'}) berjarak ${Math.round(loc.nearest_station?.distance_km ?? 0)} km, di luar batas 100 km.`
					: verification.basis === 'borrowed'
						? `Di ${loc.name} tidak ada stasiun cuaca untuk mencocokkan prakiraan. Skor di bawah milik ${verification.measured_at.location_name}; ketepatan di ${loc.name} sendiri belum pernah diukur.`
						: null,
			station: station ? null : `${loc.name} tidak punya stasiun pembanding, jadi tidak ada riwayat ketepatan.`
		}
	};
}
