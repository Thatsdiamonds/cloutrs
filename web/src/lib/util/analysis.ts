/** Perhitungan kecil halaman Analisis yang tidak ada di payload: murni, tanpa DOM, dan diuji. */
import type { Failure } from '../api/failure';
import type { AnalysisData, Contingency, Evaluation, EvaluationMetric, EvaluationVerdict, Lead, N, WindRose } from '../api/types';
import type { PanelStatus } from '../state/panel';
import { num } from './format';
import { distanceKm } from './geo';

export const LEAD_LABEL: Record<Lead, string> = { d0: 'Hari yang sama', d1: '1 hari sebelumnya', d2: '2 hari sebelumnya' };
export const isLead = (v: unknown): v is Lead => v === 'd0' || v === 'd1' || v === 'd2';

export const METRIC_LABEL: Record<EvaluationMetric, string> = { t_mae: 'Suhu, MAE (°C)', rain_brier_3h: 'Hujan 3 jam, Brier', rain_brier_daily: 'Hujan harian, Brier' };
export const AGAINST_LABEL = { single: 'Model tunggal terbaik', ens_mean: 'Rata-rata model', climatology: 'Klimatologi' } as const;
export const VERDICT_LABEL: Record<EvaluationVerdict, string> = { better: 'lebih baik', unproven: 'belum terbukti', worse: 'lebih buruk', too_few: 'data kurang' };

/* ---------- keadaan ---------- */

export const NOT_BUILT = 'Rincian ini belum dibuat. Muncul setelah pembaruan data berikutnya.';

/** Server belum mengenal endpoint ini (404) atau payload-nya belum pernah dibuat (503 `not_ready`). */
export function notBuilt(f: Failure | null): boolean {
	return f?.type === 'http' && (f.status === 404 || f.code === 'not_ready');
}

/**
 * Status untuk satu bagian halaman. Data lama atau sebagian diberitahukan sekali di atas halaman, jadi di
 * tiap bagian keduanya dibaca sebagai siap; payload yang belum pernah dibuat menjadi keterangan, bukan galat.
 */
export function sectionStatus(s: PanelStatus): PanelStatus {
	if (s.state === 'stale' || s.state === 'degraded') return { ...s, state: 'ready' };
	if (s.state === 'error' && notBuilt(s.failure)) return { ...s, state: 'empty', message: NOT_BUILT };
	return s;
}

/* ---------- tabel kontingensi ---------- */

const ratio = (a: number, b: number): N => (b > 0 ? a / b : null);

export interface ContingencyRates {
	/** porsi hujan yang terprakirakan */
	pod: N;
	/** porsi prakiraan hujan yang ternyata kering */
	far: N;
	csi: N;
	accuracy: N;
}

/** Penyebut 0 menghasilkan null: tidak ada kasus bukan berarti nilainya 0. */
export function rates(c: Contingency): ContingencyRates {
	return {
		pod: ratio(c.hits, c.hits + c.misses),
		far: ratio(c.false_alarms, c.hits + c.false_alarms),
		csi: ratio(c.hits, c.hits + c.misses + c.false_alarms),
		accuracy: ratio(c.hits + c.correct_negatives, c.n)
	};
}

/* ---------- uji ---------- */

/** p = 0 dari bootstrap berarti lebih kecil dari ketelitiannya, bukan nol. */
export function pValue(p: N): string {
	if (p === null) return '–';
	return p < 0.001 ? '< 0,001' : num(p, 3);
}

export const testCount = (ev: readonly Evaluation[]): number => ev.reduce((a, e) => a + e.tests.length, 0);

/* ---------- waktu ---------- */

/** Kolom k dari deret 24 slot: jam yang berakhir pukul (k+1).00. */
export const slotLabel = (k: number): string => `${String(k + 1).padStart(2, '0')}.00`;
export const clockLabel = (h: number): string => `${String(h).padStart(2, '0')}.00`;
export const blockLabel = (b: number): string => `${String(b * 3).padStart(2, '0')}–${String(b * 3 + 3).padStart(2, '0')}`;

