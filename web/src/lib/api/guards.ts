/**
 * Validasi di perbatasan. Respons tidak pernah dipercaya: setiap payload dilewatkan ke sini dan
 * keluar sebagai (a) payload yang sudah dinormalkan dan aman dipakai UI, atau (b) Failure bertipe.
 *
 * Kebijakan:
 *  - Struktur yang hilang total (bukan objek, `times` bukan array, `kind`/versi salah) → gagal.
 *  - Kerusakan lokal (array beda panjang, nilai bukan angka, enum tak dikenal, entri rusak)
 *    → diperbaiki ke bentuk aman (null / dipotong / dibuang) dan dicatat di `issues`.
 *  - Field tak dikenal diabaikan: hanya field yang disebut kontrak yang disalin.
 */
import type { Failure, InvalidReason } from './failure';
import {
	PER_LOCATION_KINDS,
	DEFAULT_COVERAGE_RADIUS_KM,
	DEFAULT_DERIVED_RADIUS_KM,
	DEFAULT_OBSERVED_RADIUS_KM,
	SCHEMA_VERSION,
	type AiAnswer,
	type AiContextData,
	type Alert,
	type AlertsData,
	type Attribution,
	type Bbox,
	type Bit,
	type Chip,
	type CompareData,
	type CompareSeries,
	type ConfidenceLabel,
	type Coverage,
	type DataByKind,
	type EnvelopeOf,
	type ForecastData,
	type ForecastDay,
	type GetKind,
	type Health,
	type HistoryData,
	type HistoryDay,
	type Insight,
	type InsightsData,
	type Location,
	type LocationsData,
	type MapData,
	type MapPoint,
	type N,
	type NearestStation,
	type ObsStation,
	type ObservedNow,
	type RainStripRow,
	type ScoreBucket,
	type ScoreRow,
	type ScoresData,
	type SkillByVar,
	type SourceHealth
} from './types';

/** Kotak pembatas Jatim–Jateng, dipakai bila `bbox` dari server tidak valid. */
export const FALLBACK_BBOX: Bbox = [108.5, -8.9, 114.7, -5.8];

const MAX_ISSUES = 40;

class ShapeError extends Error {
	constructor(
		public path: string,
		detail: string
	) {
		super(`${path}: ${detail}`);
	}
}

