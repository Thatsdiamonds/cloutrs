/**
 * Tipe kontrak API Clout v1. Sumber kebenaran: docs/api-contract.md.
 * Jangan menambah field di sini tanpa mengubah kontrak lebih dulu.
 */

export type N = number | null;
export type Bit = 0 | 1 | null;

export type GetKind =
	| 'locations'
	| 'map'
	| 'forecast'
	| 'compare'
	| 'scores'
	| 'history'
	| 'alerts'
	| 'insights'
	| 'ai_context';

export interface Envelope<K extends string, D> {
	schema_version: 1;
	kind: K;
	/** '' untuk payload global, id lokasi untuk payload per lokasi */
	key: string;
	generated_at: number;
	next_update_at: number;
	tz: string;
	utc_offset_s: number;
	health: Health;
	attribution: Attribution[];
	data: D;
}

export type HealthState = 'ok' | 'degraded' | 'stale' | 'empty';

export interface Health {
	state: HealthState;
	message: string | null;
	sources: SourceHealth[];
}

export type SourceRole = 'official' | 'model' | 'observation';
export type SourceState = 'ok' | 'stale' | 'error' | 'disabled';

export interface SourceHealth {
	id: string;
	label: string;
	role: SourceRole;
	state: SourceState;
	last_success_at: number | null;
	last_attempt_at: number | null;
	detail: string | null;
}

export interface Attribution {
	name: string;
	url: string;
	note: string | null;
}

export interface ErrorBody {
	schema_version: 1;
	kind: 'error';
	error: { code: ErrorCode; message: string };
}

export type ErrorCode =
	| 'bad_request'
	| 'not_found'
	| 'rate_limited'
	| 'internal'
	| 'ai_failed'
	| 'not_ready'
	| 'ai_not_configured';

export type Bbox = [number, number, number, number];

// 3.1 locations
export interface LocationsData {
	default_location_id: string;
	bbox: Bbox;
	/** ketukan peta yang lebih jauh dari ini ke titik terdekat ditandai 'di luar cakupan' */
	coverage_radius_km: number;
	/** jarak ke stasiun terdekat ≤ ini → jangkauan 'observed' */
	observed_radius_km: number;
	/** ≤ ini → 'derived'; lebih jauh → 'none' */
	derived_radius_km: number;
	/** semua stasiun observasi aktif */
	stations: ObsStation[];
	locations: Location[];
}

export const DEFAULT_COVERAGE_RADIUS_KM = 25;
export const DEFAULT_OBSERVED_RADIUS_KM = 25;
export const DEFAULT_DERIVED_RADIUS_KM = 100;

/**
 * Jangkauan observasi di sebuah titik, dari jarak ke stasiun aktif terdekat:
 * 'observed' = stasiun mewakili titik ini, 'derived' = bobot dipinjam dari stasiun terdekat,
 * 'none' = verifikasi tidak tersedia.
 */
export type Coverage = 'observed' | 'derived' | 'none';

/** Stasiun observasi aktif pada daftar `LocationsData.stations`. */
export interface ObsStation {
	icao: string;
	name: string;
	lat: number;
	lon: number;
}

export interface NearestStation {
	icao: string;
	name: string;
	distance_km: number;
}

export interface Station {
	icao: string;
	name: string;
	lat: number;
	lon: number;
	distance_km: number;
}

export interface Location {
	id: string;
	name: string;
	region: string;
	lat: number;
	lon: number;
	adm4: string | null;
	station: Station | null;
	verified: boolean;
	/** id lokasi sumber bobot pinjaman; null bila verified atau jangkauan 'none' */
	weights_from: string | null;
	coverage: Coverage;
	/** stasiun aktif terdekat; null bila tidak ada stasiun sama sekali */
	nearest_station: NearestStation | null;
}

// 3.2 map
export type SkillLabel = 'baik' | 'sedang' | 'lemah';
/** 'setara' = tidak lebih baik dari klimatologi (rain_bss ≤ 0) */
export type RainSkillLabel = SkillLabel | 'setara';

/** Rekam jejak per variabel. Angin, kelembapan, dan awan tidak diverifikasi: tidak punya label. */
export interface SkillByVar {
	t: SkillLabel | null;
	rain: RainSkillLabel | null;
}

export interface MapData {
	bbox: Bbox;
	times: number[];
	now_index: number;
	points: MapPoint[];
}