/** Pencari nilai menurut waktu, supaya dua payload dipasangkan lewat jamnya dan bukan lewat indeks. */
export function byTime(times: readonly number[]): (t: number) => number {
	const at = new Map(times.map((t, i) => [t, i]));
	return (t) => at.get(t) ?? -1;
}

/** Tengah hari lokal sebuah tanggal ISO, epoch detik: titik deret harian pada sumbu waktu. */
export function noonOf(date: string, offsetS: number): number {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], 12) / 1000 - offsetS : NaN;
}

/** Waktu pertama yang memakai parameter dua hari sebelumnya; null bila seluruhnya satu parameter. */
export function leadBoundary(times: readonly number[], lead: ReadonlyArray<1 | 2 | null>): number | null {
	const i = lead.findIndex((l) => l === 2);
	return i > 0 ? times[i] : null;
}

/* ---------- skala warna ---------- */

/** Kelas 0..5 pada skala netral; -1 = tidak ada nilai. */
export function neutralStep(v: N, lo: number, hi: number): number {
	if (v === null) return -1;
	if (!(hi > lo)) return 0;
	return Math.min(5, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * 6)));
}

/** Kelas -3..3 pada skala dua arah berpusat di 0; null = tidak ada nilai. `limit` = batas kelas terluar. */
export function divergingStep(v: N, limit: number): number | null {
	if (v === null) return null;
	const x = v / limit;
	const s = Math.abs(x) < 1 / 6 ? 0 : Math.min(3, 1 + Math.floor((Math.abs(x) - 1 / 6) / (5 / 18)));
	return x < 0 && s ? -s : s;
}

export function extent(rows: ReadonlyArray<ReadonlyArray<N>>): [number, number] | null {
	let lo = Infinity;
	let hi = -Infinity;
	for (const r of rows)
		for (const v of r) {
			if (v === null) continue;
			if (v < lo) lo = v;
			if (v > hi) hi = v;
		}
	return lo <= hi ? [lo, hi] : null;
}

/** Batas sumbu dan garis bagi yang bulat, sekitar `count` langkah. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
	if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
	if (hi <= lo) hi = lo + 1;
	const raw = (hi - lo) / count;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw - 1e-12) ?? 10 * mag;
	const out: number[] = [];
	const from = Math.floor(lo / step + 1e-9);
	const to = Math.ceil(hi / step - 1e-9);
	for (let k = from; k <= to; k++) out.push(Number((k * step).toFixed(10)));
	return out;
}

/* ---------- angin ---------- */

export interface RoseSector {
	deg: number;
	/** jumlah tiap kelas, dari yang terlemah */
	counts: number[];
	n: number;
}

export function roseSectors(r: WindRose): RoseSector[] {
	return r.sectors.map((deg, j) => {
		const counts = r.counts.map((c) => c[j] ?? 0);
		return { deg, counts, n: counts.reduce((a, b) => a + b, 0) };
	});
}

/** Label kelas kecepatan dari batas bawahnya: "0,9–5,5", "≥ 38,8". */
export function edgeLabel(edges: readonly number[], k: number): string {
	const d = Number.isInteger(edges[k]) ? 0 : 1;
	return k + 1 < edges.length ? `${num(edges[k], d)}–${num(edges[k + 1], Number.isInteger(edges[k + 1]) ? 0 : 1)}` : `≥ ${num(edges[k], d)}`;
}

/** Arah dari satu koordinat ke koordinat lain, derajat (0 = utara). */
export function bearing(lat1: number, lon1: number, lat2: number, lon2: number): N {
	if (distanceKm(lat1, lon1, lat2, lon2) < 0.05) return null;
	const r = Math.PI / 180;
	const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
	const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
	return (Math.atan2(y, x) / r + 360) % 360;
}

/* ---------- istilah ---------- */

const CERTAINTY: Record<string, string> = { observed: 'teramati', likely: 'kemungkinan besar', possible: 'mungkin', unlikely: 'kecil kemungkinannya' };
/** Kepastian menurut kosakata CAP; nilai di luar kosakata tampil apa adanya. */
export function capCertainty(raw: string | null): string | null {
	const v = raw?.trim();
	if (!v || v.toLowerCase() === 'unknown') return null;
	return CERTAINTY[v.toLowerCase()] ?? v;
}

