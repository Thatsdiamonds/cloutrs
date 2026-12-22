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
	| 'ai_context'
	| 'analysis';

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

// 3.11 analysis
/** Matriks angka [baris][kolom]; urutan barisnya disebut di tiap field. */
export type Matrix = N[][];

export interface AnalysisData {
	location_id: string;
	/** urutan baris untuk semua matriks [model][…] */
	model_ids: string[];
	method: AnalysisMethod;
	/** model cuaca (urut `model_ids`), lalu BMKG bila diambil untuk lokasi ini */
	sources: AnalysisSource[];
	/** paling banyak 8 run terbaru per sumber, terbaru dulu */
	runs: AnalysisRun[];
	inventory: AnalysisInventory;
	hourly: AnalysisHourly;
	blocks_3h: AnalysisBlocks;
	daily: AnalysisDaily;
	archive: AnalysisArchive;
	published: AnalysisPublished;
	/** null bila tidak ada verifikasi, milik sendiri maupun pinjaman; sebabnya di `notes.verification` */
	verification: AnalysisVerification | null;
	/** null bila jangkauan bukan 'observed'; sebabnya di `notes.station` */
	station: AnalysisStation | null;
	/** null pada payload yang dibuat sebelum variabel ini disimpan */
	extra: AnalysisExtra | null;
	alert_log: AnalysisAlertLog;
	/** kalimat siap tampil; null bila bloknya terisi dan tidak ada yang perlu dijelaskan */
	notes: { verification: string | null; station: string | null };
}

/** Tetapan perhitungan, supaya keterangan di layar tidak menulis angkanya sendiri. */
export interface AnalysisMethod {
	window_days: number;
	min_train_days: number;
	rain_block_mm: number;
	rain_day_mm: number;
	/** jam prakiraan minimal agar angka satu hari penuh dihitung */
	min_hours_day: number;
	min_reports_day: number;
	min_reports_block: number;
	bias_shrink: number;
	calibration_strength: number;
	bootstrap_block_days: number;
	bootstrap_n: number;
	alpha: number;
	confidence: {
		status: ConfidenceStatus;
		/** batas bawah label 'tinggi' dan 'sedang' */
		high: number;
		mid: number;
		agreement_weight: number;
		history_weight: number;
		spread_zero_c: number;
		mae_zero_c: number;
		brier_zero: number;
		borrowed_factor: number;
	};
}

export interface AnalysisSource {
	id: string;
	label: string;
	role: 'model' | 'official';
	provider: string;
	tier: 'core' | 'complement' | 'none';
	/** jarak kisi model; null untuk BMKG */
	resolution_km: N;
	in_blend: boolean;
	stale_after_h: N;
	drop_after_h: N;
	/** pengambilan gagal berturut-turut sampai payload dibuat */
	consecutive_failures: number;
}

export interface AnalysisRun {
	source: string;
	issued_at: number;
	/** true = waktu dijalankannya diperkirakan, bukan dilaporkan penyedia */
	issued_est: boolean;
	/** terakhir kali isi run ini terlihat, bukan pertama kali tersedia */
	fetched_at: number;
	n_values: number;
}

export type ExtraVar = 'pmsl' | 'gust' | 'vis' | 'cape' | 'lcc' | 'mcc' | 'hcc';

/**
 * Tekanan, hembusan, jarak pandang, CAPE, dan awan per lapisan. Tidak satu pun ikut gabungan, keyakinan, atau kesimpulan.
 * Satuan: pmsl hPa, gust km/jam (tertinggi selama jam itu), vis m, cape J/kg, lcc/mcc/hcc %.
 */
