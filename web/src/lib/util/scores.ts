/**
 * Hitungan kecil untuk papan skor dan halaman Riwayat.
 *
 * Semua angka masukan berasal dari payload. Yang dihitung di sini hanya perbandingan antarbaris
 * (siapa terbaik, siapa kalah dari pembanding) dan rentang ketidakpastian dari jumlah hari, supaya
 * tampilan tidak menonjolkan sesuatu yang tidak didukung angkanya.
 */
import type { ConfidenceCheck, ConfidenceLabel, Lead, N, ScoreRow } from '../api/types';

/** Arah "lebih baik" sebuah ukuran. */
export type Better = 'low' | 'high';

/** `a` lebih baik daripada `b`. */
export function isBetter(a: number, b: number, dir: Better): boolean {
	return dir === 'low' ? a < b : a > b;
}

/** `a` sama baik atau lebih baik daripada `b`. */
export function atLeastAsGood(a: number, b: number, dir: Better): boolean {
	return a === b || isBetter(a, b, dir);
}

const rounders = new Map<number, Intl.NumberFormat>();

/**
 * Nilai pada ketelitian yang tercetak, supaya selisih dan tanda cocok dengan tabelnya. Dibulatkan oleh
 * pemformat yang sama dengan `num()`: `Math.round(v * 100)` meleset pada 1,015 dan pada setengah yang negatif.
 */
export const roundTo = (v: number, digits: number): number => {
	let f = rounders.get(digits);
	if (!f) rounders.set(digits, (f = new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, useGrouping: false })));
	return Number(f.format(v));
};

export type Standing = 'better' | 'worse' | 'equal';

/**
 * Kedudukan `a` terhadap `b` pada ketelitian yang ditampilkan. Dua angka yang tercetak sama
 * dianggap setara, supaya teks tidak menyebut "lebih baik" di samping dua angka yang kembar.
 */
export function standing(a: N, b: N, dir: Better, digits: number): Standing | null {
	if (a === null || b === null) return null;
	const x = roundTo(a, digits);
	const y = roundTo(b, digits);
	if (x === y) return 'equal';
	return isBetter(x, y, dir) ? 'better' : 'worse';
}

/* ---------- papan skor ---------- */

/** Baris yang benar-benar memprakirakan: Gabungan Clout, model cuaca, dan sumber resmi. */
export const isForecaster = (r: ScoreRow): boolean => r.role !== 'baseline';

export interface GroupedRows {
	/** Gabungan Clout, lalu model cuaca dalam urutan tetap, lalu sumber resmi */
	forecasters: ScoreRow[];
	/** pembanding: rata-rata model lebih dulu, klimatologi terakhir */
	baselines: ScoreRow[];
}

/**
 * Urutan baris yang tetap: sebuah model selalu berada di tempat yang sama di legenda dan di tabel,
 * apa pun urutan kiriman server. `rank` memberi urutan sebuah sumber (kecil lebih dulu).
 */
export function groupRows(rows: readonly ScoreRow[], rank: (id: string) => number): GroupedRows {
	const tier = (r: ScoreRow): number => (r.role === 'blend' ? 0 : r.role === 'model' ? 1 : 2);
	const forecasters = rows
		.map((r, i) => ({ r, i }))
		.filter((x) => isForecaster(x.r))
		.sort((a, b) => tier(a.r) - tier(b.r) || rank(a.r.id) - rank(b.r.id) || a.i - b.i)
		.map((x) => x.r);
	const baselines = rows
		.map((r, i) => ({ r, i }))
		.filter((x) => !isForecaster(x.r))
		.sort((a, b) => Number(a.r.id === 'climatology') - Number(b.r.id === 'climatology') || a.i - b.i)
		.map((x) => x.r);
	return { forecasters, baselines };
}

export interface ColumnMarks {
	/** nilai terbaik di antara baris yang memprakirakan; null bila kurang dari dua baris punya nilai */
	best: number | null;
	/** nilai baris klimatologi di kolom ini */
	climatology: number | null;
}