export interface MapPoint {
	location_id: string;
	name: string;
	lat: number;
	lon: number;
	verified: boolean;
	coverage: Coverage;
	skill: {
		t_mae: N;
		rain_bss: N;
		/** label gabungan lama; tampilan memakai `by_var` */
		label: SkillLabel | null;
		/** null = tidak ada verifikasi di titik ini (jangkauan bukan 'observed') */
		by_var: SkillByVar | null;
	};
	rain_prob: N[];
	precip: N[];
	t: N[];
	ws: N[];
	wd: N[];
	confidence: N[];
}

// 3.3 forecast
export type ConfidenceLabel = 'tinggi' | 'sedang' | 'rendah';
export type ConfidenceStatus = 'experimental' | 'validated';
export type WeightBasis = 'verified' | 'borrowed' | 'equal';

/** Laporan stasiun terakhir untuk lokasi berjangkauan 'observed'. */
export interface ObservedNow {
	/** epoch detik laporan */
	at: number;
	/** ICAO stasiun */
	station: string;
	t: N;
	rh: N;
	ws: N;
	/** arah asal angin, derajat */
	wd: N;
	rain: Bit;
}

/** Laporan stasiun lebih lama dari ini tidak lagi disebut "sekarang". */
export const OBSERVED_NOW_MAX_AGE_S = 3 * 3600;

export interface ForecastData {
	location: Location;
	/** null bila jangkauan bukan 'observed' atau laporan terakhir terlalu lama */
	observed_now: ObservedNow | null;
	summary: {
		text: string;
		confidence: N;
		confidence_label: ConfidenceLabel | null;
		/** sama dengan `from`/`to` baris `daily` yang dibahas kalimatnya */
		period_from: number;
		period_to: number;
		sources: string[];
		bmkg_text: string | null;
		/** 'experimental' = label keyakinan belum tervalidasi; UI wajib menandainya */
		confidence_status: ConfidenceStatus;
	};
	hourly: {
		times: number[];
		t: N[];
		rh: N[];
		precip: N[];
		ws: N[];
		wd: N[];
		tcc: N[];
		rain_prob: N[];
		confidence: N[];
		t_spread: N[];
		n_models: number[];
	};
	blocks_3h: {
		times: number[];
		rain_prob: N[];
		precip: N[];
		confidence: N[];
		bmkg_rain: Bit[];
		bmkg_desc: (string | null)[];
	};
	daily: ForecastDay[];
	weights: {
		basis: WeightBasis;
		window_days: number;
		n_days: number;
		t: Record<string, number>;
		rain: Record<string, number>;
	};
}

export interface ForecastDay {
	date: string;
	/** awal rentang baris ini; untuk hari ini bisa lebih lambat dari 00.00. Semua angka di baris ini milik `from`..`to` */
	from: number;
	/** selalu 24.00 WIB; `to - from` < 86400 berarti baris ini hanya sisa hari */
	to: number;
	t_min: N;
	t_max: N;
	precip: N;
	/** peluang hujan tercatat di stasiun kapan saja di rentang itu; pada `weights.basis` 'equal' porsi model; null bila kurang dari 2 model lengkap */
	rain_prob: N;
	confidence: N;
	confidence_label: ConfidenceLabel | null;
	text: string;
}

// 3.4 compare
export type SeriesRole = 'model' | 'official' | 'blend' | 'observation';

export interface CompareData {
	location_id: string;
	times: number[];
	now_index: number;
	series: CompareSeries[];
	rain_strip: {
		threshold_mm: number;
		times: number[];
		rows: RainStripRow[];
	};
}

export interface RainStripRow {
	id: string;
	label: string;
	role: SeriesRole;
	precip: N[];
	rain: Bit[];
	/** peluang hujan tercatat per blok (porsi model bila tanpa kalibrasi); hanya ada pada baris gabungan (opsional) */
	prob: N[] | null;
}

export interface CompareSeries {
	id: string;
	label: string;
	role: SeriesRole;
	issued_at: number | null;
	in_blend: boolean;
	t: N[];
	rh: N[];
	precip: N[];
	ws: N[];
	/** arah asal angin, derajat */
	wd: N[];
	tcc: N[];
	rain: Bit[];
}

// 3.5 scores
export type ScoreBasis = 'verified' | 'borrowed' | 'none';
export type Lead = 'd0' | 'd1' | 'd2';
export type ScoreRole = 'model' | 'official' | 'blend' | 'baseline';