export interface AnalysisExtra {
	/** batas atas jarak pandang METAR: nilai stasiun sebesar ini berarti "10 km atau lebih" */
	vis_cap_m: number;
	/** [model][jam] sejajar `hourly.times`; baris model yang tidak punya variabelnya seluruhnya null */
	hourly: Record<ExtraVar, Matrix> & {
		/** tanpa `cape`: nilainya tidak sebanding antarmodel */
		stats: Record<Exclude<ExtraVar, 'cape'>, HourlyStat>;
	};
	/** [model][hari] sejajar `daily.dates`, sehari penuh */
	daily: Record<'pmsl_mean' | 'gust_max' | 'vis_min' | 'cape_max' | 'lcc_mean' | 'mcc_mean' | 'hcc_mean', Matrix>;
	/** null bila `station` null */
	station: {
		/** 24 kolom seperti `station.by_hour`; `vis_below` = laporan di bawah `vis_cap_m` dari `vis_n` laporan */
		by_hour: { qnh_mean: N[]; vis_n: number[]; vis_below: number[] };
		/** sejajar `station.days.dates` */
		days: { qnh_mean: N[]; vis_min: N[] };
		/** sejajar `station.recent.times`. `gust` null = tidak dilaporkan, bukan nol; `sky` = notasi METAR; `base_m` = dasar terendah */
		recent: { qnh: N[]; gust: N[]; vis: N[]; sky: (string | null)[]; base_m: N[] };
	} | null;
	/** galat mentah model terhadap stasiun; null bila jangkauan bukan 'observed' atau belum ada pasangan */
	check: {
		station: string;
		elevation_m: N;
		from: number;
		to: number;
		/** bias dan MAE null selama harinya kurang dari ini */
		min_days: number;
		rows: Array<{
			var: 'pmsl' | 'vis';
			lead: Lead;
			id: string;
			n_hours: number;
			n_days: number;
			/** prakiraan − stasiun: hPa, atau m sesudah model dipotong pada `vis_cap_m` */
			bias: N;
			mae: N;
			/** hanya 'vis': jam saat stasiun melaporkan di bawah batas, dan MAE bila selalu ditebak sebesar batas itu */
			n_below: N;
			mae_cap: N;
		}>;
	} | null;
}

export interface AnalysisInventory {
	forecasts: Array<{
		source: string;
		lead: Lead;
		/** 'backfill' = arsip penyedia (tanpa kelembapan, angin rata-rata, dan awan), 'live' = diambil sendiri tiap jam */
		origin: 'live' | 'backfill';
		rows: number;
		from: number;
		to: number;
		/** jumlah baris yang terisi per variabel; variabel tambahan null pada payload lama */
		filled: Record<'t' | 'rh' | 'precip' | 'ws' | 'wd' | 'tcc' | 'rain', number> & Record<ExtraVar, N>;
	}>;
	/** null bila jangkauan bukan 'observed' */
	observations: {
		station: string;
		rows: number;
		from: number;
		to: number;
		filled: Record<'t' | 'rh' | 'ws' | 'wd' | 'wx', number> & Record<'qnh' | 'gust' | 'vis' | 'sky', N>;
	} | null;
}

/** Statistik antarmodel per jam, tanpa bobot dan tanpa koreksi bias; hanya model yang ikut gabungan. */
export interface HourlyStat {
	n: number[];
	/** min, max, median, dan sd null bila kurang dari 2 model */
	min: N[];
	max: N[];
	median: N[];
	mean: N[];
	sd: N[];
}
export type HourlyStatKey = 't' | 'rh' | 'precip' | 'ws' | 'tcc' | 'dew' | 'heat';

export interface AnalysisHourly {
	/** per jam, 24 jam lalu sampai 72 jam ke depan */
	times: number[];
	now_index: number;
	/** parameter gabungan yang dipakai jam itu: 1 = 'd1', 2 = 'd2'; null = tidak ada data */
	param_lead: (1 | 2 | null)[];
	stats: Record<HourlyStatKey, HourlyStat>;
	/** [model][jam] suhu setelah koreksi bias; null bila koreksi tidak dipakai di lokasi ini */
	t_corrected: Matrix | null;
	/** [model][jam] titik embun, °C */
	dew: Matrix;
	/** [model][jam] indeks panas, °C */
	heat: Matrix;
	wind: {
		/** komponen rata-rata antarmodel, km/jam: u positif bertiup ke timur, v positif ke utara */
		u: N[];
		v: N[];
		/** laju dan arah asal vektor rata-rata itu */
		speed: N[];
		dir: N[];
		/** kesepakatan arah antarmodel: 1 = searah, 0 = saling meniadakan */
		dir_agreement: N[];
		/** semua model × jam yang belum lewat */
		rose: WindRose;
	};
}