const DESCRIPTOR: Record<string, string> = { TS: 'badai guntur', SH: 'hujan tiba-tiba', FZ: 'membeku', MI: 'dangkal', BC: 'berkelompok', PR: 'sebagian', DR: 'terhanyut rendah', BL: 'tertiup' };
const PHENOMENON: Record<string, string> = {
	RA: 'hujan', DZ: 'gerimis', GR: 'hujan es', GS: 'butir es kecil', SN: 'salju', PL: 'butir es', UP: 'hujan tak dikenali', BR: 'kabut tipis', FG: 'kabut', HZ: 'udara kabur', FU: 'asap', DU: 'debu', SA: 'pasir', VA: 'abu vulkanik', SQ: 'badai angin', FC: 'puting beliung', PO: 'pusaran debu', DS: 'badai debu', SS: 'badai pasir'
};

/** Arti kode cuaca METAR, mis. "-TSRA" → "badai guntur, hujan, ringan". Bagian yang tidak dikenal dikembalikan apa adanya. */
export function metarText(code: string): string {
	return code
		.trim()
		.split(/\s+/)
		.map((part) => {
			let rest = part;
			let strength = '';
			if (rest.startsWith('-') || rest.startsWith('+')) {
				strength = rest[0] === '-' ? 'ringan' : 'lebat';
				rest = rest.slice(1);
			} else if (rest.startsWith('VC')) {
				strength = 'di sekitar stasiun';
				rest = rest.slice(2);
			}
			const words: string[] = [];
			for (let i = 0; i < rest.length; i += 2) {
				const k = rest.slice(i, i + 2);
				const w = DESCRIPTOR[k] ?? PHENOMENON[k];
				if (!w) return part;
				words.push(w);
			}
			if (!words.length) return part;
			return [...words, strength].filter(Boolean).join(', ');
		})
		.join('; ');
}

/* ---------- jarak pandang dan awan ---------- */

/** Jarak pandang stasiun dalam km; pada batas METAR artinya "sejauh itu atau lebih". */
export const visText = (m: N, cap: number): string => (m === null ? '–' : m >= cap ? `≥ ${num(cap / 1000, 0)}` : num(m / 1000, 1));

const COVER: Record<string, string> = { FEW: 'sedikit (1–2/8)', SCT: 'tersebar (3–4/8)', BKN: 'hampir tertutup (5–7/8)', OVC: 'tertutup (8/8)', VV: 'langit tertutup, jarak pandang tegak' };
const CLEAR: Record<string, string> = { NSC: 'tidak ada awan penting', NCD: 'tidak ada awan terdeteksi', SKC: 'langit cerah', CLR: 'tidak ada awan terdeteksi', CAVOK: 'tidak ada awan penting, jarak pandang ≥ 10 km' };

/** Arti lapisan awan METAR, mis. "FEW018" → "sedikit (1–2/8) di 550 m". Dasar dalam ratusan kaki dibulatkan ke 10 m. */
export function skyMeaning(sky: string): string {
	return sky
		.trim()
		.split(/\s+/)
		.map((part) => {
			if (CLEAR[part]) return CLEAR[part];
			const m = /^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)$/.exec(part);
			if (!m) return part;
			return m[2] === '///' ? `${COVER[m[1]]}, dasar tidak dilaporkan` : `${COVER[m[1]]} di ${num(Math.round((Number(m[2]) * 30.48) / 10) * 10, 0)} m`;
		})
		.join('; ');
}

/** Nama model menurut urutan matriks payload; sumber gabungan uji ikut dikenali. */
export function sourceNames(a: Pick<AnalysisData, 'sources'>): (id: string) => string {
	const m = new Map(a.sources.map((s) => [s.id, s.label]));
	return (id) => (id === 'blend' ? 'Gabungan Clout' : id === 'ens_mean' ? 'Rata-rata model' : id === 'climatology' ? 'Klimatologi' : (m.get(id) ?? id));
}