class Ctx {
	issues: string[] = [];
	note(path: string, detail: string) {
		if (this.issues.length < MAX_ISSUES) this.issues.push(`${path}: ${detail}`);
	}
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const num = (v: unknown): N => (isNum(v) ? v : null);
/** arah 0..360 derajat */
const deg = (v: unknown): N => (isNum(v) && v >= 0 && v <= 360 ? v : null);
/** peluang / keyakinan 0..1: sedikit di luar rentang dijepit, jauh di luar dianggap rusak */
const unit01 = (v: unknown): N => (isNum(v) && v >= -0.001 && v <= 1.001 ? Math.min(1, Math.max(0, v)) : null);
const bit = (v: unknown): Bit => (v === 0 || v === 1 ? v : v === true ? 1 : v === false ? 0 : null);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
const int = (v: unknown, fallback = 0): number => (isNum(v) ? Math.max(0, Math.round(v)) : fallback);

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null {
	return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

function obj(v: unknown, path: string): Obj {
	if (!isObj(v)) throw new ShapeError(path, 'bukan objek');
	return v;
}

function list(ctx: Ctx, v: unknown, path: string): unknown[] {
	if (Array.isArray(v)) return v;
	if (v !== undefined && v !== null) ctx.note(path, 'bukan array');
	else ctx.note(path, 'tidak ada');
	return [];
}

/** Hanya http/https yang boleh menjadi href. */
export function safeUrl(v: unknown): string | null {
	if (typeof v !== 'string') return null;
	try {
		const u = new URL(v);
		return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Deret kolumnar

interface Axis {
	times: number[];
	/** indeks sumber untuk tiap baris yang dipertahankan */
	src: number[];
	rawLen: number;
}

/** `times` wajib array. Entri yang bukan angka dibuang; urutan dipaksa naik tanpa duplikat. */
function axis(ctx: Ctx, raw: unknown, path: string): Axis {
	if (!Array.isArray(raw)) throw new ShapeError(path, 'bukan array');
	const pairs: Array<[number, number]> = [];
	for (let i = 0; i < raw.length; i++) {
		const t = raw[i];
		if (isNum(t)) pairs.push([t, i]);
	}
	if (pairs.length !== raw.length) ctx.note(path, 'ada waktu yang bukan angka, baris dibuang');
	let sorted = true;
	for (let i = 1; i < pairs.length; i++) {
		if (pairs[i]![0] <= pairs[i - 1]![0]) {
			sorted = false;
			break;
		}
	}
	if (!sorted) {
		ctx.note(path, 'waktu tidak urut atau ganda, diurutkan ulang');
		pairs.sort((a, b) => a[0] - b[0]);
		let w = 0;
		for (let i = 0; i < pairs.length; i++) {
			if (i === 0 || pairs[i]![0] !== pairs[w - 1]![0]) pairs[w++] = pairs[i]!;
		}
		pairs.length = w;
	}
	return { times: pairs.map((p) => p[0]), src: pairs.map((p) => p[1]), rawLen: raw.length };
}

/** Menyelaraskan satu kolom ke sumbu: kurang → diisi null, lebih → dipotong. */
function col<T>(ctx: Ctx, ax: Axis, raw: unknown, path: string, coerce: (v: unknown) => T): T[] {
	if (!Array.isArray(raw)) {
		ctx.note(path, raw === undefined ? 'tidak ada' : 'bukan array');
		return ax.src.map(() => coerce(undefined));
	}
	if (raw.length !== ax.rawLen) {
		ctx.note(path, `panjang ${raw.length}, seharusnya ${ax.rawLen}`);
	}
	return ax.src.map((i) => coerce(i < raw.length ? raw[i] : undefined));
}

function nowIndex(v: unknown, times: number[], generatedAt: number): number {
	if (times.length === 0) return 0;
	if (isNum(v) && v >= 0 && v < times.length) return Math.floor(v);
	let best = 0;
	let bestD = Infinity;
	for (let i = 0; i < times.length; i++) {
		const d = Math.abs(times[i]! - generatedAt);
		if (d < bestD) {
			bestD = d;
			best = i;
		}
	}
	return best;
}

// ---------------------------------------------------------------------------
// Bagian envelope

function bbox(ctx: Ctx, v: unknown, path: string, pts: Array<{ lat: number; lon: number }>): Bbox {
	if (
		Array.isArray(v) &&
		v.length === 4 &&
		v.every(isNum) &&
		v[0] < v[2] &&
		v[1] < v[3] &&
		v[0] >= -180 &&
		v[2] <= 180 &&
		v[1] >= -90 &&
		v[3] <= 90
	) {
		return [v[0], v[1], v[2], v[3]];
	}
	ctx.note(path, 'bbox tidak valid, memakai cadangan');
	if (pts.length >= 2) {
		const lons = pts.map((p) => p.lon);
		const lats = pts.map((p) => p.lat);
		const pad = 0.5;
		return [
			Math.min(...lons) - pad,
			Math.min(...lats) - pad,
			Math.max(...lons) + pad,
			Math.max(...lats) + pad
		];
	}
	return FALLBACK_BBOX;
}

function sourceHealth(ctx: Ctx, v: unknown, path: string): SourceHealth | null {
	if (!isObj(v) || typeof v.id !== 'string' || v.id === '') {
		ctx.note(path, 'entri sumber rusak, dibuang');
		return null;
	}
	return {
		id: v.id,
		label: str(v.label, v.id),
		role: oneOf(v.role, ['official', 'model', 'observation'] as const) ?? 'model',
		// state tak dikenal diperlakukan sebagai galat: lebih aman daripada mengaku sehat
		state: oneOf(v.state, ['ok', 'stale', 'error', 'disabled'] as const) ?? 'error',
		last_success_at: num(v.last_success_at),
		last_attempt_at: num(v.last_attempt_at),
		detail: strOrNull(v.detail)
	};
}

function health(ctx: Ctx, v: unknown): Health {
	if (!isObj(v)) {
		ctx.note('health', 'tidak ada');
		return { state: 'ok', message: null, sources: [] };
	}
	let state = oneOf(v.state, ['ok', 'degraded', 'stale', 'empty'] as const);
	if (state === null) {
		ctx.note('health.state', 'nilai tak dikenal, dianggap degraded');
		state = 'degraded';
	}
	const sources = Array.isArray(v.sources)
		? v.sources
				.map((s, i) => sourceHealth(ctx, s, `health.sources[${i}]`))
				.filter((s): s is SourceHealth => s !== null)
		: [];
	return { state, message: strOrNull(v.message), sources };
}

function attribution(v: unknown): Attribution[] {
	if (!Array.isArray(v)) return [];
	const out: Attribution[] = [];
	for (const a of v) {
		if (isObj(a) && typeof a.name === 'string' && a.name.trim() !== '') {
			out.push({ name: a.name, url: safeUrl(a.url) ?? '', note: strOrNull(a.note) });
		}
	}
	return out;
}

function chips(v: unknown): Chip[] {
	if (!Array.isArray(v)) return [];
	const out: Chip[] = [];
	for (const c of v) {
		if (isObj(c) && typeof c.label === 'string') {
			out.push({ label: c.label, value: typeof c.value === 'string' ? c.value : String(c.value ?? '') });
		}
	}
	return out;
}

const CONF = ['tinggi', 'sedang', 'rendah'] as const;
const confLabel = (v: unknown): ConfidenceLabel | null => oneOf(v, CONF);

const COVERAGE = ['observed', 'derived', 'none'] as const;

/**
 * Jangkauan observasi. Payload lama belum punya field ini: diturunkan dari `verified` tanpa catatan.
 * Nilai yang ada tetapi tidak dikenal ditolak dan dianggap 'none', supaya tidak ada klaim verifikasi
 * yang tidak didukung payload.
 */
function coverage(ctx: Ctx, v: unknown, verified: boolean, path: string): Coverage {
	if (v === undefined) return verified ? 'observed' : 'derived';
	const c = oneOf(v, COVERAGE);
	if (c === null) {
		ctx.note(path, 'nilai tak dikenal, dianggap tanpa verifikasi');
		return 'none';
	}
	return c;
}

/** Radius opsional: tidak ada → bawaan tanpa catatan; ada tetapi bukan angka positif → bawaan dengan catatan. */
function radiusKm(ctx: Ctx, v: unknown, fallback: number, path: string): number {
	if (v === undefined) return fallback;
	if (isNum(v) && v > 0) return v;
	ctx.note(path, 'bukan angka positif, memakai bawaan');
	return fallback;
}

function stations(ctx: Ctx, v: unknown, path: string): ObsStation[] {
	if (v === undefined) return [];
	if (!Array.isArray(v)) {
		ctx.note(path, 'bukan array');
		return [];
	}
	const out: ObsStation[] = [];
	const seen = new Set<string>();
	v.forEach((s, i) => {
		if (!isObj(s) || typeof s.icao !== 'string' || s.icao === '' || !isNum(s.lat) || !isNum(s.lon) || Math.abs(s.lat) > 90 || Math.abs(s.lon) > 180 || seen.has(s.icao)) {
			ctx.note(`${path}[${i}]`, 'stasiun rusak atau ganda, dibuang');
			return;
		}
		seen.add(s.icao);
		out.push({ icao: s.icao, name: str(s.name, s.icao), lat: s.lat, lon: s.lon });
	});
	return out;
}

function nearestStation(ctx: Ctx, v: unknown, fallback: NearestStation | null, path: string): NearestStation | null {
	if (v === undefined) return fallback;
	if (v === null) return null;
	if (!isObj(v) || typeof v.icao !== 'string' || v.icao === '' || !isNum(v.distance_km) || v.distance_km < 0) {
		ctx.note(path, 'stasiun terdekat rusak, diabaikan');
		return null;
	}
	return { icao: v.icao, name: str(v.name, v.icao), distance_km: v.distance_km };
}

const SKILL = ['baik', 'sedang', 'lemah'] as const;
const RAIN_SKILL = ['baik', 'sedang', 'lemah', 'setara'] as const;

/** Rekam jejak per variabel hanya sah untuk titik berjangkauan 'observed'; selain itu selalu null. */
function skillByVar(ctx: Ctx, v: unknown, cov: Coverage, path: string): SkillByVar | null {
	if (v === undefined || v === null) return null;
	if (!isObj(v)) {
		ctx.note(path, 'bukan objek, diabaikan');
		return null;
	}
	if (cov !== 'observed') {
		// server selalu mengirim objeknya; hanya label yang terisi yang bertentangan dengan jangkauannya
		if ((v.t ?? null) !== null || (v.rain ?? null) !== null) ctx.note(path, 'ada label rekam jejak tanpa observasi di titik ini, diabaikan');
		return null;
	}
	const label = <T extends string>(x: unknown, allowed: readonly T[], k: string): T | null => {
		const l = oneOf(x, allowed);
		if (l === null && x !== undefined && x !== null) ctx.note(`${path}.${k}`, 'label tak dikenal, diabaikan');
		return l;
	};
	return { t: label(v.t, SKILL, 't'), rain: label(v.rain, RAIN_SKILL, 'rain') };
}

/** Laporan stasiun terakhir. Hanya diterima untuk lokasi berjangkauan 'observed'. */
function observedNow(ctx: Ctx, v: unknown, cov: Coverage, path: string): ObservedNow | null {
	if (v === undefined || v === null) return null;
	if (!isObj(v) || !isNum(v.at) || v.at <= 0 || typeof v.station !== 'string' || v.station === '') {
		ctx.note(path, 'laporan stasiun rusak, diabaikan');
		return null;
	}
	if (cov !== 'observed') {
		ctx.note(path, 'ada laporan stasiun untuk lokasi tanpa observasi, diabaikan');
		return null;
	}
	return { at: v.at, station: v.station, t: num(v.t), rh: num(v.rh), ws: num(v.ws), wd: deg(v.wd), rain: bit(v.rain) };
}

// ---------------------------------------------------------------------------
// Per kind

function location(ctx: Ctx, v: unknown, path: string): Location | null {
	if (!isObj(v) || typeof v.id !== 'string' || v.id === '' || !isNum(v.lat) || !isNum(v.lon)) {
		ctx.note(path, 'lokasi rusak, dibuang');
		return null;
	}
	const st = v.station;
	const station =
		isObj(st) && typeof st.icao === 'string'
			? {
					icao: st.icao,
					name: str(st.name, st.icao),
					lat: isNum(st.lat) ? st.lat : v.lat,
					lon: isNum(st.lon) ? st.lon : v.lon,
					distance_km: isNum(st.distance_km) ? st.distance_km : 0
				}
			: null;
	// Tanpa penanda eksplisit, lokasi TIDAK dianggap terverifikasi.
	const verified = v.verified === true;
	return {
		id: v.id,
		name: str(v.name, v.id),
		region: str(v.region),
		lat: v.lat,
		lon: v.lon,
		adm4: strOrNull(v.adm4),
		station,
		verified,
		weights_from: strOrNull(v.weights_from),
		coverage: coverage(ctx, v.coverage, verified, `${path}.coverage`),
		// opsional: payload lama hanya mengenal stasiun milik lokasi itu sendiri
		nearest_station: nearestStation(
			ctx,
			v.nearest_station,
			station ? { icao: station.icao, name: station.name, distance_km: station.distance_km } : null,
			`${path}.nearest_station`
		)
	};
}

function locationsData(ctx: Ctx, d: Obj): LocationsData {
	const locations = list(ctx, d.locations, 'data.locations')
		.map((l, i) => location(ctx, l, `data.locations[${i}]`))
		.filter((l): l is Location => l !== null);
	const seen = new Set<string>();
	const unique = locations.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
	let def = str(d.default_location_id);
	if (!seen.has(def)) {
		if (unique.length > 0) ctx.note('data.default_location_id', 'tidak ada di daftar lokasi');
		def = unique[0]?.id ?? '';
	}
	// opsional: payload lama di cache belum punya radius jangkauan maupun daftar stasiun
	const observedKm = radiusKm(ctx, d.observed_radius_km, DEFAULT_OBSERVED_RADIUS_KM, 'data.observed_radius_km');
	let derivedKm = radiusKm(ctx, d.derived_radius_km, DEFAULT_DERIVED_RADIUS_KM, 'data.derived_radius_km');
	if (derivedKm < observedKm) {
		ctx.note('data.derived_radius_km', 'lebih kecil dari observed_radius_km, disamakan');
		derivedKm = observedKm;
	}
	return {
		default_location_id: def,
		bbox: bbox(ctx, d.bbox, 'data.bbox', unique),
		// opsional: payload lama di cache belum punya radius cakupan
		coverage_radius_km: isNum(d.coverage_radius_km) && d.coverage_radius_km > 0 ? d.coverage_radius_km : DEFAULT_COVERAGE_RADIUS_KM,
		observed_radius_km: observedKm,
		derived_radius_km: derivedKm,
		stations: stations(ctx, d.stations, 'data.stations'),
		locations: unique
	};
}

function mapData(ctx: Ctx, d: Obj, generatedAt: number): MapData {
	const ax = axis(ctx, d.times, 'data.times');
	const points: MapPoint[] = [];
	list(ctx, d.points, 'data.points').forEach((p, i) => {
		const path = `data.points[${i}]`;
		if (!isObj(p) || typeof p.location_id !== 'string' || !isNum(p.lat) || !isNum(p.lon)) {
			ctx.note(path, 'titik rusak, dibuang');
			return;
		}
		const sk = isObj(p.skill) ? p.skill : {};
		const verified = p.verified === true;
		const cov = coverage(ctx, p.coverage, verified, `${path}.coverage`);
		points.push({
			location_id: p.location_id,
			name: str(p.name, p.location_id),
			lat: p.lat,
			lon: p.lon,
			verified,
			coverage: cov,
			skill: {
				t_mae: num(sk.t_mae),
				rain_bss: num(sk.rain_bss),
				label: oneOf(sk.label, SKILL),
				// opsional: payload lama belum memisahkan rekam jejak per variabel
				by_var: skillByVar(ctx, sk.by_var, cov, `${path}.skill.by_var`)
			},
			rain_prob: col(ctx, ax, p.rain_prob, `${path}.rain_prob`, unit01),
			precip: col(ctx, ax, p.precip, `${path}.precip`, num),
			t: col(ctx, ax, p.t, `${path}.t`, num),
			ws: col(ctx, ax, p.ws, `${path}.ws`, num),
			wd: col(ctx, ax, p.wd, `${path}.wd`, num),
			confidence: col(ctx, ax, p.confidence, `${path}.confidence`, unit01)
		});
	});
	return {
		bbox: bbox(ctx, d.bbox, 'data.bbox', points),
		times: ax.times,
		now_index: nowIndex(d.now_index, ax.times, generatedAt),
		points
	};
}

function forecastDay(v: unknown): ForecastDay | null {
	if (!isObj(v) || typeof v.date !== 'string') return null;
	return {
		date: v.date,
		from: isNum(v.from) ? v.from : 0,
		to: isNum(v.to) ? v.to : 0,
		t_min: num(v.t_min),
		t_max: num(v.t_max),
		precip: num(v.precip),
		rain_prob: unit01(v.rain_prob),
		confidence: unit01(v.confidence),
		confidence_label: confLabel(v.confidence_label),
		text: str(v.text)
	};
}

function weightMap(v: unknown): Record<string, number> {
	const out: Record<string, number> = {};
	if (isObj(v)) {
		for (const [k, w] of Object.entries(v)) if (isNum(w)) out[k] = w;
	}
	return out;
}

function forecastData(ctx: Ctx, d: Obj, key: string): ForecastData {
	const loc =
		location(ctx, d.location, 'data.location') ??
		({
			id: key,
			name: key || 'Lokasi',
			region: '',
			lat: 0,
			lon: 0,
			adm4: null,
			station: null,
			verified: false,
			weights_from: null,
			coverage: 'none',
			nearest_station: null
		} satisfies Location);

	const s = isObj(d.summary) ? d.summary : (ctx.note('data.summary', 'tidak ada'), {} as Obj);
	const h = obj(d.hourly, 'data.hourly');
	const hx = axis(ctx, h.times, 'data.hourly.times');
	const hc = (k: string) => col(ctx, hx, h[k], `data.hourly.${k}`, num);

	const b = isObj(d.blocks_3h) ? d.blocks_3h : (ctx.note('data.blocks_3h', 'tidak ada'), { times: [] } as Obj);
	const bx = axis(ctx, b.times, 'data.blocks_3h.times');

	const w = isObj(d.weights) ? d.weights : (ctx.note('data.weights', 'tidak ada'), {} as Obj);
	let basis = oneOf(w.basis, ['verified', 'borrowed', 'equal'] as const);
	if (basis === null) {
		// Tanpa keterangan, jangan mengaku terverifikasi.
		ctx.note('data.weights.basis', 'tak dikenal, dianggap bobot rata');
		basis = 'equal';
	}

	return {
		location: loc,
		observed_now: observedNow(ctx, d.observed_now, loc.coverage, 'data.observed_now'),
		summary: {
			text: str(s.text),
			confidence: unit01(s.confidence),
			confidence_label: confLabel(s.confidence_label),
			period_from: isNum(s.period_from) ? s.period_from : 0,
			period_to: isNum(s.period_to) ? s.period_to : 0,
			sources: Array.isArray(s.sources)
				? s.sources.filter((x): x is string => typeof x === 'string')
				: [],
			bmkg_text: strOrNull(s.bmkg_text),
			// tanpa pernyataan eksplisit 'validated', label keyakinan dianggap eksperimental
			confidence_status: s.confidence_status === 'validated' ? 'validated' : 'experimental'
		},
		hourly: {
			times: hx.times,
			t: hc('t'),
			rh: hc('rh'),
			precip: hc('precip'),
			ws: hc('ws'),
			wd: hc('wd'),
			tcc: hc('tcc'),
			rain_prob: col(ctx, hx, h.rain_prob, 'data.hourly.rain_prob', unit01),
			confidence: col(ctx, hx, h.confidence, 'data.hourly.confidence', unit01),
			t_spread: hc('t_spread'),
			n_models: col(ctx, hx, h.n_models, 'data.hourly.n_models', (v) => int(v))
		},
		blocks_3h: {
			times: bx.times,
			rain_prob: col(ctx, bx, b.rain_prob, 'data.blocks_3h.rain_prob', unit01),
			precip: col(ctx, bx, b.precip, 'data.blocks_3h.precip', num),
			confidence: col(ctx, bx, b.confidence, 'data.blocks_3h.confidence', unit01),
			bmkg_rain: col(ctx, bx, b.bmkg_rain, 'data.blocks_3h.bmkg_rain', bit),
			bmkg_desc: col(ctx, bx, b.bmkg_desc, 'data.blocks_3h.bmkg_desc', strOrNull)
		},
		daily: list(ctx, d.daily, 'data.daily')
			.map(forecastDay)
			.filter((x): x is ForecastDay => x !== null),
		weights: {
			basis,
			window_days: int(w.window_days),
			n_days: int(w.n_days),
			t: weightMap(w.t),
			rain: weightMap(w.rain)
		}
	};
}

const SERIES_ROLES = ['model', 'official', 'blend', 'observation'] as const;

function compareData(ctx: Ctx, d: Obj, key: string, generatedAt: number): CompareData {
	const ax = axis(ctx, d.times, 'data.times');
	const series: CompareSeries[] = [];
	const seen = new Set<string>();
	list(ctx, d.series, 'data.series').forEach((s, i) => {
		const path = `data.series[${i}]`;
		if (!isObj(s) || typeof s.id !== 'string' || s.id === '' || seen.has(s.id)) {
			ctx.note(path, 'deret rusak atau ganda, dibuang');
			return;
		}
		seen.add(s.id);
		const c = (k: string) => col(ctx, ax, s[k], `${path}.${k}`, num);
		series.push({
			id: s.id,
			label: str(s.label, s.id),
			role: oneOf(s.role, SERIES_ROLES) ?? 'model',
			issued_at: num(s.issued_at),
			in_blend: s.in_blend === true,
			t: c('t'),
			rh: c('rh'),
			precip: c('precip'),
			ws: c('ws'),
			// opsional: payload lama di cache belum punya arah angin
			wd: s.wd === undefined ? ax.src.map(() => null) : col(ctx, ax, s.wd, `${path}.wd`, deg),
			tcc: c('tcc'),
			rain: col(ctx, ax, s.rain, `${path}.rain`, bit)
		});
	});

	const rs = isObj(d.rain_strip) ? d.rain_strip : (ctx.note('data.rain_strip', 'tidak ada'), { times: [] } as Obj);
	const rx = axis(ctx, rs.times, 'data.rain_strip.times');
	const rows: RainStripRow[] = [];
	list(ctx, rs.rows, 'data.rain_strip.rows').forEach((r, i) => {
		const path = `data.rain_strip.rows[${i}]`;
		if (!isObj(r) || typeof r.id !== 'string') {
			ctx.note(path, 'baris rusak, dibuang');
			return;
		}
		rows.push({
			id: r.id,
			label: str(r.label, r.id),
			role: oneOf(r.role, SERIES_ROLES) ?? 'model',
			precip: col(ctx, rx, r.precip, `${path}.precip`, num),
			rain: col(ctx, rx, r.rain, `${path}.rain`, bit),
			prob: Array.isArray(r.prob) ? col(ctx, rx, r.prob, `${path}.prob`, unit01) : null
		});
	});

	return {
		location_id: str(d.location_id, key),
		times: ax.times,
		now_index: nowIndex(d.now_index, ax.times, generatedAt),
		series,
		rain_strip: {
			threshold_mm: isNum(rs.threshold_mm) && rs.threshold_mm > 0 ? rs.threshold_mm : 0.5,
			times: rx.times,
			rows
		}
	};
}

function scoreRow(ctx: Ctx, v: unknown, path: string): ScoreRow | null {
	if (!isObj(v) || typeof v.id !== 'string') {
		ctx.note(path, 'baris skor rusak, dibuang');
		return null;
	}
	return {
		id: v.id,
		label: str(v.label, v.id),
		role: oneOf(v.role, ['model', 'official', 'blend', 'baseline'] as const) ?? 'model',
		in_blend: v.in_blend === true,
		n_hours: int(v.n_hours),
		t_mae: num(v.t_mae),
		t_bias: num(v.t_bias),
		t_mae_debiased: num(v.t_mae_debiased),
		n_days: int(v.n_days),
		rain_csi_daily: num(v.rain_csi_daily),
		rain_pod_daily: num(v.rain_pod_daily),
		rain_far_daily: num(v.rain_far_daily),
		rain_acc_daily: num(v.rain_acc_daily),
		rain_brier_daily: num(v.rain_brier_daily),
		n_blocks: int(v.n_blocks),
		rain_csi_3h: num(v.rain_csi_3h),
		rain_brier_3h: num(v.rain_brier_3h),
		weight_t: num(v.weight_t),
		weight_rain: num(v.weight_rain)
	};
}

function scoresData(ctx: Ctx, d: Obj, key: string): ScoresData {
	const buckets: ScoreBucket[] = [];
	list(ctx, d.buckets, 'data.buckets').forEach((b, i) => {
		const path = `data.buckets[${i}]`;
		const lead = isObj(b) ? oneOf(b.lead, ['d0', 'd1', 'd2'] as const) : null;
		if (!isObj(b) || lead === null) {
			ctx.note(path, 'bucket rusak, dibuang');
			return;
		}
		buckets.push({
			lead,
			label: str(b.label, lead),
			n_days: int(b.n_days),
			rows: list(ctx, b.rows, `${path}.rows`)
				.map((r, j) => scoreRow(ctx, r, `${path}.rows[${j}]`))
				.filter((r): r is ScoreRow => r !== null)
		});
	});
	let basis = oneOf(d.basis, ['verified', 'borrowed', 'none'] as const);
	if (basis === null) {
		ctx.note('data.basis', 'tak dikenal, dianggap tanpa verifikasi');
		basis = 'none';
	}
	return {
		location_id: str(d.location_id, key),
		station: strOrNull(d.station),
		basis,
		window_days: int(d.window_days),
		window_from: strOrNull(d.window_from),
		window_to: strOrNull(d.window_to),
		rain_base_rate: unit01(d.rain_base_rate),
		buckets,
		notes: Array.isArray(d.notes) ? d.notes.filter((x): x is string => typeof x === 'string') : []
	};
}

function historyDay(v: unknown): HistoryDay | null {
	if (!isObj(v) || typeof v.date !== 'string') return null;
	return {
		date: v.date,
		t_obs_min: num(v.t_obs_min),
		t_obs_max: num(v.t_obs_max),
		t_blend_mae: num(v.t_blend_mae),
		t_best_single_mae: num(v.t_best_single_mae),
		rain_obs: bit(v.rain_obs),
		rain_prob: unit01(v.rain_prob),
		outcome: oneOf(v.outcome, ['hit', 'miss', 'false_alarm', 'correct_negative'] as const),
		confidence_label: confLabel(v.confidence_label)
	};
}

function historyData(ctx: Ctx, d: Obj, key: string): HistoryData {
	const t = isObj(d.totals) ? d.totals : (ctx.note('data.totals', 'tidak ada'), {} as Obj);
	const h = isObj(d.hourly) ? d.hourly : (ctx.note('data.hourly', 'tidak ada'), { times: [] } as Obj);
	const hx = axis(ctx, h.times, 'data.hourly.times');
	return {
		location_id: str(d.location_id, key),
		lead: str(d.lead, 'd1'),
		note: str(d.note),
		totals: {
			n_days: int(t.n_days),
			t_mae_blend: num(t.t_mae_blend),
			t_mae_best_single: num(t.t_mae_best_single),
			best_single_id: strOrNull(t.best_single_id),
			brier_blend: num(t.brier_blend),
			brier_climatology: num(t.brier_climatology),
			brier_best_single: num(t.brier_best_single),
			csi_blend: num(t.csi_blend),
			csi_best_single: num(t.csi_best_single)
		},
		days: list(ctx, d.days, 'data.days')
			.map(historyDay)
			.filter((x): x is HistoryDay => x !== null),
		hourly: {
			times: hx.times,
			t_obs: col(ctx, hx, h.t_obs, 'data.hourly.t_obs', num),
			t_blend: col(ctx, hx, h.t_blend, 'data.hourly.t_blend', num)
		},
		// opsional: payload lama di cache belum punya field ini
		confidence_check: (Array.isArray(d.confidence_check) ? d.confidence_check : []).flatMap((c) => {
			const label = isObj(c) ? oneOf(c.label, ['tinggi', 'sedang', 'rendah'] as const) : null;
			return isObj(c) && label ? [{ label, n_days: int(c.n_days), accuracy: unit01(c.accuracy) }] : [];
		})
	};
}

function ring(v: unknown): number[][] | null {
	if (!Array.isArray(v)) return null;
	const out: number[][] = [];
	for (const p of v) {
		if (
			Array.isArray(p) &&
			isNum(p[0]) &&
			isNum(p[1]) &&
			Math.abs(p[0]) <= 180 &&
			Math.abs(p[1]) <= 90
		) {
			out.push([p[0], p[1]]);
		}
	}
	if (out.length < 3) return null;
	const first = out[0]!;
	const last = out[out.length - 1]!;
	if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0]!, first[1]!]);
	return out;
}

function alertsData(ctx: Ctx, d: Obj): AlertsData {
	const alerts: Alert[] = [];
	list(ctx, d.alerts, 'data.alerts').forEach((a, i) => {
		if (!isObj(a)) {
			ctx.note(`data.alerts[${i}]`, 'peringatan rusak, dibuang');
			return;
		}
		const polygons = Array.isArray(a.polygons)
			? a.polygons.map(ring).filter((r): r is number[][] => r !== null)
			: [];
		alerts.push({
			id: typeof a.id === 'string' && a.id ? a.id : `alert-${i}`,
			event: str(a.event, 'Peringatan dini'),
			headline: str(a.headline),
			description: strOrNull(a.description),
			severity: strOrNull(a.severity),
			urgency: strOrNull(a.urgency),
			onset: num(a.onset),
			expires: num(a.expires),
			areas: Array.isArray(a.areas) ? a.areas.filter((x): x is string => typeof x === 'string') : [],
			polygons,
			source_url: safeUrl(a.source_url)
		});
	});
	return { alerts };
}

function insightsData(ctx: Ctx, d: Obj): InsightsData {
	const insights: Insight[] = [];
	list(ctx, d.insights, 'data.insights').forEach((v, i) => {
		if (!isObj(v) || typeof v.summary !== 'string') {
			ctx.note(`data.insights[${i}]`, 'insight rusak, dibuang');
			return;
		}
		insights.push({
			id: isNum(v.id) ? v.id : i,
			location_id: str(v.location_id),
			created_at: isNum(v.created_at) ? v.created_at : 0,
			period: str(v.period),
			summary: v.summary,
			model_ai: strOrNull(v.model_ai)
		});
	});
	return { insights };
}

function aiContextData(d: Obj): AiContextData {
	return { configured: d.configured === true, chips: chips(d.chips) };
}

function dataFor<K extends GetKind>(
	ctx: Ctx,
	kind: K,
	d: Obj,
	key: string,
	generatedAt: number
): DataByKind[K] {
	const table: { [P in GetKind]: () => DataByKind[P] } = {
		locations: () => locationsData(ctx, d),
		map: () => mapData(ctx, d, generatedAt),
		forecast: () => forecastData(ctx, d, key),
		compare: () => compareData(ctx, d, key, generatedAt),
		scores: () => scoresData(ctx, d, key),
		history: () => historyData(ctx, d, key),
		alerts: () => alertsData(ctx, d),
		insights: () => insightsData(ctx, d),
		ai_context: () => aiContextData(d)
	};
	return table[kind]();
}

// ---------------------------------------------------------------------------
// Pintu masuk

export type Parsed<T> =
	| { ok: true; value: T; issues: string[] }
	| { ok: false; failure: Failure };

const invalid = (reason: InvalidReason, message: string): { ok: false; failure: Failure } => ({
	ok: false,
	failure: { type: 'invalid', reason, message }
});

/**
 * @param raw   hasil JSON.parse, belum dipercaya
 * @param kind  kind yang diminta
 * @param key   id lokasi yang diminta; '' = global atau "lokasi bawaan" (key tidak diperiksa)
 */
export function parseEnvelope<K extends GetKind>(
	raw: unknown,
	kind: K,
	key: string
): Parsed<EnvelopeOf<K>> {
	if (!isObj(raw)) return invalid('shape', 'respons bukan objek');
	if (raw.schema_version !== SCHEMA_VERSION) {
		return invalid('schema_version', `schema_version ${String(raw.schema_version)} tidak didukung`);
	}
	if (raw.kind !== kind) {
		return invalid('wrong_kind', `kind '${String(raw.kind)}', seharusnya '${kind}'`);
	}
	const ctx = new Ctx();
	let actualKey = key;
	if (typeof raw.key === 'string') {
		if (PER_LOCATION_KINDS.has(kind) && key !== '' && raw.key !== key) {
			return invalid('wrong_key', `key '${raw.key}', seharusnya '${key}'`);
		}
		actualKey = raw.key;
	} else {
		ctx.note('key', 'tidak ada');
	}
	if (!isNum(raw.generated_at) || raw.generated_at <= 0) {
		return invalid('shape', 'generated_at tidak valid');
	}
	const generatedAt = raw.generated_at;
	let nextUpdateAt: number;
	if (isNum(raw.next_update_at)) {
		nextUpdateAt = raw.next_update_at;
	} else {
		ctx.note('next_update_at', 'tidak ada, dianggap satu jam setelah generated_at');
		nextUpdateAt = generatedAt + 3600;
	}
	if (!isObj(raw.data)) return invalid('shape', 'data bukan objek');

	try {
		const data = dataFor(ctx, kind, raw.data, actualKey, generatedAt);
		const env = {
			schema_version: SCHEMA_VERSION,
			kind,
			key: actualKey,
			generated_at: generatedAt,
			next_update_at: nextUpdateAt,
			tz: str(raw.tz, 'Asia/Jakarta'),
			utc_offset_s: isNum(raw.utc_offset_s) && Math.abs(raw.utc_offset_s) <= 50400 ? raw.utc_offset_s : 25200,
			health: health(ctx, raw.health),
			attribution: attribution(raw.attribution),
			data
		} as EnvelopeOf<K>;
		return { ok: true, value: env, issues: ctx.issues };
	} catch (e) {
		if (e instanceof ShapeError) return invalid('shape', e.message);
		return invalid('shape', e instanceof Error ? e.message : 'bentuk tidak dikenal');
	}
}

export function parseAiAnswer(raw: unknown): Parsed<AiAnswer> {
	if (!isObj(raw)) return invalid('shape', 'respons bukan objek');
	if (raw.schema_version !== SCHEMA_VERSION) {
		return invalid('schema_version', `schema_version ${String(raw.schema_version)} tidak didukung`);
	}
	if (raw.kind !== 'ai_answer') return invalid('wrong_kind', `kind '${String(raw.kind)}'`);
	const d = raw.data;
	if (!isObj(d) || typeof d.answer !== 'string' || d.answer.trim() === '') {
		return invalid('shape', 'jawaban kosong');
	}
	return {
		ok: true,
		issues: [],
		value: {
			answer: d.answer,
			model: str(d.model, 'tidak diketahui'),
			chips: chips(d.chips),
			insight_id: num(d.insight_id),
			generated_at: isNum(d.generated_at) ? d.generated_at : 0
		}
	};
}