export interface WindRose {
	from: number;
	to: number;
	/** arah tengah tiap sektor, derajat: 0, 30, … 330 */
	sectors: number[];
	/** batas bawah tiap kelas kecepatan, km/jam (Beaufort 1–6); di bawah yang pertama = teduh */
	edges_kmh: number[];
	/** [kelas][sektor] jumlah laporan atau model-jam */
	counts: number[][];
	calm: number;
	/** ada kecepatan tetapi arahnya berubah-ubah atau tidak dilaporkan */
	variable: number;
	n: number;
}

export interface AnalysisBlocks {
	/** awal blok, dari blok yang sedang berjalan */
	times: number[];
	/** model yang memprakirakan hujan ≥ `method.rain_block_mm`, dan yang punya prakiraan lengkap */
	votes_yes: number[];
	votes_n: number[];
	/** porsi suara berbobot sebelum kalibrasi */
	raw: N[];
	/** sesudah kalibrasi; angka yang sama dengan `forecast.blocks_3h.rain_prob` */
	rain_prob: N[];
	/** porsi hujan stasiun pada jam blok itu dalam jendela latih; null bila tanpa verifikasi */
	climatology: N[] | null;
	param_lead: (1 | 2 | null)[];
}

/** Angka SEHARI PENUH, juga untuk hari ini (berbeda dari `forecast.daily`, yang hanya memuat sisa hari). */
export interface AnalysisDaily {
	dates: string[];
	/** [model][hari] jumlah jam yang punya suhu */
	hours: number[][];
	t_min: Matrix;
	t_max: Matrix;
	precip: Matrix;
	ws_mean: Matrix;
	ws_max: Matrix;
	rh_mean: Matrix;
	tcc_mean: Matrix;
	dew_mean: Matrix;
	heat_max: Matrix;
	blend: {
		t_min: N[];
		t_max: N[];
		precip: N[];
		rain_prob: N[];
		votes_yes: number[];
		votes_n: number[];
		/** null bila jangkauan 'none' */
		confidence: N[];
	};
}

export interface AnalysisArchive {
	/** paling banyak 90 hari terakhir, lalu hari ini dan dua hari berikutnya */
	dates: string[];
	/** urut 'd0', 'd1', 'd2' */
	leads: Array<{ lead: Lead; t_min: Matrix; t_max: Matrix; precip: Matrix }>;
	/** seberapa jauh tiap model mengubah prakiraannya sendiri, dalam `method.window_days` hari terakhir */
	change: Array<{
		from: Lead;
		to: Lead;
		/** per model: rata-rata |selisih suhu per jam|, °C */
		t_abs: N[];
		n_hours: number[];
		/** per model: hari yang tebakan hujan/tidaknya berbalik */
		rain_flips: number[];
		n_days: number[];
	}>;
}

/** Angka Gabungan Clout seperti yang benar-benar terbit, menurut jarak prakiraannya. */
export interface AnalysisPublished {
	leads: Lead[];
	/** [lead][jam], sejajar `hourly.times` */
	hourly: { t: Matrix; precip: Matrix; rain_prob: Matrix };
	daily: Array<{ date: string; lead: Lead; t_min: N; t_max: N; precip: N; rain_prob: N }>;
}

export interface AnalysisVerification {
	basis: 'verified' | 'borrowed';
	/** tempat semua angka di blok ini diukur; `distance_km` = jarak stasiun ke lokasi yang diminta */
	measured_at: { location_id: string; location_name: string; icao: string; station_name: string; distance_km: number };
	/** false = koreksi bias di bawah tidak dipakai di lokasi ini (parameter pinjaman) */
	bias_applied: boolean;
	/** urut 'd0', 'd1', 'd2'; dari `method.window_days` hari terakhir */
	leads: VerificationLead[];
	/** 'd1' dan 'd2'; semua hari uji di luar sampel. Kosong selama hari latihnya belum cukup */
	evaluation: Evaluation[];
	reliability: Reliability[];
	/** korelasi galat suhu antarmodel [model][model], 'd1', setelah galat rata-rata tiap jam dibuang */
	error_corr: { n_hours: number; r: Matrix } | null;
}