const value = (r: ScoreRow, key: keyof ScoreRow): number | null => {
	const v = r[key];
	return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

/** Nilai acuan sebuah kolom. Baris pembanding tidak ikut berebut "terbaik". */
export function columnMarks(rows: readonly ScoreRow[], key: keyof ScoreRow, dir: Better): ColumnMarks {
	const vals = rows.filter(isForecaster).map((r) => value(r, key)).filter((v): v is number => v !== null);
	const best = vals.length > 1 ? (dir === 'low' ? Math.min(...vals) : Math.max(...vals)) : null;
	const clim = rows.find((r) => r.id === 'climatology');
	return { best, climatology: clim ? value(clim, key) : null };
}

/**
 * Tanda sebuah sel:
 *  - 'best'     terbaik di kolomnya di antara baris yang memprakirakan
 *  - 'matched'  baris pembanding yang menyamai atau melampaui nilai terbaik itu
 *  - 'no-skill' tidak lebih baik daripada klimatologi (hanya dinilai bila `vsClimatology`)
 *  - null       tanpa tanda
 * 'no-skill' menang atas 'best': terbaik di antara yang kalah dari klimatologi bukan kabar baik.
 */
export type CellMark = 'best' | 'matched' | 'no-skill' | null;

export function cellMark(row: ScoreRow, key: keyof ScoreRow, dir: Better, marks: ColumnMarks, vsClimatology: boolean): CellMark {
	const v = value(row, key);
	if (v === null) return null;
	if (vsClimatology && row.id !== 'climatology' && marks.climatology !== null && !isBetter(v, marks.climatology, dir)) return 'no-skill';
	if (!isForecaster(row)) return marks.best !== null && atLeastAsGood(v, marks.best, dir) ? 'matched' : null;
	return marks.best !== null && v === marks.best ? 'best' : null;
}

export interface BlendStanding<C> {
	/** kolom tempat Gabungan Clout terbaik (atau setara terbaik) di antara baris yang memprakirakan */
	best: C[];
	/** kolom tempat ada model tunggal atau sumber resmi yang lebih baik */
	beaten: C[];
	/** kolom tempat sebuah baris pembanding lebih baik daripada Gabungan Clout */
	behindBaseline: Array<{ col: C; rows: ScoreRow[] }>;
}

/** Di kolom mana Gabungan Clout menang dan kalah. null bila baris gabungan tidak ada. */
export function blendStanding<C extends { key: keyof ScoreRow; better: Better | null }>(rows: readonly ScoreRow[], cols: readonly C[]): BlendStanding<C> | null {
	const blend = rows.find((r) => r.role === 'blend');
	if (!blend) return null;
	const out: BlendStanding<C> = { best: [], beaten: [], behindBaseline: [] };
	for (const col of cols) {
		if (!col.better) continue;
		const dir = col.better;
		const v = value(blend, col.key);
		if (v === null) continue;
		const marks = columnMarks(rows, col.key, dir);
		if (marks.best !== null) (v === marks.best ? out.best : out.beaten).push(col);
		const ahead = rows.filter((r) => !isForecaster(r)).filter((r) => {
			const b = value(r, col.key);
			return b !== null && isBetter(b, v, dir);
		});
		if (ahead.length) out.behindBaseline.push({ col, rows: ahead });
	}
	return out;
}

/**
 * Kelompok skor yang cocok dengan prakiraan yang sedang dibaca. Prakiraan sampai kira-kira dua hari
 * ke depan memakai pengaturan "sehari sebelumnya"; yang lebih jauh memakai "dua hari sebelumnya".
 * Kelompok "beberapa jam sebelumnya" tidak pernah dipilih otomatis: skornya paling optimistis dan
 * bobotnya tidak dipakai prakiraan mana pun.
 */
export function leadForReading(selectedT: number | null, nowS: number): Lead {
	return selectedT !== null && selectedT - nowS >= 48 * 3600 ? 'd2' : 'd1';
}

/** Laju hujan yang membuat CSI, POD, dan FAR tidak lagi membedakan sumber. */
export function baseRateRegime(rate: N): 'wet' | 'dry' | null {
	if (rate === null) return null;
	return rate >= 0.8 ? 'wet' : rate <= 0.2 ? 'dry' : null;
}

/* ---------- validasi label keyakinan ---------- */

/** Rentang Wilson 95% untuk proporsi `p` dari `n` percobaan; batasnya dalam 0..1. */
export function wilson(p: number, n: number, z = 1.96): [number, number] {
	if (!(n > 0)) return [0, 1];
	const q = Math.min(1, Math.max(0, p));
	const z2 = z * z;
	const denom = 1 + z2 / n;
	const centre = (q + z2 / (2 * n)) / denom;
	const half = (z * Math.sqrt((q * (1 - q)) / n + z2 / (4 * n * n))) / denom;
	return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Label dengan hari lebih sedikit dari ini tidak ikut dibandingkan: angkanya terlalu mudah berubah. */
export const MIN_CHECK_DAYS = 10;

const LABEL_ORDER: readonly ConfidenceLabel[] = ['tinggi', 'sedang', 'rendah'];

export interface CheckRow {
	label: ConfidenceLabel;
	n: number;
	accuracy: N;
	/** batas rentang 95%, dihitung di sini dari `accuracy` dan `n` */
	lo: N;
	hi: N;
	/** cukup hari untuk ikut dibandingkan */
	usable: boolean;
}

export type CheckVerdict =
	/** kurang dari dua label punya cukup hari */
	| { kind: 'insufficient' }
	/** label yang lebih rendah sama sering atau lebih sering benar */
	| { kind: 'fail'; higher: CheckRow; lower: CheckRow; tie: boolean }
	/** urutannya sesuai, tetapi rentang dua label bertetangga masih tumpang-tindih */
	| { kind: 'overlap'; rows: CheckRow[] }
	/** urutannya sesuai dan rentangnya terpisah; `complete` = ketiga label ikut dibandingkan */
	| { kind: 'ordered'; rows: CheckRow[]; complete: boolean };

/**
 * Apakah label keyakinan membedakan: "tinggi" harus lebih sering benar daripada "sedang", dan
 * "sedang" daripada "rendah". Label dengan hari terlalu sedikit ditampilkan tetapi tidak dibandingkan.
 */
export function confidenceVerdict(check: readonly ConfidenceCheck[]): { rows: CheckRow[]; verdict: CheckVerdict } {
	const rows: CheckRow[] = LABEL_ORDER.flatMap((label) => {
		const c = check.find((x) => x.label === label);
		if (!c) return [];
		const usable = c.accuracy !== null && c.n_days >= MIN_CHECK_DAYS;
		const [lo, hi] = c.accuracy !== null && c.n_days > 0 ? wilson(c.accuracy, c.n_days) : [null, null];
		return [{ label, n: c.n_days, accuracy: c.accuracy, lo, hi, usable }];
	});
	const usable = rows.filter((r) => r.usable);
	if (usable.length < 2) return { rows, verdict: { kind: 'insufficient' } };
	for (let i = 0; i + 1 < usable.length; i++) {
		const higher = usable[i];
		const lower = usable[i + 1];
		const a = higher.accuracy as number;
		const b = lower.accuracy as number;
		if (a <= b) return { rows, verdict: { kind: 'fail', higher, lower, tie: a === b } };
	}
	const overlap = usable.some((r, i) => i + 1 < usable.length && (r.lo as number) <= (usable[i + 1].hi as number));
	if (overlap) return { rows, verdict: { kind: 'overlap', rows: usable } };
	return { rows, verdict: { kind: 'ordered', rows: usable, complete: usable.length === LABEL_ORDER.length } };
}
