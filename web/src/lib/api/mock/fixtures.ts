/**
 * Data SIMULASI untuk mode mock. Deterministik: nilai hanya bergantung pada id lokasi,
 * id sumber, dan jam epoch, sehingga semua payload saling konsisten dan tidak berubah
 * saat dimuat ulang dalam jam yang sama.
 *
 * Angka di sini bukan hasil verifikasi nyata. UI wajib menandai mode simulasi.
 */
import type {
	AiContextData,
	AlertsData,
	Attribution,
	Bit,
	CompareData,
	CompareSeries,
	DataByKind,
	EnvelopeOf,
	ForecastData,
	GetKind,
	Health,
	HistoryData,
	InsightsData,
	Location,
	LocationsData,
	MapData,
	N,
	ObsStation,
	ObservedNow,
	RainSkillLabel,
	ScoreRow,
	ScoresData,
	SkillLabel,
	SourceHealth
} from '../types';
import { coverageAt } from '../../util/geo';
import { analysis } from './fixtures-analysis';

const H = 3600;
const OFFSET = 25200;
const BBOX: [number, number, number, number] = [108.5, -8.9, 114.7, -5.8];

export const MOCK_OBSERVED_RADIUS_KM = 25;
export const MOCK_DERIVED_RADIUS_KM = 100;

type BaseLocation = Omit<Location, 'coverage' | 'nearest_station'>;

const BASE_LOCATIONS: BaseLocation[] = [
	{
		id: 'keputih',
		name: 'Keputih, Surabaya',
		region: 'Jawa Timur',
		lat: -7.2897,
		lon: 112.8195,
		adm4: '35.78.09.1001',
		station: { icao: 'WARR', name: 'Juanda', lat: -7.3798, lon: 112.7869, distance_km: 10.6 },
		verified: true,
		weights_from: null
	},
	{
		id: 'semarang',
		name: 'Semarang',
		region: 'Jawa Tengah',
		lat: -6.9903,
		lon: 110.4229,
		adm4: '33.74.13.1004',
		station: { icao: 'WAHS', name: 'Ahmad Yani', lat: -6.9727, lon: 110.3742, distance_km: 5.7 },
		verified: true,
		weights_from: null
	},
	{
		id: 'kulonprogo',
		name: 'Kulon Progo (YIA)',
		region: 'DI Yogyakarta',
		lat: -7.9047,
		lon: 110.0572,
		adm4: '34.01.01.2003',
		station: { icao: 'WAHI', name: 'Yogyakarta Intl', lat: -7.9003, lon: 110.0573, distance_km: 0.5 },
		verified: true,
		weights_from: null
	},
	{
		id: 'banyuwangi',
		name: 'Banyuwangi',
		region: 'Jawa Timur',
		lat: -8.2192,
		lon: 114.3691,
		adm4: '35.10.25.2001',
		station: { icao: 'WADY', name: 'Banyuwangi', lat: -8.3102, lon: 114.3401, distance_km: 10.6 },
		verified: true,
		weights_from: null
	},
	{
		id: 'malang',
		name: 'Malang',
		region: 'Jawa Timur',
		lat: -7.9666,
		lon: 112.6326,
		adm4: '35.73.02.1007',
		station: null,
		verified: false,
		weights_from: 'keputih'
	},
	{
		id: 'solo',
		name: 'Solo',
		region: 'Jawa Tengah',
		lat: -7.5755,
		lon: 110.8243,
		adm4: '33.72.03.1009',
		station: null,
		verified: false,
		weights_from: 'semarang'
	},
	{
		id: 'pati',
		name: 'Pati',
		region: 'Jawa Tengah',
		lat: -6.7559,
		lon: 111.038,
		adm4: '33.18.10.1007',
		station: null,
		verified: false,
		weights_from: 'semarang'
	},
	{
		id: 'juwana',
		name: 'Juwana, Pati',
		region: 'Jawa Tengah',
		lat: -6.715,
		lon: 111.151,
		adm4: '33.18.08.2025',
		station: null,
		verified: false,
		weights_from: 'semarang'
	},
	{
		id: 'rembang',
		name: 'Rembang',
		region: 'Jawa Tengah',
		lat: -6.7083,
		lon: 111.3417,
		adm4: '33.17.10.2026',
		station: null,
		verified: false,
		weights_from: 'semarang'
	}
];

/** Semua stasiun observasi aktif dalam simulasi. */
export const MOCK_STATIONS: ObsStation[] = BASE_LOCATIONS.flatMap((l) => (l.station ? [{ icao: l.station.icao, name: l.station.name, lat: l.station.lat, lon: l.station.lon }] : []));

/**
 * Jangkauan dihitung dari jarak ke stasiun terdekat, sama seperti server, sehingga ketiga tingkat
 * muncul: empat lokasi 'observed', empat 'derived', dan Rembang (lebih dari 100 km dari stasiun
 * mana pun) 'none'. Lokasi 'none' tidak meminjam bobot.
 */
export const MOCK_LOCATIONS: Location[] = BASE_LOCATIONS.map((l) => {
	const c = coverageAt(l.lat, l.lon, MOCK_STATIONS, { observedKm: MOCK_OBSERVED_RADIUS_KM, derivedKm: MOCK_DERIVED_RADIUS_KM });
	return {
		...l,
		weights_from: c.tier === 'derived' ? l.weights_from : null,
		coverage: c.tier,
		nearest_station: c.station && c.km !== null ? { icao: c.station.icao, name: c.station.name, distance_km: Math.round(c.km * 10) / 10 } : null
	};
});

export interface ModelDef {
	id: string;
	label: string;
	bias: number; // °C
	wet: number; // pengali hujan
	noise: number;
	lag: number; // jam
}

export const MOCK_MODELS: ModelDef[] = [
	{ id: 'icon_global', label: 'ICON', bias: 0.3, wet: 0.95, noise: 0.7, lag: 0 },
	{ id: 'ukmo_global_deterministic_10km', label: 'UKMO', bias: -0.2, wet: 1.05, noise: 0.8, lag: 1 },
	{ id: 'meteofrance_arpege_world', label: 'ARPEGE', bias: 0.5, wet: 0.85, noise: 0.9, lag: -1 },
	{ id: 'gfs_global', label: 'GFS', bias: 0.7, wet: 1.2, noise: 1.0, lag: 1 },
	{ id: 'ecmwf_ifs', label: 'ECMWF IFS', bias: -1.3, wet: 1.5, noise: 0.6, lag: 0 },
	{ id: 'ecmwf_aifs025_single', label: 'ECMWF AIFS', bias: -1.6, wet: 1.4, noise: 0.7, lag: -1 }
];