export interface VerificationLead {
	lead: Lead;
	/** false untuk 'd0': dihitung tetapi tidak dipakai prakiraan mana pun */
	in_use: boolean;
	/** false = hari latih belum cukup, bobotnya rata */
	tuned: boolean;
	window_from: string;
	window_to: string;
	n_days: number;
	/** `model_ids` lalu 'bmkg'; urutan `weights.rain_block` dan `weights.rain_daily` */
	voter_ids: string[];
	weights: { t: N[]; rain_block: N[]; rain_daily: N[] };
	/** per model: MAE suhu setelah koreksi bias, di dalam jendela latih (dasar bobot suhu) */
	t_mae_fit: N[];
	/** rekam jejak gabungan di dalam jendela latih (masukan rumus keyakinan) */
	blend_fit: { t_mae: N; brier_block: N; brier_daily: N };
	/** porsi blok dan hari dengan hujan tercatat dalam jendela; `by_block` urut 00, 03, … 21 */
	rain_rate: { block: N; daily: N; by_block: N[] };
	/** [model][24] bias suhu yang dipakai (prakiraan − stasiun, disusutkan); kolom k = pukul (k+1).00 WIB */
	bias: Matrix;
	bias_n: number[][];
	/** null bila belum disetel */
	calibration: { block: CalibrationBin[]; daily: CalibrationBin[] } | null;
	scores: ScoreDetail[];
}

export interface CalibrationBin {
	/** batas porsi suara, 0..1 */
	lo: number;
	hi: number;
	n: number;
	/** porsi kasus dengan hujan tercatat; null bila n = 0 */
	observed: N;
	/** titik kurva yang dipakai: porsi suara → peluang */
	x: number;
	y: number;
}

/** Pelengkap baris `scores` dengan `id` dan lead yang sama. */
export interface ScoreDetail {
	id: string;
	n_hours: number;
	t_rmse: N;
	/** persentil 5, 25, 50, 75, 95 dari galat suhu (prakiraan − stasiun), °C */
	t_err_q: [number, number, number, number, number] | null;
	daily: Contingency;
	block: Contingency;
	/** 1 − Brier / Brier klimatologi */
	bss_daily: N;
	bss_block: N;
}

/** Sumber berupa peluang dihitung "hujan" bila ≥ 50%. */
export interface Contingency {
	n: number;
	hits: number;
	misses: number;
	false_alarms: number;
	correct_negatives: number;
	/** (kena + alarm palsu) / (kena + terlewat); 1 = sesering kejadiannya */
	freq_bias: N;
	/** skor ancaman adil (Gilbert); 0 = setara tebakan acak */
	ets: N;
}

export type EvaluationMetric = 't_mae' | 'rain_brier_3h' | 'rain_brier_daily';
export type EvaluationVerdict = 'better' | 'unproven' | 'worse' | 'too_few';

export interface Evaluation {
	lead: Lead;
	n_test: number;
	from: string;
	to: string;
	rain_days: number;
	obs_days: number;
	/** selisih = Gabungan Clout − pembanding; negatif = Gabungan Clout lebih baik */
	tests: Array<{
		metric: EvaluationMetric;
		against: 'single' | 'ens_mean' | 'climatology';
		id: string;
		diff: N;
		lo: N;
		hi: N;
		p: N;
		n_days: number;
		verdict: EvaluationVerdict;
	}>;
	/** model yang datanya terlalu bolong untuk ikut dibandingkan */
	left_out: Record<EvaluationMetric, string[]>;
	/** 'blend', 'ens_mean', 'climatology', lalu `model_ids`; urutan baris semua matriks [sumber][…] di bawah */
	ids: string[];
	/** galat suhu; kolom k = pukul (k+1).00 WIB */
	by_hour: { mae: Matrix; bias: Matrix; n: number[][] };
	/** hujan per blok 3 jam, urut 00, 03, … 21; `n` = kasus yang sama untuk ketiga Brier */
	by_block: { n: number[]; observed: N[]; mean_prob: N[]; brier: { blend: N[]; ens_mean: N[]; climatology: N[] } };
	/** paling banyak 90 hari uji terakhir */
	by_day: {
		dates: string[];
		/** jam dengan suhu Gabungan Clout dan stasiun */
		n_hours: number[];
		t_mae: Matrix;
		rain_obs: Bit[];
		rain_prob: { blend: N[]; ens_mean: N[]; climatology: N[] };
		/** [model][hari] 1 = model memprakirakan ≥ `method.rain_day_mm` */
		rain_model: Bit[][];
	};
	/** skor bergulir `method.window_days` hari yang berakhir pada tiap tanggal */
	rolling: { dates: string[]; n_days: number[]; t_mae: Matrix; brier_daily: Matrix; brier_3h: Matrix };
}