export interface ScoresData {
	location_id: string;
	station: string | null;
	basis: ScoreBasis;
	window_days: number;
	window_from: string | null;
	window_to: string | null;
	rain_base_rate: N;
	buckets: ScoreBucket[];
	notes: string[];
}

export interface ScoreBucket {
	lead: Lead;
	label: string;
	n_days: number;
	rows: ScoreRow[];
}

export interface ScoreRow {
	id: string;
	label: string;
	role: ScoreRole;
	/** false pada baris model = keluar dari gabungan; `weight_t` dan `weight_rain`-nya 0 */
	in_blend: boolean;
	n_hours: number;
	t_mae: N;
	t_bias: N;
	t_mae_debiased: N;
	n_days: number;
	rain_csi_daily: N;
	rain_pod_daily: N;
	rain_far_daily: N;
	rain_acc_daily: N;
	rain_brier_daily: N;
	n_blocks: number;
	rain_csi_3h: N;
	rain_brier_3h: N;
	weight_t: N;
	weight_rain: N;
}

// 3.6 history
export type Outcome = 'hit' | 'miss' | 'false_alarm' | 'correct_negative';

export interface HistoryData {
	location_id: string;
	lead: string;
	note: string;
	totals: {
		n_days: number;
		t_mae_blend: N;
		t_mae_best_single: N;
		best_single_id: string | null;
		brier_blend: N;
		brier_climatology: N;
		brier_best_single: N;
		csi_blend: N;
		csi_best_single: N;
	};
	days: HistoryDay[];
	hourly: { times: number[]; t_obs: N[]; t_blend: N[] };
	/** validasi label keyakinan di luar sampel; boleh kosong */
	confidence_check: ConfidenceCheck[];
}

export interface ConfidenceCheck {
	label: ConfidenceLabel;
	n_days: number;
	accuracy: N;
}

export interface HistoryDay {
	date: string;
	t_obs_min: N;
	t_obs_max: N;
	t_blend_mae: N;
	t_best_single_mae: N;
	rain_obs: Bit;
	rain_prob: N;
	outcome: Outcome | null;
	confidence_label: ConfidenceLabel | null;
}

// 3.7 alerts
export interface AlertsData {
	alerts: Alert[];
}

export interface Alert {
	id: string;
	event: string;
	headline: string;
	description: string | null;
	severity: string | null;
	urgency: string | null;
	onset: number | null;
	expires: number | null;
	areas: string[];
	/** daftar cincin [lon, lat] */
	polygons: number[][][];
	source_url: string | null;
}

// 3.8 insights
export interface InsightsData {
	insights: Insight[];
}

export interface Insight {
	id: number;
	location_id: string;
	created_at: number;
	period: string;
	summary: string;
	model_ai: string | null;
}

// 3.9 AI
export interface Chip {
	label: string;
	value: string;
}

export interface AiContextData {
	configured: boolean;
	chips: Chip[];
}

export interface AiTurn {
	role: 'user' | 'assistant';
	content: string;
}

export interface AiAskRequest {
	location_id: string;
	question: string;
	history?: AiTurn[];
}

export interface AiAnswerBody {
	schema_version: 1;
	kind: 'ai_answer';
	data: AiAnswer;
}

export interface AiAnswer {
	answer: string;
	model: string;
	chips: Chip[];
	insight_id: number | null;
	generated_at: number;
}

// 3.10 health
export interface HealthBody {
	schema_version: 1;
	kind: 'health';
	data: {
		api: 'ok';
		db: 'ok' | 'down';
		serving_from: 'db' | 'disk';
		payloads: Array<{ kind: string; key: string; generated_at: number; age_s: number }>;
	};
}

/** Peta kind → bentuk data, dipakai klien bertipe. */
export interface DataByKind {
	locations: LocationsData;
	map: MapData;
	forecast: ForecastData;
	compare: CompareData;
	scores: ScoresData;
	history: HistoryData;
	alerts: AlertsData;
	insights: InsightsData;
	ai_context: AiContextData;
}

export type EnvelopeOf<K extends GetKind> = Envelope<K, DataByKind[K]>;

/** Kind yang berlaku per lokasi (key = id lokasi). Sisanya global (key = ''). */
export const PER_LOCATION_KINDS: ReadonlySet<GetKind> = new Set<GetKind>([
	'forecast',
	'compare',
	'scores',
	'history',
	'insights',
	'ai_context'
]);

export const SCHEMA_VERSION = 1;
export const STALE_GRACE_S = 1800;
