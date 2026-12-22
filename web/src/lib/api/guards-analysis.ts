/**
 * Validasi payload `analysis` (kontrak 3.11). Kebijakannya sama dengan guards.ts:
 *  - sumbu waktu utama, daftar model, atau tetapan yang hilang → payload ditolak;
 *  - blok lain yang rusak → dikosongkan dan dicatat, supaya bagian lain halaman tetap berisi.
 * Semua matriks keluar dengan ukuran pasti, jadi tampilan tidak perlu memeriksa panjangnya.
 */
import { axis, bit, bool, col, Ctx, deg, int, isNum, isObj, list, num, obj, oneOf, ShapeError, str, strOrNull, unit01, type Axis, type Obj } from './guard-kit';
import type {
	AnalysisAlertLog,
	AnalysisData,
	AnalysisExtra,
	AnalysisInventory,
	AnalysisMethod,
	AnalysisRun,
	AnalysisSource,
	AnalysisStation,
	AnalysisVerification,
	CalibrationBin,
	Contingency,
	Evaluation,
	EvaluationMetric,
	ExtraVar,
	HourlyStat,
	HourlyStatKey,
	Lead,
	Matrix,
	N,
	Reliability,
	ScoreDetail,
	VerificationLead,
	WindRose
} from './types';

const LEADS = ['d0', 'd1', 'd2'] as const;
const METRICS = ['t_mae', 'rain_brier_3h', 'rain_brier_daily'] as const;
const EXTRA_VARS = ['pmsl', 'gust', 'vis', 'cape', 'lcc', 'mcc', 'hcc'] as const;
const EXTRA_STATS = ['pmsl', 'gust', 'vis', 'lcc', 'mcc', 'hcc'] as const;
const EXTRA_DAILY = ['pmsl_mean', 'gust_max', 'vis_min', 'cape_max', 'lcc_mean', 'mcc_mean', 'hcc_mean'] as const;
const STAT_KEYS: readonly HourlyStatKey[] = ['t', 'rh', 'precip', 'ws', 'tcc', 'dew', 'heat'];