export interface Reliability {
	/** 'here' = stasiun `measured_at`; 'all' = semua lokasi teramati digabung */
	scope: 'here' | 'all';
	kind: 'daily' | 'block';
	leads: Lead[];
	n_stations: number;
	from: string;
	to: string;
	bins: Array<{
		/** batas kelompok dalam persen bulat, keduanya termasuk */
		lo: number;
		hi: number;
		n: number;
		mean_prob: N;
		observed: N;
		/** selang 95%; null bila kasusnya kurang atau kejadiannya 0% / 100% */
		ci_lo: N;
		ci_hi: N;
	}>;
}

export interface AnalysisStation {
	icao: string;
	name: string;
	from: number;
	to: number;
	n_reports: number;
	n_days: number;
	/** 24 kolom; kolom h = laporan pukul h.00 sampai h.59 WIB */
	by_hour: {
		n_reports: number[];
		n_days: number[];
		t_mean: N[];
		t_min: N[];
		t_max: N[];
		rh_mean: N[];
		ws_mean: N[];
		/** hari dengan sedikitnya satu laporan hujan / guntur pada jam itu */
		rain_days: number[];
		thunder_days: number[];
	};
	by_month: Array<{ month: string; n_days: number; rain_days: number; thunder_days: number; t_mean: N; t_min: N; t_max: N }>;
	/** paling banyak 90 hari terakhir; angka cuaca null bila laporannya kurang dari `method.min_reports_day` */
	days: {
		dates: string[];
		n_reports: number[];
		t_min: N[];
		t_max: N[];
		rh_mean: N[];
		ws_max: N[];
		rain_reports: (number | null)[];
		thunder_reports: (number | null)[];
	};
	rose: WindRose;
	/** kode cuaca mentah METAR, tersering dulu; laporan tanpa kode tidak termasuk */
	codes: Array<{ code: string; n: number; rain: 0 | 1 }>;
	/** laporan 48 jam terakhir */
	recent: { times: number[]; t: N[]; rh: N[]; dew: N[]; heat: N[]; ws: N[]; wd: N[]; wx: (string | null)[]; rain: Bit[] };
}

export interface AnalysisAlertLog {
	/** peringatan pertama yang tersimpan; null bila belum ada satu pun */
	since: number | null;
	/** peringatan 30 hari terakhir yang poligonnya mencakup lokasi ini, terbaru dulu */
	items: Array<{
		id: string;
		event: string;
		headline: string;
		severity: string | null;
		urgency: string | null;
		certainty: string | null;
		sent: number | null;
		onset: number | null;
		expires: number | null;
		/** masih berlaku saat payload dibuat */
		active: boolean;
	}>;
	/** peringatan dalam periode yang sama tanpa poligon, jadi tidak bisa dicocokkan dengan lokasi */
	unmapped: number;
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
	analysis: AnalysisData;
}

export type EnvelopeOf<K extends GetKind> = Envelope<K, DataByKind[K]>;

/** Kind yang berlaku per lokasi (key = id lokasi). Sisanya global (key = ''). */
export const PER_LOCATION_KINDS: ReadonlySet<GetKind> = new Set<GetKind>([
	'forecast',
	'compare',
	'scores',
	'history',
	'insights',
	'ai_context',
	'analysis'
]);

export const SCHEMA_VERSION = 1;
export const STALE_GRACE_S = 1800;