const ATTRIBUTION: Attribution[] = [
	{ name: 'BMKG', url: 'https://www.bmkg.go.id', note: 'Prakiraan cuaca dan peringatan dini' },
	{ name: 'Open-Meteo', url: 'https://open-meteo.com', note: 'Model global, CC BY 4.0' },
	{ name: 'Iowa Environmental Mesonet', url: 'https://mesonet.agron.iastate.edu', note: 'Observasi METAR' }
];

/* ---------- derau deterministik ---------- */

const HASHES = new Map<string, number>();

export function hash(s: string): number {
	const known = HASHES.get(s);
	if (known !== undefined) return known;
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	HASHES.set(s, h >>> 0);
	return h >>> 0;
}

/** 0..1 dari (benih, n) */
export function rnd(seed: number, n: number): number {
	let t = (seed + Math.imul(n | 0, 0x9e3779b1)) | 0;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** derau halus -1..1 dengan simpul setiap `step` jam */
export function smooth(seed: number, hour: number, step: number): number {
	const x = hour / step;
	const i = Math.floor(x);
	const f = x - i;
	const a = rnd(seed, i) * 2 - 1;
	const b = rnd(seed, i + 1) * 2 - 1;
	const u = f * f * (3 - 2 * f);
	return a + (b - a) * u;
}

/** batas peluang pada kontrak: tidak pernah 0% atau 100% */
export const clampProb = (p: number): number => Math.min(0.98, Math.max(0.02, p));

export const r1 = (v: number): number => Math.round(v * 10) / 10;
export const r2 = (v: number): number => Math.round(v * 100) / 100;
export const r3 = (v: number): number => Math.round(v * 1000) / 1000;

/* ---------- "kebenaran" dan model ---------- */

export interface Site {
	seed: number;
	base: number;
	amp: number;
	wet: number;
}

export function site(loc: Location): Site {
	const seed = hash(loc.id);
	const upland = loc.id === 'malang' ? -3.2 : 0;
	return { seed, base: 27.6 + upland + (rnd(seed, 1) - 0.5), amp: 3.4 + rnd(seed, 2), wet: 0.8 + rnd(seed, 3) * 0.5 };
}

export const localHour = (hour: number): number => (((hour + 7) % 24) + 24) % 24;

export function truthT(s: Site, hour: number): number {
	return s.base + s.amp * Math.cos(((localHour(hour) - 14) / 24) * 2 * Math.PI) + smooth(s.seed + 11, hour, 9) * 1.1;
}

/** mm selama jam yang berakhir di `hour` */
export function truthP(s: Site, hour: number): number {
	const lh = localHour(hour);
	const day = Math.floor((hour + 7) / 24);
	const wetDay = rnd(s.seed + 23, day); // 0..1
	const peak = Math.exp(-((lh - 16) ** 2) / 10) + 0.25 * Math.exp(-((lh - 3) ** 2) / 8);
	const cell = (smooth(s.seed + 37, hour, 3) + 1) / 2;
	const v = wetDay * s.wet * peak * cell * 9 - 0.9;
	return v > 0 ? v : 0;
}

export function truthWs(s: Site, hour: number): number {
	return Math.max(1, 9 + 5 * Math.sin(((localHour(hour) - 9) / 24) * 2 * Math.PI) + smooth(s.seed + 41, hour, 7) * 4);
}
export function truthWd(s: Site, hour: number): number {
	return (((285 + smooth(s.seed + 43, hour, 12) * 50) % 360) + 360) % 360;
}
export function truthRh(s: Site, hour: number): number {
	return Math.min(99, Math.max(45, 78 - 14 * Math.cos(((localHour(hour) - 14) / 24) * 2 * Math.PI) + smooth(s.seed + 47, hour, 8) * 6));
}
export function truthTcc(s: Site, hour: number): number {
	return Math.min(100, Math.max(5, 62 + smooth(s.seed + 53, hour, 6) * 35 + truthP(s, hour) * 8));
}

export function modelT(s: Site, m: ModelDef, hour: number): number {
	return truthT(s, hour + m.lag * 0.5) + m.bias + smooth(s.seed + hash(m.id), hour, 5) * m.noise;
}
export function modelP(s: Site, m: ModelDef, hour: number): number {
	const k = 0.6 + ((smooth(s.seed + hash(m.id) + 5, hour, 6) + 1) / 2) * 0.9;
	return truthP(s, hour - m.lag) * m.wet * k;
}

export interface Weights {
	t: Record<string, number>;
	rain: Record<string, number>;
}

/** Bobot rata: dipakai lokasi tanpa verifikasi (jangkauan 'none'). */
function equalWeights(models: readonly ModelDef[]): Weights {
	const t: Record<string, number> = {};
	const rain: Record<string, number> = {};
	for (const m of models) {
		t[m.id] = 1 / models.length;
		rain[m.id] = 1 / models.length;
	}
	return { t, rain };
}

/** Model yang prakiraannya macet pada skenario 'frozen'. */
const FROZEN_ID = 'gfs_global';
const FROZEN_AGE_H = 50;

const modelsIn = (o: Pick<FixtureOptions, 'frozen'>): ModelDef[] => (o.frozen ? MOCK_MODELS.filter((m) => m.id !== FROZEN_ID) : MOCK_MODELS);
/** Model yang ikut gabungan: yang punya bobot. */
export const weighted = (w: Weights): ModelDef[] => MOCK_MODELS.filter((m) => m.id in w.rain);

export function weightsFor(o: Pick<FixtureOptions, 'frozen'>, loc?: Location): Weights {
	const models = modelsIn(o);
	if (loc?.coverage === 'none') return equalWeights(models);
	const t: Record<string, number> = {};
	const rain: Record<string, number> = {};
	let st = 0;
	let sr = 0;
	for (const m of models) {
		t[m.id] = 1 / (0.6 + m.noise);
		rain[m.id] = 1 / (0.5 + Math.abs(m.wet - 1) * 2 + m.noise * 0.3);
		st += t[m.id];
		sr += rain[m.id];
	}
	for (const m of models) {
		t[m.id] = r3(t[m.id] / st);
		rain[m.id] = r3(rain[m.id] / sr);
	}
	return { t, rain };
}

interface Blend {
	t: number;
	precip: number;
	spread: number;
}

export function blendAt(s: Site, w: Weights, hour: number): Blend {
	let t = 0;
	let p = 0;
	const vals: number[] = [];
	for (const m of weighted(w)) {
		const tv = modelT(s, m, hour) - m.bias; // koreksi bias
		vals.push(tv);
		t += tv * w.t[m.id];
		p += (modelP(s, m, hour) / m.wet) * w.rain[m.id];
	}
	const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
	const spread = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
	return { t, precip: p, spread };
}

/** peluang hujan blok 3 jam yang dimulai pada `hour0` = porsi berbobot model >= ambang, dalam batas kontrak */
export function rainProbBlock(s: Site, w: Weights, hour0: number): number {
	let p = 0;
	for (const m of weighted(w)) {
		let sum = 0;
		for (let k = 1; k <= 3; k++) sum += modelP(s, m, hour0 + k);
		if (sum >= 0.5) p += w.rain[m.id];
	}
	return clampProb(p);
}

/** Kategori BMKG simulasi untuk blok yang dimulai pada `hour0`; satu nilai yang sama di prakiraan dan perbandingan. */
export function bmkgRain(s: Site, hour0: number): 0 | 1 {
	const truth = truthP(s, hour0 + 1) + truthP(s, hour0 + 2) + truthP(s, hour0 + 3);
	return truth * (0.7 + rnd(s.seed + 71, hour0)) >= 0.5 ? 1 : 0;
}

/** Sama dengan frasa harian server; paling jauh "bisa hujan, bisa tidak" bila rentangnya tinggal satu blok. */
function rainPhrase(p: number, singleBlock: boolean): string {
	const pc = singleBlock ? Math.min(50, Math.round(p * 100)) : Math.round(p * 100);
	return pc >= 60 ? 'kemungkinan besar hujan' : pc >= 20 ? 'bisa hujan, bisa tidak' : 'kemungkinan besar tidak hujan';
}

export function confidenceAt(prob: number, spread: number): number {
	const agree = Math.abs(prob - 0.5) * 2; // 1 = model sepakat
	return Math.min(0.97, Math.max(0.2, 0.35 + 0.45 * agree + 0.2 * (1 - Math.min(1, spread / 1.5))));
}

/** awal blok 3 jam (sejajar 00/03/06 WIB) yang memuat jam mulai `hour` */
export const blockStart = (hour: number): number => hour - (((hour + 7) % 3) + 3) % 3;

/* ---------- envelope ---------- */

export interface FixtureOptions {
	/** epoch detik "sekarang" */
	now: number;
	/** BMKG gagal (HTTP 403) */
	bmkgDown?: boolean;
	/** umpan peringatan dini gagal (HTTP 503) */
	alertsDown?: boolean;
	/** prakiraan satu model macet dan keluar dari gabungan */
	frozen?: boolean;
}

function sourceHealth(o: FixtureOptions): SourceHealth[] {
	const { now, bmkgDown = false, alertsDown = false } = o;
	const gen = Math.floor(now / H) * H;
	const out: SourceHealth[] = [
		{
			id: 'bmkg',
			label: 'BMKG',
			role: 'official',
			state: bmkgDown ? 'error' : 'ok',
			last_success_at: bmkgDown ? gen - 26 * H : gen - 300,
			last_attempt_at: gen - 300,
			detail: bmkgDown ? 'HTTP 403' : null
		},
		{
			id: 'bmkg_alerts',
			label: 'Peringatan dini BMKG',
			role: 'official',
			state: alertsDown ? 'stale' : 'ok',
			last_success_at: alertsDown ? gen - 5 * H : gen - 300,
			last_attempt_at: gen - 300,
			detail: alertsDown ? 'HTTP 503' : null
		}
	];
	for (const m of MOCK_MODELS) {
		const old = !!o.frozen && m.id === FROZEN_ID;
		out.push({
			id: m.id,
			label: m.label,
			role: 'model',
			state: old ? 'stale' : 'ok',
			last_success_at: gen - 240,
			last_attempt_at: gen - 240,
			detail: old ? `prakiraan terakhirnya dibuat ${FROZEN_AGE_H} jam lalu, jadi tidak ikut gabungan` : null
		});
	}
	for (const l of MOCK_LOCATIONS) {
		if (!l.station) continue;
		out.push({
			id: `metar:${l.station.icao}`,
			label: `METAR ${l.station.icao}`,
			role: 'observation',
			state: 'ok',
			last_success_at: gen - 180,
			last_attempt_at: gen - 180,
			detail: null
		});
	}
	return out;
}

function envelope<K extends GetKind>(kind: K, key: string, data: DataByKind[K], o: FixtureOptions): EnvelopeOf<K> {
	const gen = Math.floor(o.now / H) * H + 120;
	const generated = gen > o.now ? gen - H : gen;
	const problems = [
		o.bmkgDown && 'BMKG tidak bisa diambil (HTTP 403). Prakiraan gabungan dihitung dari model global saja.',
		o.alertsDown && 'Peringatan dini BMKG tidak bisa diambil (HTTP 503).',
		o.frozen && 'Prakiraan GFS tertinggal dan tidak ikut gabungan.'
	].filter((x): x is string => !!x);
	const health: Health = { state: problems.length ? 'degraded' : 'ok', message: problems.join(' ') || null, sources: sourceHealth(o) };
	return {
		schema_version: 1,
		kind,
		key,
		generated_at: generated,
		next_update_at: generated + H,
		tz: 'Asia/Jakarta',
		utc_offset_s: OFFSET,
		health,
		attribution: ATTRIBUTION,
		data
	} as EnvelopeOf<K>;
}

export function findLoc(id: string): Location | null {
	return MOCK_LOCATIONS.find((l) => l.id === id) ?? null;
}

/* ---------- payload ---------- */

function locations(): LocationsData {
	return {
		default_location_id: 'keputih',
		bbox: BBOX,
		coverage_radius_km: 25,
		observed_radius_km: MOCK_OBSERVED_RADIUS_KM,
		derived_radius_km: MOCK_DERIVED_RADIUS_KM,
		stations: MOCK_STATIONS,
		locations: MOCK_LOCATIONS
	};
}

/** Rekam jejak simulasi untuk lokasi 'observed'. Banyuwangi sengaja tidak mengalahkan klimatologi untuk hujan. */
const SKILL_NUMBERS: Record<string, { t_mae: number; rain_bss: number; label: SkillLabel }> = {
	keputih: { t_mae: 0.92, rain_bss: 0.41, label: 'baik' },
	semarang: { t_mae: 1.08, rain_bss: 0.33, label: 'baik' },
	kulonprogo: { t_mae: 1.31, rain_bss: 0.19, label: 'sedang' },
	banyuwangi: { t_mae: 1.62, rain_bss: -0.02, label: 'lemah' }
};

function skillFor(loc: Location): MapData['points'][number]['skill'] {
	const n = SKILL_NUMBERS[loc.id];
	if (loc.coverage !== 'observed' || !n) return { t_mae: null, rain_bss: null, label: null, by_var: null };
	const t: SkillLabel = n.t_mae <= 1 ? 'baik' : n.t_mae <= 1.5 ? 'sedang' : 'lemah';
	const rain: RainSkillLabel = n.rain_bss <= 0 ? 'setara' : n.rain_bss >= 0.3 ? 'baik' : n.rain_bss >= 0.1 ? 'sedang' : 'lemah';
	return { ...n, by_var: { t, rain } };
}

function mapData(o: FixtureOptions): MapData {
	const h0 = Math.floor(o.now / H);
	const times: number[] = [];
	for (let h = h0 - 6; h <= h0 + 72; h++) times.push(h * H);
	return {
		bbox: BBOX,
		times,
		now_index: 6,
		points: MOCK_LOCATIONS.map((l) => {
			const s = site(l);
			const w = weightsFor(o, l);
			const rain_prob: N[] = [];
			const precip: N[] = [];
			const t: N[] = [];
			const ws: N[] = [];
			const wd: N[] = [];
			const confidence: N[] = [];
			for (let h = h0 - 6; h <= h0 + 72; h++) {
				const b = blendAt(s, w, h);
				const p = rainProbBlock(s, w, blockStart(h - 1)); // cap jam menandai akhir jamnya
				rain_prob.push(r2(p));
				precip.push(r1(b.precip));
				t.push(r1(b.t));
				ws.push(r1(truthWs(s, h)));
				wd.push(Math.round(truthWd(s, h)));
				confidence.push(l.coverage === 'none' ? null : r2(confidenceAt(p, b.spread) * (l.verified ? 1 : 0.8)));
			}
			return { location_id: l.id, name: l.name, lat: l.lat, lon: l.lon, verified: l.verified, coverage: l.coverage, skill: skillFor(l), rain_prob, precip, t, ws, wd, confidence };
		})
	};
}

function confLabel(c: number): 'tinggi' | 'sedang' | 'rendah' {
	return c >= 0.7 ? 'tinggi' : c >= 0.5 ? 'sedang' : 'rendah';
}

/** Laporan METAR simulasi: sama dengan deret observasi pada perbandingan, sesekali hilang. */
export function obsReport(s: Site, hour: number): Omit<ObservedNow, 'at' | 'station'> | null {
	if (rnd(s.seed + 91, hour) < 0.04) return null;
	return {
		t: Math.round(truthT(s, hour)),
		rh: Math.round(truthRh(s, hour)),
		ws: r1(truthWs(s, hour)),
		wd: (Math.round(truthWd(s, hour) / 10) * 10) % 360,
		rain: truthP(s, hour) > 0.1 ? 1 : 0
	};
}

/** Laporan stasiun terakhir dalam 3 jam; hanya untuk lokasi berjangkauan 'observed'. */
function observedNow(loc: Location, s: Site, h0: number): ObservedNow | null {
	if (loc.coverage !== 'observed' || !loc.nearest_station) return null;
	for (let h = h0; h > h0 - 3; h--) {
		const r = obsReport(s, h);
		if (r) return { at: h * H, station: loc.nearest_station.icao, ...r };
	}
	return null;
}

function forecast(loc: Location, o: FixtureOptions): ForecastData {
	const s = site(loc);
	const w = weightsFor(o, loc);
	const models = modelsIn(o);
	const none = loc.coverage === 'none';
	const h0 = Math.floor(o.now / H);
	const hourly: ForecastData['hourly'] = { times: [], t: [], rh: [], precip: [], ws: [], wd: [], tcc: [], rain_prob: [], confidence: [], t_spread: [], n_models: [] };
	for (let h = h0; h <= h0 + 72; h++) {
		const b = blendAt(s, w, h);
		const p = rainProbBlock(s, w, blockStart(h - 1)); // cap jam menandai akhir jamnya
		hourly.times.push(h * H);
		hourly.t.push(r1(b.t));
		hourly.rh.push(Math.round(truthRh(s, h)));
		hourly.precip.push(r1(b.precip));
		hourly.ws.push(r1(truthWs(s, h)));
		hourly.wd.push(Math.round(truthWd(s, h)));
		hourly.tcc.push(Math.round(truthTcc(s, h)));
		hourly.rain_prob.push(r2(p));
		hourly.confidence.push(none ? null : r2(confidenceAt(p, b.spread)));
		hourly.t_spread.push(r2(b.spread));
		hourly.n_models.push(models.length);
	}
	const blocks: ForecastData['blocks_3h'] = { times: [], rain_prob: [], precip: [], confidence: [], bmkg_rain: [], bmkg_desc: [] };
	const hasBmkg = loc.adm4 !== null && !o.bmkgDown;
	for (let h = blockStart(h0); h < h0 + 72; h += 3) {
		const p = rainProbBlock(s, w, h);
		let sum = 0;
		let spread = 0;
		for (let k = 1; k <= 3; k++) {
			const b = blendAt(s, w, h + k);
			sum += b.precip;
			spread += b.spread / 3;
		}
		const bm: Bit = hasBmkg ? bmkgRain(s, h) : null;
		blocks.times.push(h * H);
		blocks.rain_prob.push(r2(p));
		blocks.precip.push(r1(sum));
		blocks.confidence.push(none ? null : r2(confidenceAt(p, spread)));
		blocks.bmkg_rain.push(bm);
		blocks.bmkg_desc.push(bm === null ? null : bm === 1 ? 'Hujan Ringan' : truthTcc(s, h) > 70 ? 'Berawan' : 'Cerah Berawan');
	}
	// Baris hari ini hanya mencakup blok 3 jam yang belum berakhir; semua angkanya milik rentang itu.
	const daily: ForecastData['daily'] = [];
	const votes: number[] = [];
	const day0 = Math.floor((o.now + OFFSET) / 86400) * 86400 - OFFSET;
	const dayName = (d: number): string => new Date((day0 + d * 86400 + OFFSET) * 1000).toISOString().slice(0, 10);
	for (let d = 0; d < 3; d++) {
		const to = day0 + (d + 1) * 86400;
		const from = d === 0 ? blockStart(h0) * H : to - 86400;
		const partial = to - from < 86400;
		let tmin = Infinity;
		let tmax = -Infinity;
		let sum = 0;
		for (let h = from / H + 1; h <= to / H; h++) {
			const b = blendAt(s, w, h);
			tmin = Math.min(tmin, b.t);
			tmax = Math.max(tmax, b.t);
			sum += b.precip;
		}
		let p = 0;
		let yes = 0;
		for (const m of models) {
			let ms = 0;
			for (let h = from / H + 1; h <= to / H; h++) ms += modelP(s, m, h);
			if (ms < 1) continue;
			p += w.rain[m.id];
			yes++;
		}
		if (!none) {
			// tidak di bawah blok tertinggi dan tidak di atas jumlah blok; pada bobot rata batas ini tidak berlaku
			const probs: number[] = [];
			for (let h = from / H; h < to / H; h += 3) probs.push(rainProbBlock(s, w, h));
			p = Math.max(Math.max(...probs), Math.min(p, probs.reduce((x, y) => x + y, 0)));
		}
		p = clampProb(p);
		const phrase = rainPhrase(p, to - from <= 3 * H);
		const conf = confidenceAt(p, 0.6);
		votes.push(yes);
		daily.push({
			date: dayName(d),
			from,
			to,
			t_min: r1(tmin),
			t_max: r1(tmax),
			precip: r1(sum),
			rain_prob: r2(p),
			confidence: none ? null : r2(conf),
			confidence_label: none ? null : confLabel(conf),
			text: partial ? `Sisa hari ini ${phrase}.` : `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}.`
		});
	}
	// hari keempat belum tercakup penuh oleh model mana pun: tanpa peluang, dengan sebabnya
	daily.push({
		date: dayName(3),
		from: day0 + 3 * 86400,
		to: day0 + 4 * 86400,
		t_min: r1(s.base - s.amp),
		t_max: r1(s.base + s.amp),
		precip: null,
		rain_prob: null,
		confidence: null,
		confidence_label: null,
		text: 'Peluang hujan belum tersedia: kurang dari 2 model punya prakiraan yang lengkap.'
	});
	// kesimpulan membahas satu baris harian: hari ini, atau besok mulai pukul 20.00
	const headAt = localHour(h0) >= 20 ? 1 : 0;
	const head = daily[headAt];
	const headP = head.rain_prob ?? 0;
	const headPhrase = rainPhrase(headP, head.to - head.from <= 3 * H);
	const word = headAt === 1 ? 'Besok' : head.to - head.from < 86400 ? 'Sisa hari ini' : 'Hari ini';
	let top = -1;
	blocks.times.forEach((t, j) => {
		if (t >= head.from && t < head.to && (top < 0 || (blocks.rain_prob[j] ?? 0) > (blocks.rain_prob[top] ?? 0))) top = j;
	});
	const hh = (t: number): string => `${String(localHour(t / H)).padStart(2, '0')}.00`;
	const peakText =
		top >= 0 && (blocks.rain_prob[top] ?? 0) >= 0.4 && headPhrase !== 'kemungkinan besar tidak hujan'
			? `, paling mungkin pukul ${hh(blocks.times[top])}–${hh(blocks.times[top] + 3 * H).replace('00.00', '24.00')} WIB`
			: '';
	const lo = Math.round(head.t_min ?? 0);
	const hi = Math.round(head.t_max ?? 0);
	const text = `${word} di ${loc.name.split(',')[0]} ${headPhrase} (${Math.round(headP * 100)}%)${peakText}; suhu ${lo === hi ? lo : `${lo}–${hi}`} °C. ${votes[headAt]} dari ${models.length} model memprakirakan hujan (≥ 1 mm).${none ? ` Verifikasi tidak tersedia di lokasi ini; angka di atas adalah rata-rata sederhana ${models.length} model cuaca.` : ''}`;
	const bmNow = blocks.bmkg_desc.find((d) => d !== null) ?? null;
	return {
		location: loc,
		observed_now: observedNow(loc, s, h0),
		summary: {
			text,
			// tanpa verifikasi tidak ada dasar untuk memberi label keyakinan
			confidence: head.confidence,
			confidence_label: head.confidence_label,
			period_from: head.from,
			period_to: head.to,
			sources: models.map((m) => m.id),
			bmkg_text: hasBmkg ? bmNow : null,
			confidence_status: 'experimental'
		},
		hourly,
		blocks_3h: blocks,
		daily,
		weights: { basis: loc.coverage === 'observed' ? 'verified' : none ? 'equal' : 'borrowed', window_days: 30, n_days: loc.coverage === 'observed' ? 30 : 0, t: w.t, rain: w.rain }
	};
}

function compare(loc: Location, o: FixtureOptions): CompareData {
	const s = site(loc);
	const w = weightsFor(o, loc);
	const h0 = Math.floor(o.now / H);
	const from = h0 - 24;
	const to = h0 + 72;
	const times: number[] = [];
	for (let h = from; h <= to; h++) times.push(h * H);
	const nulls = (): N[] => times.map(() => null);
	const noRain = (): Bit[] => times.map(() => null);
	const series: CompareSeries[] = [];

	const blend: CompareSeries = { id: 'blend', label: 'Gabungan Clout', role: 'blend', issued_at: h0 * H, in_blend: false, t: [], rh: [], precip: [], ws: [], wd: [], tcc: [], rain: noRain() };
	for (let h = from; h <= to; h++) {
		const b = blendAt(s, w, h);
		blend.t.push(r1(b.t));
		blend.rh.push(Math.round(truthRh(s, h)));
		blend.precip.push(r1(b.precip));
		blend.ws.push(r1(truthWs(s, h)));
		blend.wd.push(Math.round(truthWd(s, h)));
		blend.tcc.push(Math.round(truthTcc(s, h)));
	}
	series.push(blend);

	for (const m of MOCK_MODELS) {
		const ms = hash(m.id);
		const row: CompareSeries = { id: m.id, label: m.label, role: 'model', issued_at: (h0 - (m.id in w.rain ? 3 + (ms % 4) : FROZEN_AGE_H)) * H, in_blend: m.id in w.rain, t: [], rh: [], precip: [], ws: [], wd: [], tcc: [], rain: noRain() };
		for (let h = from; h <= to; h++) {
			row.t.push(r1(modelT(s, m, h)));
			row.rh.push(Math.round(truthRh(s, h) + smooth(s.seed + ms + 3, h, 6) * 6));
			row.precip.push(r1(modelP(s, m, h)));
			row.ws.push(r1(Math.max(0, truthWs(s, h) + smooth(s.seed + ms + 7, h, 5) * 3)));
			row.wd.push(Math.round((truthWd(s, h) + smooth(s.seed + ms + 11, h, 6) * 40 + 360) % 360));
			row.tcc.push(Math.round(Math.min(100, Math.max(0, truthTcc(s, h) + smooth(s.seed + ms + 9, h, 5) * 15))));
		}
		series.push(row);
	}

	const hasBmkg = loc.adm4 !== null && !o.bmkgDown;
	if (loc.adm4 !== null) {
		const row: CompareSeries = { id: 'bmkg', label: 'BMKG', role: 'official', issued_at: hasBmkg ? (h0 - 5) * H : null, in_blend: false, t: nulls(), rh: nulls(), precip: nulls(), ws: nulls(), wd: nulls(), tcc: nulls(), rain: noRain() };
		if (hasBmkg) {
			for (let h = from; h <= to; h++) {
				// satu entri per blok; jamnya bergeser antarpengambilan, di sini menjadi 5 jam di sekitar blok sekarang
				if (localHour(h) % 3 !== (h <= h0 ? 0 : 2)) continue;
				const i = h - from;
				row.t[i] = Math.round(truthT(s, h) + 0.4);
				row.rh[i] = Math.round(truthRh(s, h));
				row.ws[i] = r1(truthWs(s, h));
				row.wd[i] = Math.round(truthWd(s, h) / 45) * 45 % 360;
				row.tcc[i] = Math.round(truthTcc(s, h));
				row.rain[i] = bmkgRain(s, blockStart(h));
			}
		}
		series.push(row);
	}

	if (loc.station) {
		const row: CompareSeries = { id: 'obs', label: `Stasiun ${loc.station.name}`, role: 'observation', issued_at: null, in_blend: false, t: nulls(), rh: nulls(), precip: nulls(), ws: nulls(), wd: nulls(), tcc: nulls(), rain: noRain() };
		for (let h = from; h <= h0; h++) {
			const i = h - from;
			const r = obsReport(s, h); // laporan METAR sesekali hilang
			if (!r) continue;
			row.t[i] = r.t;
			row.rh[i] = r.rh;
			row.ws[i] = r.ws;
			row.wd[i] = r.wd;
			row.rain[i] = r.rain;
		}
		series.push(row);
	}

	// strip hujan: blok 3 jam
	const stimes: number[] = [];
	for (let h = blockStart(from); h < to; h += 3) stimes.push(h * H);
	const rows: CompareData['rain_strip']['rows'] = [];
	const blockSum = (f: (h: number) => number, hb: number): number => f(hb + 1) + f(hb + 2) + f(hb + 3);
	const stripRow = (id: string, label: string, role: CompareSeries['role'], f: ((h: number) => number) | null, cat: ((hb: number) => Bit) | null) => {
		const precip: N[] = [];
		const rain: Bit[] = [];
		for (const t of stimes) {
			const hb = t / H;
			if (f) {
				const v = blockSum(f, hb);
				precip.push(r1(v));
				rain.push(v >= 0.5 ? 1 : 0);
			} else {
				precip.push(null);
				rain.push(cat ? cat(hb) : null);
			}
		}
		rows.push({ id, label, role, precip, rain, prob: id === 'blend' ? stimes.map((t) => r2(rainProbBlock(s, w, t / H))) : null });
	};
	stripRow('blend', 'Gabungan Clout', 'blend', (h) => blendAt(s, w, h).precip, null);
	if (loc.adm4 !== null) {
		stripRow('bmkg', 'BMKG', 'official', null, (hb) => (hasBmkg ? bmkgRain(s, hb) : null));
	}
	for (const m of MOCK_MODELS) stripRow(m.id, m.label, 'model', (h) => modelP(s, m, h), null);
	if (loc.station) {
		stripRow('obs', `Observasi ${loc.station.icao}`, 'observation', null, (hb) => (hb + 3 <= h0 ? (blockSum((h) => truthP(s, h), hb) > 0.1 ? 1 : 0) : null));
	}

	return { location_id: loc.id, times, now_index: 24, series, rain_strip: { threshold_mm: 0.5, times: stimes, rows } };
}

export function isoDay(epoch: number): string {
	return new Date((epoch + OFFSET) * 1000).toISOString().slice(0, 10);
}

function scores(loc: Location, o: FixtureOptions): ScoresData {
	if (loc.coverage === 'none') {
		return {
			location_id: loc.id,
			station: null,
			basis: 'none',
			window_days: 30,
			window_from: null,
			window_to: null,
			rain_base_rate: null,
			buckets: [],
			notes: ['Stasiun pengamatan terdekat terlalu jauh dari lokasi ini, jadi tidak ada skor yang bisa dihitung.']
		};
	}
	const src = loc.verified ? loc : findLoc(loc.weights_from ?? '') ?? loc;
	const s = site(src);
	const w = weightsFor(o);
	const day0 = Math.floor((o.now + OFFSET) / 86400) * 86400 - OFFSET;
	const buckets: ScoresData['buckets'] = (['d0', 'd1', 'd2'] as const).map((lead, li) => {
		const pen = 1 + li * 0.14;
		const rows: ScoreRow[] = [];
		const mk = (id: string, label: string, role: ScoreRow['role'], mae: N, bias: N, csi: N, brier: N, inBlend: boolean, wt: N, wr: N): ScoreRow => ({
			id,
			label,
			role,
			in_blend: inBlend,
			n_hours: mae === null ? 0 : 30 * 24 - li * 24,
			t_mae: mae,
			t_bias: bias,
			t_mae_debiased: mae === null || bias === null ? null : r2(Math.max(0.5, mae - Math.abs(bias) * 0.7)),
			n_days: 30 - li,
			rain_csi_daily: csi,
			rain_pod_daily: csi === null ? null : r2(Math.min(0.98, csi + 0.18)),
			rain_far_daily: csi === null ? null : r2(Math.max(0.05, 0.42 - csi * 0.4)),
			rain_acc_daily: csi === null ? null : r2(Math.min(0.95, 0.5 + csi * 0.5)),
			rain_brier_daily: brier,
			n_blocks: (30 - li) * 8,
			rain_csi_3h: csi === null ? null : r2(csi * 0.62),
			rain_brier_3h: brier === null ? null : r2(brier * 0.8),
			weight_t: wt,
			weight_rain: wr
		});
		rows.push(mk('blend', 'Gabungan Clout', 'blend', r2(0.86 * pen), 0.05, r2(0.71 / pen), r3(0.098 * pen), false, null, null));
		for (const m of MOCK_MODELS) {
			const j = rnd(s.seed + hash(m.id), 7) * 0.2;
			rows.push(mk(m.id, m.label, 'model', r2((0.85 + m.noise * 0.35 + Math.abs(m.bias) * 0.55 + j) * pen), r2(m.bias), r2((0.66 - Math.abs(m.wet - 1) * 0.35 - j * 0.3) / pen), r3((0.115 + Math.abs(m.wet - 1) * 0.12 + j * 0.1) * pen), m.id in w.rain, w.t[m.id] ?? 0, w.rain[m.id] ?? 0));
		}
		if (src.adm4 !== null) {
			rows.push(mk('bmkg', 'BMKG', 'official', r2(1.24 * pen), 0.4, r2(0.58 / pen), null, false, null, null));
		}
		rows.push(mk('climatology', 'Klimatologi', 'baseline', null, null, null, 0.249, false, null, null));
		rows.sort((a, b) => (a.t_mae ?? 99) - (b.t_mae ?? 99));
		return { lead, label: li === 0 ? '0–24 jam' : li === 1 ? '24–48 jam' : '48–72 jam', n_days: 30 - li, rows };
	});
	return {
		location_id: loc.id,
		station: src.station?.icao ?? null,
		basis: loc.verified ? 'verified' : 'borrowed',
		window_days: 30,
		window_from: isoDay(day0 - 30 * 86400),
		window_to: isoDay(day0 - 86400),
		rain_base_rate: 0.43,
		buckets,
		notes: [
			'Hujan harian = ada laporan hujan atau gerimis (RA/DZ) di METAR pada hari itu.',
			...(loc.verified ? [] : [`Lokasi ini belum punya stasiun observasi. Skor diambil dari ${src.name} (${src.station?.icao ?? '?'}).`])
		]
	};
}

function history(loc: Location, o: FixtureOptions): HistoryData {
	const empty: HistoryData = {
		location_id: loc.id,
		lead: 'd1',
		note: 'Lokasi ini belum punya stasiun observasi, jadi belum ada pembanding kejadian sebenarnya.',
		totals: { n_days: 0, t_mae_blend: null, t_mae_best_single: null, best_single_id: null, brier_blend: null, brier_climatology: null, brier_best_single: null, csi_blend: null, csi_best_single: null },
		days: [],
		hourly: { times: [], t_obs: [], t_blend: [] },
		confidence_check: []
	};
	if (!loc.station) return empty;
	const s = site(loc);
	const w = weightsFor(o);
	const day0 = Math.floor((o.now + OFFSET) / 86400) * 86400 - OFFSET;
	const days: HistoryData['days'] = [];
	let sb = 0;
	let ss = 0;
	let brier = 0;
	let hits = 0;
	let misses = 0;
	let fa = 0;
	for (let d = 30; d >= 1; d--) {
		const from = day0 - d * 86400;
		let tmin = Infinity;
		let tmax = -Infinity;
		let wet = 0;
		let share = 0;
		for (let h = from / H + 1; h <= from / H + 24; h++) {
			const t = truthT(s, h);
			tmin = Math.min(tmin, t);
			tmax = Math.max(tmax, t);
			wet += truthP(s, h);
		}
		for (const m of modelsIn(o)) {
			let ms = 0;
			for (let h = from / H + 1; h <= from / H + 24; h++) ms += modelP(s, m, h + 2);
			if (ms >= 1) share += w.rain[m.id];
		}
		const obs: Bit = wet > 0.3 ? 1 : 0;
		const maeB = 0.7 + rnd(s.seed + 101, d) * 0.5;
		const maeS = 0.75 + rnd(s.seed + 103, d) * 0.7;
		const fc = share >= 0.5 ? 1 : 0;
		const outcome = fc === 1 && obs === 1 ? 'hit' : fc === 0 && obs === 1 ? 'miss' : fc === 1 && obs === 0 ? 'false_alarm' : 'correct_negative';
		if (outcome === 'hit') hits++;
		else if (outcome === 'miss') misses++;
		else if (outcome === 'false_alarm') fa++;
		sb += maeB;
		ss += maeS;
		brier += (share - obs) ** 2;
		days.push({
			date: isoDay(from),
			t_obs_min: Math.round(tmin),
			t_obs_max: Math.round(tmax),
			t_blend_mae: r2(maeB),
			t_best_single_mae: r2(maeS),
			rain_obs: obs,
			rain_prob: r2(share),
			outcome,
			confidence_label: confLabel(confidenceAt(share, 0.6))
		});
	}
	const hourly: HistoryData['hourly'] = { times: [], t_obs: [], t_blend: [] };
	const h0 = Math.floor(o.now / H);
	for (let h = h0 - 7 * 24; h <= h0; h++) {
		hourly.times.push(h * H);
		hourly.t_obs.push(rnd(s.seed + 91, h) < 0.04 ? null : Math.round(truthT(s, h)));
		hourly.t_blend.push(r1(blendAt(s, w, h).t + smooth(s.seed + 107, h, 11) * 0.5));
	}
	const csi = hits + misses + fa > 0 ? hits / (hits + misses + fa) : null;
	return {
		location_id: loc.id,
		lead: 'd1',
		note: 'Prakiraan gabungan untuk besok dibandingkan dengan observasi. Bobot hari D hanya memakai data sebelum D.',
		totals: {
			n_days: days.length,
			t_mae_blend: r2(sb / days.length),
			t_mae_best_single: r2(ss / days.length),
			best_single_id: 'icon_global',
			brier_blend: r3(brier / days.length),
			brier_climatology: 0.249,
			brier_best_single: r3((brier / days.length) * 1.18),
			csi_blend: csi === null ? null : r2(csi),
			csi_best_single: csi === null ? null : r2(csi * 0.93)
		},
		days,
		hourly,
		confidence_check: (['tinggi', 'sedang', 'rendah'] as const).map((label) => {
			const sel = days.filter((d) => d.confidence_label === label);
			const right = sel.filter((d) => d.outcome === 'hit' || d.outcome === 'correct_negative').length;
			return { label, n_days: sel.length, accuracy: sel.length ? r2(right / sel.length) : null };
		})
	};
}

function alerts(o: FixtureOptions): AlertsData {
	// umpannya gagal dibaca: daftarnya kosong, dan hanya `bmkg_alerts` di health yang membedakannya dari "tidak ada peringatan"
	if (o.alertsDown) return { alerts: [] };
	const h0 = Math.floor(o.now / H) * H;
	return {
		alerts: [
			{
				id: 'mock-jatim-001',
				event: 'Hujan Lebat',
				headline: 'Peringatan dini hujan sedang hingga lebat disertai petir di Surabaya bagian timur dan Sidoarjo',
				description: 'Berpotensi terjadi hujan sedang hingga lebat yang dapat disertai kilat/petir dan angin kencang. Kondisi ini diperkirakan masih berlangsung hingga beberapa jam ke depan.',
				severity: 'Moderate',
				urgency: 'Immediate',
				onset: h0 - 1800,
				expires: h0 + 3 * H,
				areas: ['Sukolilo', 'Rungkut', 'Mulyorejo', 'Sedati', 'Waru'],
				polygons: [
					[
						[112.72, -7.23],
						[112.86, -7.22],
						[112.88, -7.36],
						[112.8, -7.44],
						[112.7, -7.4],
						[112.72, -7.23]
					]
				],
				source_url: 'https://www.bmkg.go.id/alerts/nowcast/id'
			},
			{
				id: 'mock-jateng-002',
				event: 'Hujan Lebat',
				headline: 'Peringatan dini hujan lebat di Kabupaten Semarang bagian selatan',
				description: null,
				severity: 'Minor',
				urgency: 'Expected',
				onset: h0 + H,
				expires: h0 + 4 * H,
				areas: ['Ungaran Barat', 'Bergas', 'Bawen'],
				polygons: [
					[
						[110.33, -7.1],
						[110.48, -7.09],
						[110.5, -7.25],
						[110.36, -7.27],
						[110.33, -7.1]
					]
				],
				source_url: 'https://www.bmkg.go.id/alerts/nowcast/id'
			}
		]
	};
}

function insights(loc: Location, o: FixtureOptions): InsightsData {
	if (!loc.verified) return { insights: [] };
	const h0 = Math.floor(o.now / H) * H;
	return {
		insights: [
			{ id: 412, location_id: loc.id, created_at: h0 - 5 * H, period: '7 hari terakhir', summary: 'Prakiraan gabungan lebih dekat ke observasi suhu daripada model tunggal terbaik pada 5 dari 7 hari. Dua kali meleset saat hujan turun lebih awal dari perkiraan semua model.', model_ai: null },
			{ id: 398, location_id: loc.id, created_at: h0 - 29 * H, period: '30 hari terakhir', summary: 'ECMWF IFS dan AIFS konsisten terlalu dingin dan terlalu sering memprakirakan hujan; setelah koreksi bias keduanya tetap berguna untuk waktu mulai hujan.', model_ai: 'simulasi/clout-dev' },
			{ id: 377, location_id: loc.id, created_at: h0 - 77 * H, period: 'Kejadian 19 Des', summary: 'Hujan lebat sore hari terprakirakan dengan peluang 80%. Model GFS menempatkan puncaknya satu jam terlambat.', model_ai: null }
		]
	};
}

function aiContext(loc: Location, o: FixtureOptions, configured: boolean): AiContextData {
	const f = forecast(loc, o);
	return {
		configured,
		chips: [
			{ label: 'Lokasi', value: loc.name },
			{ label: 'Kesimpulan', value: f.summary.text },
			...f.daily
				.filter((d) => d.rain_prob !== null)
				.map((d) => ({
					label: `Prakiraan ${d.date}${d.to - d.from < 86400 ? ` mulai pukul ${String(localHour(d.from / H)).padStart(2, '0')}.00 WIB` : ''}`,
					value: `hujan ${Math.round((d.rain_prob ?? 0) * 100)}%`
				})),
			{ label: 'Sumber data', value: `${f.summary.sources.length} sumber data dalam Gabungan Clout` },
			{ label: 'Keyakinan', value: f.summary.confidence_label ?? 'tidak tersedia' },
			{ label: 'Bobot', value: f.weights.basis === 'verified' ? `verifikasi ${f.weights.n_days} hari` : f.weights.basis === 'borrowed' ? 'pinjaman, belum terverifikasi' : 'rata-rata sederhana, verifikasi tidak tersedia' }
		]
	};
}

export type FixtureResult<K extends GetKind> = { ok: true; env: EnvelopeOf<K> } | { ok: false; notFound: true };

/** Membuat satu payload simulasi. `key` = id lokasi untuk payload per lokasi. */
export function buildFixture<K extends GetKind>(kind: K, key: string, o: FixtureOptions & { aiConfigured?: boolean }): FixtureResult<K> {
	const wrap = <T extends GetKind>(k: T, kk: string, d: DataByKind[T]) => ({ ok: true as const, env: envelope(k, kk, d, o) as unknown as EnvelopeOf<K> });
	switch (kind) {
		case 'locations':
			return wrap('locations', '', locations());
		case 'map':
			return wrap('map', '', mapData(o));
		case 'alerts':
			return wrap('alerts', '', alerts(o));
	}
	const loc = findLoc(key || 'keputih');
	if (!loc) return { ok: false, notFound: true };
	switch (kind) {
		case 'forecast':
			return wrap('forecast', loc.id, forecast(loc, o));
		case 'compare':
			return wrap('compare', loc.id, compare(loc, o));
		case 'scores':
			return wrap('scores', loc.id, scores(loc, o));
		case 'history':
			return wrap('history', loc.id, history(loc, o));
		case 'insights':
			return wrap('insights', loc.id, insights(loc, o));
		case 'ai_context':
			return wrap('ai_context', loc.id, aiContext(loc, o, o.aiConfigured ?? true));
		case 'analysis':
			return wrap('analysis', loc.id, analysis(loc, o));
	}
	return { ok: false, notFound: true };
}

/** Jawaban AI simulasi: hanya merangkum angka dari payload simulasi yang sama. */
export function mockAnswer(locId: string, question: string, o: FixtureOptions): { answer: string; chips: AiContextData['chips'] } | null {
	const loc = findLoc(locId);
	if (!loc) return null;
	const f = forecast(loc, o);
	const ctx = aiContext(loc, o, true);
	return {
		answer: `[Jawaban simulasi, bukan dari model AI] Untuk ${loc.name}: ${f.summary.text} Keyakinan ${f.summary.confidence_label ?? 'tidak tersedia'}, dihitung dari ${f.summary.sources.length} sumber data. Pertanyaan Anda: "${question.slice(0, 200)}".`,
		chips: ctx.chips
	};
}