const sub = (ctx: Ctx, v: unknown, path: string): Obj => {
	if (isObj(v)) return v;
	ctx.note(path, v === undefined ? 'tidak ada' : 'bukan objek');
	return {};
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const objects = (ctx: Ctx, v: unknown, path: string): Obj[] => list(ctx, v, path).filter(isObj);
const lead = (v: unknown): Lead | null => oneOf(v, LEADS);
const paramLead = (v: unknown): 1 | 2 | null => (v === 1 || v === 2 ? v : null);
const count = (v: unknown): number => int(v);

/** Satu baris berpanjang tepat `n`: kurang → diisi nilai kosong, lebih → dipotong. */
function row<T>(ctx: Ctx, v: unknown, n: number, path: string, coerce: (x: unknown) => T): T[] {
	if (!Array.isArray(v)) ctx.note(path, v === undefined ? 'tidak ada' : 'bukan array');
	else if (v.length !== n) ctx.note(path, `panjang ${v.length}, seharusnya ${n}`);
	const src: unknown[] = Array.isArray(v) ? v : [];
	return Array.from({ length: n }, (_, i) => coerce(src[i]));
}

/** Matriks tepat `rows` × `cols`. */
function grid<T>(ctx: Ctx, v: unknown, rows: number, cols: number, path: string, coerce: (x: unknown) => T): T[][] {
	const src = row(ctx, v, rows, path, (x) => x);
	return src.map((r, i) => row(ctx, r, cols, `${path}[${i}]`, coerce));
}
const mat = (ctx: Ctx, v: unknown, rows: number, cols: number, path: string): Matrix => grid(ctx, v, rows, cols, path, num);

/** Matriks [baris][waktu] yang mengikuti sumbu waktu, termasuk bila sumbunya diurutkan ulang. */
const timed = (ctx: Ctx, v: unknown, rows: number, ax: Axis, path: string, coerce: (x: unknown) => N = num): Matrix =>
	row(ctx, v, rows, path, (x) => x).map((r, i) => col(ctx, ax, r, `${path}[${i}]`, coerce));

/** Blok yang boleh hilang: kerusakan di dalamnya dicatat dan tidak menjatuhkan seluruh payload. */
function soft<T>(ctx: Ctx, path: string, make: () => T, fallback: T): T {
	try {
		return make();
	} catch (e) {
		ctx.note(path, e instanceof ShapeError ? e.message : 'rusak');
		return fallback;
	}
}

function method(raw: unknown): AnalysisMethod {
	const m = obj(raw, 'data.method');
	const c = obj(m.confidence, 'data.method.confidence');
	const need = (o: Obj, k: string): number => {
		const v = o[k];
		if (!isNum(v)) throw new ShapeError(`data.method.${k}`, 'bukan angka');
		return v;
	};
	return {
		window_days: need(m, 'window_days'),
		min_train_days: need(m, 'min_train_days'),
		rain_block_mm: need(m, 'rain_block_mm'),
		rain_day_mm: need(m, 'rain_day_mm'),
		min_hours_day: need(m, 'min_hours_day'),
		min_reports_day: need(m, 'min_reports_day'),
		min_reports_block: need(m, 'min_reports_block'),
		bias_shrink: need(m, 'bias_shrink'),
		calibration_strength: need(m, 'calibration_strength'),
		bootstrap_block_days: need(m, 'bootstrap_block_days'),
		bootstrap_n: need(m, 'bootstrap_n'),
		alpha: need(m, 'alpha'),
		confidence: {
			// status yang tidak dikenal dibaca sebagai yang paling hati-hati
			status: c.status === 'validated' ? 'validated' : 'experimental',
			high: need(c, 'high'),
			mid: need(c, 'mid'),
			agreement_weight: need(c, 'agreement_weight'),
			history_weight: need(c, 'history_weight'),
			spread_zero_c: need(c, 'spread_zero_c'),
			mae_zero_c: need(c, 'mae_zero_c'),
			brier_zero: need(c, 'brier_zero'),
			borrowed_factor: need(c, 'borrowed_factor')
		}
	};
}

const source = (s: Obj): AnalysisSource => ({
	id: str(s.id),
	label: str(s.label, str(s.id)),
	role: s.role === 'official' ? 'official' : 'model',
	provider: str(s.provider),
	tier: oneOf(s.tier, ['core', 'complement', 'none'] as const) ?? 'none',
	resolution_km: num(s.resolution_km),
	in_blend: bool(s.in_blend),
	stale_after_h: num(s.stale_after_h),
	drop_after_h: num(s.drop_after_h),
	consecutive_failures: count(s.consecutive_failures)
});

const run = (r: Obj): AnalysisRun[] =>
	typeof r.source === 'string' && isNum(r.issued_at) && isNum(r.fetched_at)
		? [{ source: r.source, issued_at: r.issued_at, issued_est: bool(r.issued_est), fetched_at: r.fetched_at, n_values: count(r.n_values) }]
		: [];

function filled<K extends string>(raw: unknown, keys: readonly K[]): Record<K, number> {
	const o = isObj(raw) ? raw : {};
	return Object.fromEntries(keys.map((k) => [k, count(o[k])])) as Record<K, number>;
}

/** Hitungan yang belum ada di payload lama: null, supaya tidak terbaca sebagai "kosong seluruhnya". */
function filledLater<K extends string>(raw: unknown, keys: readonly K[]): Record<K, N> {
	const o = isObj(raw) ? raw : {};
	return Object.fromEntries(keys.map((k) => [k, isNum(o[k]) ? count(o[k]) : null])) as Record<K, N>;
}

function inventory(ctx: Ctx, raw: unknown): AnalysisInventory {
	const v = sub(ctx, raw, 'data.inventory');
	const o = v.observations;
	return {
		forecasts: objects(ctx, v.forecasts, 'data.inventory.forecasts').flatMap((f) => {
			const l = lead(f.lead);
			if (!l || !isNum(f.from) || !isNum(f.to)) return [];
			return [{ source: str(f.source), lead: l, origin: f.origin === 'live' ? ('live' as const) : ('backfill' as const), rows: count(f.rows), from: f.from, to: f.to, filled: { ...filled(f.filled, ['t', 'rh', 'precip', 'ws', 'wd', 'tcc', 'rain'] as const), ...filledLater(f.filled, EXTRA_VARS) } }];
		}),
		observations: isObj(o) && isNum(o.from) && isNum(o.to) ? { station: str(o.station), rows: count(o.rows), from: o.from, to: o.to, filled: { ...filled(o.filled, ['t', 'rh', 'ws', 'wd', 'wx'] as const), ...filledLater(o.filled, ['qnh', 'gust', 'vis', 'sky'] as const) } } : null
	};
}

function stat(ctx: Ctx, ax: Axis, raw: unknown, path: string): HourlyStat {
	const s = sub(ctx, raw, path);
	return {
		n: col(ctx, ax, s.n, `${path}.n`, count),
		min: col(ctx, ax, s.min, `${path}.min`, num),
		max: col(ctx, ax, s.max, `${path}.max`, num),
		median: col(ctx, ax, s.median, `${path}.median`, num),
		mean: col(ctx, ax, s.mean, `${path}.mean`, num),
		sd: col(ctx, ax, s.sd, `${path}.sd`, num)
	};
}

function rose(ctx: Ctx, raw: unknown, path: string): WindRose {
	const r = sub(ctx, raw, path);
	const base = { from: num(r.from) ?? 0, to: num(r.to) ?? 0 };
	const sectors = Array.isArray(r.sectors) ? r.sectors.filter(isNum) : [];
	const edges = Array.isArray(r.edges_kmh) ? r.edges_kmh.filter(isNum) : [];
	// batas kelas atau sektor yang bolong membuat hitungannya tidak bisa dibaca
	if (!sectors.length || !edges.length || sectors.length !== (r.sectors as unknown[]).length || edges.length !== (r.edges_kmh as unknown[]).length) {
		ctx.note(path, 'sektor atau batas kelas tidak lengkap, dikosongkan');
		return { ...base, sectors: [], edges_kmh: [], counts: [], calm: 0, variable: 0, n: 0 };
	}
	return { ...base, sectors, edges_kmh: edges, counts: grid(ctx, r.counts, edges.length, sectors.length, `${path}.counts`, count), calm: count(r.calm), variable: count(r.variable), n: count(r.n) };
}

const contingency = (raw: unknown): Contingency => {
	const c = isObj(raw) ? raw : {};
	return { n: count(c.n), hits: count(c.hits), misses: count(c.misses), false_alarms: count(c.false_alarms), correct_negatives: count(c.correct_negatives), freq_bias: num(c.freq_bias), ets: num(c.ets) };
};

const calibrationBins = (ctx: Ctx, raw: unknown, path: string): CalibrationBin[] =>
	objects(ctx, raw, path).flatMap((b) => (isNum(b.lo) && isNum(b.hi) && isNum(b.x) && isNum(b.y) ? [{ lo: b.lo, hi: b.hi, n: count(b.n), observed: unit01(b.observed), x: b.x, y: b.y }] : []));

function scoreDetail(s: Obj): ScoreDetail {
	const q = Array.isArray(s.t_err_q) && s.t_err_q.length === 5 && s.t_err_q.every(isNum) ? (s.t_err_q as ScoreDetail['t_err_q']) : null;
	return { id: str(s.id), n_hours: count(s.n_hours), t_rmse: num(s.t_rmse), t_err_q: q, daily: contingency(s.daily), block: contingency(s.block), bss_daily: num(s.bss_daily), bss_block: num(s.bss_block) };
}

function verificationLead(ctx: Ctx, l: Obj, nModels: number, path: string): VerificationLead[] {
	const id = lead(l.lead);
	if (!id) {
		ctx.note(path, 'jarak prakiraan tidak dikenal, dibuang');
		return [];
	}
	const voters = strings(l.voter_ids);
	const w = sub(ctx, l.weights, `${path}.weights`);
	const fit = sub(ctx, l.blend_fit, `${path}.blend_fit`);
	const rate = sub(ctx, l.rain_rate, `${path}.rain_rate`);
	const cal = l.calibration;
	return [
		{
			lead: id,
			in_use: bool(l.in_use),
			tuned: bool(l.tuned),
			window_from: str(l.window_from),
			window_to: str(l.window_to),
			n_days: count(l.n_days),
			voter_ids: voters,
			weights: {
				t: row(ctx, w.t, nModels, `${path}.weights.t`, num),
				rain_block: row(ctx, w.rain_block, voters.length, `${path}.weights.rain_block`, num),
				rain_daily: row(ctx, w.rain_daily, voters.length, `${path}.weights.rain_daily`, num)
			},
			t_mae_fit: row(ctx, l.t_mae_fit, nModels, `${path}.t_mae_fit`, num),
			blend_fit: { t_mae: num(fit.t_mae), brier_block: num(fit.brier_block), brier_daily: num(fit.brier_daily) },
			rain_rate: { block: unit01(rate.block), daily: unit01(rate.daily), by_block: row(ctx, rate.by_block, 8, `${path}.rain_rate.by_block`, unit01) },
			bias: mat(ctx, l.bias, nModels, 24, `${path}.bias`),
			bias_n: grid(ctx, l.bias_n, nModels, 24, `${path}.bias_n`, count),
			calibration: isObj(cal) ? { block: calibrationBins(ctx, cal.block, `${path}.calibration.block`), daily: calibrationBins(ctx, cal.daily, `${path}.calibration.daily`) } : null,
			scores: objects(ctx, l.scores, `${path}.scores`).map(scoreDetail)
		}
	];
}

function evaluation(ctx: Ctx, e: Obj, nModels: number, path: string): Evaluation[] {
	const id = lead(e.lead);
	if (!id) return [];
	const ids = strings(e.ids);
	const hour = sub(ctx, e.by_hour, `${path}.by_hour`);
	const block = sub(ctx, e.by_block, `${path}.by_block`);
	const brier = sub(ctx, block.brier, `${path}.by_block.brier`);
	const day = sub(ctx, e.by_day, `${path}.by_day`);
	const prob = sub(ctx, day.rain_prob, `${path}.by_day.rain_prob`);
	const roll = sub(ctx, e.rolling, `${path}.rolling`);
	const left = sub(ctx, e.left_out, `${path}.left_out`);
	const dates = strings(day.dates);
	const rolled = strings(roll.dates);
	const D = dates.length;
	const R = rolled.length;
	return [
		{
			lead: id,
			n_test: count(e.n_test),
			from: str(e.from),
			to: str(e.to),
			rain_days: count(e.rain_days),
			obs_days: count(e.obs_days),
			tests: objects(ctx, e.tests, `${path}.tests`).flatMap((t) => {
				const metric = oneOf(t.metric, METRICS);
				const against = oneOf(t.against, ['single', 'ens_mean', 'climatology'] as const);
				if (!metric || !against) return [];
				// putusan yang tidak dikenal tidak pernah dibaca sebagai menang
				const verdict = oneOf(t.verdict, ['better', 'unproven', 'worse', 'too_few'] as const) ?? 'unproven';
				return [{ metric, against, id: str(t.id), diff: num(t.diff), lo: num(t.lo), hi: num(t.hi), p: num(t.p), n_days: count(t.n_days), verdict }];
			}),
			left_out: Object.fromEntries(METRICS.map((m) => [m, strings(left[m])])) as Record<EvaluationMetric, string[]>,
			ids,
			by_hour: { mae: mat(ctx, hour.mae, ids.length, 24, `${path}.by_hour.mae`), bias: mat(ctx, hour.bias, ids.length, 24, `${path}.by_hour.bias`), n: grid(ctx, hour.n, ids.length, 24, `${path}.by_hour.n`, count) },
			by_block: {
				n: row(ctx, block.n, 8, `${path}.by_block.n`, count),
				observed: row(ctx, block.observed, 8, `${path}.by_block.observed`, unit01),
				mean_prob: row(ctx, block.mean_prob, 8, `${path}.by_block.mean_prob`, unit01),
				brier: { blend: row(ctx, brier.blend, 8, `${path}.by_block.brier.blend`, num), ens_mean: row(ctx, brier.ens_mean, 8, `${path}.by_block.brier.ens_mean`, num), climatology: row(ctx, brier.climatology, 8, `${path}.by_block.brier.climatology`, num) }
			},
			by_day: {
				dates,
				n_hours: row(ctx, day.n_hours, D, `${path}.by_day.n_hours`, count),
				t_mae: mat(ctx, day.t_mae, ids.length, D, `${path}.by_day.t_mae`),
				rain_obs: row(ctx, day.rain_obs, D, `${path}.by_day.rain_obs`, bit),
				rain_prob: { blend: row(ctx, prob.blend, D, `${path}.by_day.rain_prob.blend`, unit01), ens_mean: row(ctx, prob.ens_mean, D, `${path}.by_day.rain_prob.ens_mean`, unit01), climatology: row(ctx, prob.climatology, D, `${path}.by_day.rain_prob.climatology`, unit01) },
				rain_model: grid(ctx, day.rain_model, nModels, D, `${path}.by_day.rain_model`, bit)
			},
			rolling: { dates: rolled, n_days: row(ctx, roll.n_days, R, `${path}.rolling.n_days`, count), t_mae: mat(ctx, roll.t_mae, ids.length, R, `${path}.rolling.t_mae`), brier_daily: mat(ctx, roll.brier_daily, ids.length, R, `${path}.rolling.brier_daily`), brier_3h: mat(ctx, roll.brier_3h, ids.length, R, `${path}.rolling.brier_3h`) }
		}
	];
}

function reliability(ctx: Ctx, r: Obj, path: string): Reliability[] {
	const scope = oneOf(r.scope, ['here', 'all'] as const);
	const kind = oneOf(r.kind, ['daily', 'block'] as const);
	if (!scope || !kind) return [];
	return [
		{
			scope,
			kind,
			leads: strings(r.leads).flatMap((l) => lead(l) ?? []),
			n_stations: count(r.n_stations),
			from: str(r.from),
			to: str(r.to),
			bins: objects(ctx, r.bins, `${path}.bins`).flatMap((b) => (isNum(b.lo) && isNum(b.hi) ? [{ lo: b.lo, hi: b.hi, n: count(b.n), mean_prob: unit01(b.mean_prob), observed: unit01(b.observed), ci_lo: unit01(b.ci_lo), ci_hi: unit01(b.ci_hi) }] : []))
		}
	];
}

function verification(ctx: Ctx, raw: unknown, nModels: number): AnalysisVerification | null {
	if (raw === null) return null;
	const path = 'data.verification';
	const v = obj(raw, path);
	const at = obj(v.measured_at, `${path}.measured_at`);
	const basis = oneOf(v.basis, ['verified', 'borrowed'] as const);
	// tanpa basis yang jelas angkanya bisa disangka milik lokasi ini
	if (!basis) throw new ShapeError(`${path}.basis`, 'tidak dikenal');
	const corr = v.error_corr;
	return {
		basis,
		measured_at: { location_id: str(at.location_id), location_name: str(at.location_name), icao: str(at.icao), station_name: str(at.station_name), distance_km: num(at.distance_km) ?? 0 },
		bias_applied: bool(v.bias_applied),
		leads: objects(ctx, v.leads, `${path}.leads`).flatMap((l, i) => verificationLead(ctx, l, nModels, `${path}.leads[${i}]`)),
		evaluation: objects(ctx, v.evaluation, `${path}.evaluation`).flatMap((e, i) => evaluation(ctx, e, nModels, `${path}.evaluation[${i}]`)),
		reliability: objects(ctx, v.reliability, `${path}.reliability`).flatMap((r, i) => reliability(ctx, r, `${path}.reliability[${i}]`)),
		error_corr: isObj(corr) ? { n_hours: count(corr.n_hours), r: mat(ctx, corr.r, nModels, nModels, `${path}.error_corr.r`) } : null
	};
}

function station(ctx: Ctx, raw: unknown): AnalysisStation | null {
	if (raw === null) return null;
	const path = 'data.station';
	const s = obj(raw, path);
	const h = sub(ctx, s.by_hour, `${path}.by_hour`);
	const d = sub(ctx, s.days, `${path}.days`);
	const r = sub(ctx, s.recent, `${path}.recent`);
	const dates = strings(d.dates);
	const D = dates.length;
	const rx = axis(ctx, r.times, `${path}.recent.times`);
	const h24 = <T>(k: string, c: (x: unknown) => T): T[] => row(ctx, h[k], 24, `${path}.by_hour.${k}`, c);
	const perDay = <T>(k: string, c: (x: unknown) => T): T[] => row(ctx, d[k], D, `${path}.days.${k}`, c);
	const rec = <T>(k: string, c: (x: unknown) => T): T[] => col(ctx, rx, r[k], `${path}.recent.${k}`, c);
	return {
		icao: str(s.icao),
		name: str(s.name),
		from: num(s.from) ?? 0,
		to: num(s.to) ?? 0,
		n_reports: count(s.n_reports),
		n_days: count(s.n_days),
		by_hour: { n_reports: h24('n_reports', count), n_days: h24('n_days', count), t_mean: h24('t_mean', num), t_min: h24('t_min', num), t_max: h24('t_max', num), rh_mean: h24('rh_mean', num), ws_mean: h24('ws_mean', num), rain_days: h24('rain_days', count), thunder_days: h24('thunder_days', count) },
		by_month: objects(ctx, s.by_month, `${path}.by_month`).map((m) => ({ month: str(m.month), n_days: count(m.n_days), rain_days: count(m.rain_days), thunder_days: count(m.thunder_days), t_mean: num(m.t_mean), t_min: num(m.t_min), t_max: num(m.t_max) })),
		days: { dates, n_reports: perDay('n_reports', count), t_min: perDay('t_min', num), t_max: perDay('t_max', num), rh_mean: perDay('rh_mean', num), ws_max: perDay('ws_max', num), rain_reports: perDay('rain_reports', num), thunder_reports: perDay('thunder_reports', num) },
		rose: rose(ctx, s.rose, `${path}.rose`),
		codes: objects(ctx, s.codes, `${path}.codes`).map((c) => ({ code: str(c.code), n: count(c.n), rain: c.rain === 1 ? (1 as const) : (0 as const) })),
		recent: { times: rx.times, t: rec('t', num), rh: rec('rh', num), dew: rec('dew', num), heat: rec('heat', num), ws: rec('ws', num), wd: rec('wd', deg), wx: rec('wx', strOrNull), rain: rec('rain', bit) }
	};
}

function extraCheck(ctx: Ctx, raw: unknown): NonNullable<AnalysisExtra['check']> | null {
	if (!isObj(raw)) return null;
	const path = 'data.extra.check';
	return {
		station: str(raw.station),
		elevation_m: num(raw.elevation_m),
		from: num(raw.from) ?? 0,
		to: num(raw.to) ?? 0,
		min_days: count(raw.min_days),
		rows: objects(ctx, raw.rows, `${path}.rows`).flatMap((r) => {
			const name = oneOf(r.var, ['pmsl', 'vis'] as const);
			const l = lead(r.lead);
			return name && l ? [{ var: name, lead: l, id: str(r.id), n_hours: count(r.n_hours), n_days: count(r.n_days), bias: num(r.bias), mae: num(r.mae), n_below: num(r.n_below), mae_cap: num(r.mae_cap) }] : [];
		})
	};
}

function extra(ctx: Ctx, raw: unknown, M: number, hx: Axis, D: number, stn: { days: number; recent: Axis } | null): AnalysisExtra {
	const path = 'data.extra';
	const x = obj(raw, path);
	const h = sub(ctx, x.hourly, `${path}.hourly`);
	const stats = sub(ctx, h.stats, `${path}.hourly.stats`);
	const day = sub(ctx, x.daily, `${path}.daily`);
	const s = x.station;
	let own: AnalysisExtra['station'] = null;
	if (isObj(s) && stn) {
		const p = `${path}.station`;
		const [bh, bd, r] = (['by_hour', 'days', 'recent'] as const).map((k) => sub(ctx, s[k], `${p}.${k}`));
		const rec = <T>(k: string, c: (v: unknown) => T): T[] => col(ctx, stn.recent, r[k], `${p}.recent.${k}`, c);
		own = {
			by_hour: { qnh_mean: row(ctx, bh.qnh_mean, 24, `${p}.by_hour.qnh_mean`, num), vis_n: row(ctx, bh.vis_n, 24, `${p}.by_hour.vis_n`, count), vis_below: row(ctx, bh.vis_below, 24, `${p}.by_hour.vis_below`, count) },
			days: { qnh_mean: row(ctx, bd.qnh_mean, stn.days, `${p}.days.qnh_mean`, num), vis_min: row(ctx, bd.vis_min, stn.days, `${p}.days.vis_min`, num) },
			recent: { qnh: rec('qnh', num), gust: rec('gust', num), vis: rec('vis', num), sky: rec('sky', strOrNull), base_m: rec('base_m', num) }
		};
	}
	return {
		vis_cap_m: isNum(x.vis_cap_m) ? x.vis_cap_m : 10_000,
		hourly: {
			...(Object.fromEntries(EXTRA_VARS.map((k) => [k, timed(ctx, h[k], M, hx, `${path}.hourly.${k}`)])) as Record<ExtraVar, Matrix>),
			stats: Object.fromEntries(EXTRA_STATS.map((k) => [k, stat(ctx, hx, stats[k], `${path}.hourly.stats.${k}`)])) as AnalysisExtra['hourly']['stats']
		},
		daily: Object.fromEntries(EXTRA_DAILY.map((k) => [k, mat(ctx, day[k], M, D, `${path}.daily.${k}`)])) as AnalysisExtra['daily'],
		station: own,
		check: extraCheck(ctx, x.check)
	};
}

function alertLog(ctx: Ctx, raw: unknown): AnalysisAlertLog {
	const a = sub(ctx, raw, 'data.alert_log');
	return {
		since: num(a.since),
		items: objects(ctx, a.items, 'data.alert_log.items').map((i, k) => ({
			id: str(i.id, `log-${k}`),
			event: str(i.event, 'Peringatan dini'),
			headline: str(i.headline),
			severity: strOrNull(i.severity),
			urgency: strOrNull(i.urgency),
			certainty: strOrNull(i.certainty),
			sent: num(i.sent),
			onset: num(i.onset),
			expires: num(i.expires),
			active: bool(i.active)
		})),
		unmapped: count(a.unmapped)
	};
}

export function analysisData(ctx: Ctx, d: Obj, key: string, generatedAt: number): AnalysisData {
	const ids = strings(d.model_ids);
	if (ids.length === 0) throw new ShapeError('data.model_ids', 'kosong atau tidak ada');
	const M = ids.length;

	const h = obj(d.hourly, 'data.hourly');
	const hx = axis(ctx, h.times, 'data.hourly.times');
	const stats = sub(ctx, h.stats, 'data.hourly.stats');
	const wind = sub(ctx, h.wind, 'data.hourly.wind');
	// indeks dari server hanya dipakai bila masih menunjuk ke dalam sumbu
	const given = isNum(h.now_index) ? hx.src.indexOf(h.now_index) : -1;
	const found = hx.times.findLastIndex((t) => t <= generatedAt);

	const b = sub(ctx, d.blocks_3h, 'data.blocks_3h');
	const bx = axis(ctx, b.times ?? [], 'data.blocks_3h.times');

	const day = sub(ctx, d.daily, 'data.daily');
	const dates = strings(day.dates);
	const D = dates.length;
	const db = sub(ctx, day.blend, 'data.daily.blend');
	const dm = (k: string): Matrix => mat(ctx, day[k], M, D, `data.daily.${k}`);

	const ar = sub(ctx, d.archive, 'data.archive');
	const arDates = strings(ar.dates);

	const pub = sub(ctx, d.published, 'data.published');
	const ph = sub(ctx, pub.hourly, 'data.published.hourly');
	const pubLeads = strings(pub.leads).flatMap((l) => lead(l) ?? []);
	const notes = isObj(d.notes) ? d.notes : {};

	const stn = soft(ctx, 'data.station', () => station(ctx, d.station ?? null), null);
	const stnAxis = (): { days: number; recent: Axis } | null => {
		if (!stn) return null;
		// sumbu yang sama sudah diperiksa di `station`; catatannya tidak diulang
		return { days: stn.days.dates.length, recent: axis(new Ctx(), sub(ctx, (d.station as Obj).recent, 'data.station.recent').times, 'data.station.recent.times') };
	};

	return {
		location_id: str(d.location_id, key),
		model_ids: ids,
		method: method(d.method),
		sources: objects(ctx, d.sources, 'data.sources').map(source),
		runs: objects(ctx, d.runs, 'data.runs').flatMap(run),
		inventory: inventory(ctx, d.inventory),
		hourly: {
			times: hx.times,
			now_index: given >= 0 ? given : Math.max(0, found),
			param_lead: col(ctx, hx, h.param_lead, 'data.hourly.param_lead', paramLead),
			stats: Object.fromEntries(STAT_KEYS.map((k) => [k, stat(ctx, hx, stats[k], `data.hourly.stats.${k}`)])) as Record<HourlyStatKey, HourlyStat>,
			t_corrected: h.t_corrected === null || h.t_corrected === undefined ? null : timed(ctx, h.t_corrected, M, hx, 'data.hourly.t_corrected'),
			dew: timed(ctx, h.dew, M, hx, 'data.hourly.dew'),
			heat: timed(ctx, h.heat, M, hx, 'data.hourly.heat'),
			wind: {
				u: col(ctx, hx, wind.u, 'data.hourly.wind.u', num),
				v: col(ctx, hx, wind.v, 'data.hourly.wind.v', num),
				speed: col(ctx, hx, wind.speed, 'data.hourly.wind.speed', num),
				dir: col(ctx, hx, wind.dir, 'data.hourly.wind.dir', deg),
				dir_agreement: col(ctx, hx, wind.dir_agreement, 'data.hourly.wind.dir_agreement', unit01),
				rose: rose(ctx, wind.rose, 'data.hourly.wind.rose')
			}
		},
		blocks_3h: {
			times: bx.times,
			votes_yes: col(ctx, bx, b.votes_yes, 'data.blocks_3h.votes_yes', count),
			votes_n: col(ctx, bx, b.votes_n, 'data.blocks_3h.votes_n', count),
			raw: col(ctx, bx, b.raw, 'data.blocks_3h.raw', unit01),
			rain_prob: col(ctx, bx, b.rain_prob, 'data.blocks_3h.rain_prob', unit01),
			climatology: Array.isArray(b.climatology) ? col(ctx, bx, b.climatology, 'data.blocks_3h.climatology', unit01) : null,
			param_lead: col(ctx, bx, b.param_lead, 'data.blocks_3h.param_lead', paramLead)
		},
		daily: {
			dates,
			hours: grid(ctx, day.hours, M, D, 'data.daily.hours', count),
			t_min: dm('t_min'),
			t_max: dm('t_max'),
			precip: dm('precip'),
			ws_mean: dm('ws_mean'),
			ws_max: dm('ws_max'),
			rh_mean: dm('rh_mean'),
			tcc_mean: dm('tcc_mean'),
			dew_mean: dm('dew_mean'),
			heat_max: dm('heat_max'),
			blend: {
				t_min: row(ctx, db.t_min, D, 'data.daily.blend.t_min', num),
				t_max: row(ctx, db.t_max, D, 'data.daily.blend.t_max', num),
				precip: row(ctx, db.precip, D, 'data.daily.blend.precip', num),
				rain_prob: row(ctx, db.rain_prob, D, 'data.daily.blend.rain_prob', unit01),
				votes_yes: row(ctx, db.votes_yes, D, 'data.daily.blend.votes_yes', count),
				votes_n: row(ctx, db.votes_n, D, 'data.daily.blend.votes_n', count),
				confidence: row(ctx, db.confidence, D, 'data.daily.blend.confidence', unit01)
			}
		},
		archive: {
			dates: arDates,
			leads: objects(ctx, ar.leads, 'data.archive.leads').flatMap((l, i) => {
				const id = lead(l.lead);
				const g = (k: string): Matrix => mat(ctx, l[k], M, arDates.length, `data.archive.leads[${i}].${k}`);
				return id ? [{ lead: id, t_min: g('t_min'), t_max: g('t_max'), precip: g('precip') }] : [];
			}),
			change: objects(ctx, ar.change, 'data.archive.change').flatMap((c, i) => {
				const from = lead(c.from);
				const to = lead(c.to);
				const p = `data.archive.change[${i}]`;
				return from && to ? [{ from, to, t_abs: row(ctx, c.t_abs, M, `${p}.t_abs`, num), n_hours: row(ctx, c.n_hours, M, `${p}.n_hours`, count), rain_flips: row(ctx, c.rain_flips, M, `${p}.rain_flips`, count), n_days: row(ctx, c.n_days, M, `${p}.n_days`, count) }] : [];
			})
		},
		published: {
			leads: pubLeads,
			hourly: { t: timed(ctx, ph.t, pubLeads.length, hx, 'data.published.hourly.t'), precip: timed(ctx, ph.precip, pubLeads.length, hx, 'data.published.hourly.precip'), rain_prob: timed(ctx, ph.rain_prob, pubLeads.length, hx, 'data.published.hourly.rain_prob', unit01) },
			daily: objects(ctx, pub.daily, 'data.published.daily').flatMap((p) => {
				const l = lead(p.lead);
				return l && typeof p.date === 'string' ? [{ date: p.date, lead: l, t_min: num(p.t_min), t_max: num(p.t_max), precip: num(p.precip), rain_prob: unit01(p.rain_prob) }] : [];
			})
		},
		verification: soft(ctx, 'data.verification', () => verification(ctx, d.verification ?? null, M), null),
		station: stn,
		// payload lama tidak punya blok ini: itu bukan kerusakan
		extra: d.extra === undefined || d.extra === null ? null : soft(ctx, 'data.extra', () => extra(ctx, d.extra, M, hx, D, stnAxis()), null),
		alert_log: alertLog(ctx, d.alert_log),
		notes: { verification: strOrNull(notes.verification), station: strOrNull(notes.station) }
	};
}
