import type { N } from '../api/types';

/** Warna mengikuti entitas, bukan urutan tampil. Sumber tak dikenal memakai abu-abu. */
const SLOT: Record<string, number> = {
	icon_global: 1,
	ukmo_global_deterministic_10km: 2,
	meteofrance_arpege_world: 3,
	gfs_global: 4,
	ecmwf_ifs: 5,
	ecmwf_aifs025_single: 6,
	bmkg: 7
};

/** Nama variabel CSS untuk warna sebuah sumber. */
export function seriesVar(id: string, role: string): string {
	if (role === 'blend' || role === 'observation') return '--ink';
	const s = SLOT[id];
	return s ? `--s${s}` : '--ink-3';
}

/** Urutan tetap sebuah sumber (sama dengan urutan warnanya), untuk menyusun baris tabel seperti legenda. Sumber tak dikenal di akhir. */
export function seriesRank(id: string): number {
	return SLOT[id] ?? 99;
}

/**
 * Nama pendek per sumber untuk tempat yang sempit (talang baris, bacaan kursor, kepala tabel).
 * Label dari payload terlalu panjang untuk talang 60 px; nama lengkapnya tetap dipasang di `title`.
 */
const SHORT: Record<string, string> = {
	icon_global: 'ICON',
	ukmo_global_deterministic_10km: 'UKMO',
	meteofrance_arpege_world: 'ARPEGE',
	gfs_global: 'GFS',
	ecmwf_ifs: 'IFS',
	ecmwf_aifs025_single: 'AIFS',
	bmkg: 'BMKG'
};

/** Nama pendek sebuah sumber. Sumber yang tidak dikenal memakai label payload apa adanya. */
export function shortLabel(id: string, role: string, label: string): string {
	if (role === 'blend') return 'Gabungan';
	if (role === 'observation') return 'Stasiun';
	return SHORT[id] ?? label;
}

export type Ramp = 'r' | 't' | 'w';

/** Kelas 1..6 pada ramp berurutan; 0 = tidak ada nilai. */
export function rampClass(v: N, lo: number, hi: number): number {
	if (v === null) return 0;
	const x = (v - lo) / (hi - lo);
	return Math.min(6, Math.max(1, Math.floor(x * 6) + 1));
}

/**
 * Kelas ramp biru untuk takaran hujan per blok 3 jam (mm): -1 = tidak ada nilai, 0 = di bawah
 * ambang (kering), 2..6 = makin lebat. Kelas 1 sengaja dilewati supaya beda kering dan hujan
 * menjadi langkah warna yang paling tegas.
 */
export function rainMmClass(mm: N, threshold: number): number {
	if (mm === null) return -1;
	if (mm < threshold) return 0;
	if (mm < 2) return 2;
	if (mm < 5) return 3;
	if (mm < 10) return 4;
	if (mm < 20) return 5;
	return 6;
}

/** Kunci warna takaran hujan 3 jam: kelas ramp dan batas bawahnya (mm); null = ambang dari payload. */
export const RAIN_MM_LEGEND: ReadonlyArray<{ cls: number; from: number | null; to: number | null }> = [
	{ cls: 2, from: null, to: 2 },
	{ cls: 3, from: 2, to: 5 },
	{ cls: 4, from: 5, to: 10 },
	{ cls: 5, from: 10, to: 20 },
	{ cls: 6, from: 20, to: null }
];

export function rampInk(cls: number): string {
	return cls >= 4 ? 'var(--ramp-ink-hi)' : 'var(--ramp-ink-lo)';
}

/** Kelas tutupan awan 0..4 (tiap 20%), -1 = tidak ada nilai. 0 = cerah, 4 = tertutup. */
export function cloudClass(pct: N): number {
	if (pct === null) return -1;
	return Math.min(4, Math.max(0, Math.floor(pct / 20)));
}

export const CLOUD_CLASSES = [0, 1, 2, 3, 4] as const;

/* ---------- sebaran antarmodel ---------- */

export interface Spread {
	lo: N[];
	hi: N[];
}

/**
 * Nilai terendah dan tertinggi antarmodel per jam. Jam dengan kurang dari dua model bernilai null:
 * satu model bukan sebaran. Ini rentang ketidaksepakatan model, bukan selang kepercayaan.
 */
export function modelSpread(rows: ReadonlyArray<ReadonlyArray<N>>, length: number): Spread {
	const lo: N[] = [];
	const hi: N[] = [];
	for (let i = 0; i < length; i++) {
		let n = 0;
		let a = Infinity;
		let b = -Infinity;
		for (const r of rows) {
			const v = r[i];
			if (v === null || v === undefined) continue;
			n++;
			if (v < a) a = v;
			if (v > b) b = v;
		}
		lo.push(n >= 2 ? a : null);
		hi.push(n >= 2 ? b : null);
	}
	return { lo, hi };
}

/** Jumlah deret yang punya nilai pada tiap jam. */
export function countPresent(rows: ReadonlyArray<ReadonlyArray<N>>, length: number): number[] {
	const out: number[] = [];
	for (let i = 0; i < length; i++) {
		let n = 0;
		for (const r of rows) if (r[i] !== null && r[i] !== undefined) n++;
		out.push(n);
	}
	return out;
}

export interface TimeRange {
	from: number;
	to: number;
	/** jumlah model terkecil di dalam rentang */
	n: number;
}

/**
 * Rentang waktu berurutan tempat gabungan didukung lebih sedikit model daripada `total`
 * (tetapi masih ada nilainya). Cap jam menandai akhir jamnya, jadi tiap jam menutup
 * selang `stepS` detik sebelum capnya.
 */
export function thinRanges(times: readonly number[], counts: readonly number[], total: number, stepS = 3600): TimeRange[] {
	const out: TimeRange[] = [];
	let cur: TimeRange | null = null;
	for (let i = 0; i < times.length; i++) {
		const n = counts[i] ?? 0;
		const thin = n > 0 && n < total;
		if (thin && cur && times[i] - cur.to <= stepS) {
			cur.to = times[i];
			cur.n = Math.min(cur.n, n);
		} else if (thin) {
			cur = { from: times[i] - stepS, to: times[i], n };
			out.push(cur);
		} else {
			cur = null;
		}
	}
	return out;
}

/* ---------- blok 3 jam ---------- */

/**
 * Indeks blok yang memuat cap jam `t`; -1 bila tidak ada. Cap jam menandai akhir jamnya, jadi
 * 18.00 termasuk blok 15.00–18.00 (aturan yang sama dengan `blockOf` di timepos.ts).
 */
export function blockIndexOf(blockStarts: readonly number[], t: number, blockS: number): number {
	for (let j = blockStarts.length - 1; j >= 0; j--) {
		if (blockStarts[j] < t) return t <= blockStarts[j] + blockS ? j : -1;
	}
	return -1;
}

/**
 * Rata-rata nilai per jam di tiap blok (cap jam dalam selang (awal, awal + blockS]). Blok tanpa
 * satu nilai pun bernilai null; nilai yang hilang tidak diisi. `atStart`: nilainya berlaku mulai
 * capnya, seperti entri BMKG, jadi selangnya [awal, awal + blockS).
 */
export function blockMeans(times: readonly number[], values: ReadonlyArray<N>, blockStarts: readonly number[], blockS: number, atStart = false): N[] {
	const sum = blockStarts.map(() => 0);
	const n = blockStarts.map(() => 0);
	let j = 0;
	for (let i = 0; i < times.length; i++) {
		const t = atStart ? times[i] + 1 : times[i];
		while (j < blockStarts.length && t > blockStarts[j] + blockS) j++;
		if (j >= blockStarts.length) break;
		const v = values[i];
		if (t <= blockStarts[j] || v === null || v === undefined) continue;
		sum[j] += v;
		n[j]++;
	}
	return sum.map((s, k) => (n[k] > 0 ? s / n[k] : null));
}

export interface RainVote {
	/** model yang memprakirakan hujan pada blok itu */
	yes: number;
	/** model yang punya prakiraan untuk blok itu */
	of: number;
}

/**
 * Suara model per blok: berapa model yang memprakirakan hujan dari yang punya prakiraan.
 * Memakai tanda hujan/tidak dari payload; bila tidak ada, takaran dibandingkan dengan ambang.
 */
export function rainVotes(rows: ReadonlyArray<{ precip: ReadonlyArray<N>; rain: ReadonlyArray<0 | 1 | null> }>, blocks: number, thresholdMm: number): RainVote[] {
	const out: RainVote[] = [];
	for (let j = 0; j < blocks; j++) {
		let yes = 0;
		let of = 0;
		for (const r of rows) {
			const bit = r.rain[j] ?? null;
			const mm = r.precip[j] ?? null;
			const wet = bit !== null ? bit === 1 : mm !== null ? mm >= thresholdMm : null;
			if (wet === null) continue;
			of++;
			if (wet) yes++;
		}
		out.push({ yes, of });
	}
	return out;
}

/* ---------- angin ---------- */

export type WindStep = 'calm' | 'light' | 'fresh' | 'strong';

/** Batas kelas kecepatan angin untuk panjang panah, km/jam. */
export const WIND_LIMITS = { calm: 2, fresh: 8, strong: 16 } as const;

/**
 * Kelas kecepatan untuk panjang panah arah angin. Di bawah 2 km/jam arahnya tidak berarti dan
 * digambar sebagai titik. Kecepatan yang tidak diketahui digambar sebagai panah terpendek.
 */
export function windStep(kmh: N): WindStep {
	if (kmh === null) return 'light';
	if (kmh < WIND_LIMITS.calm) return 'calm';
	if (kmh < WIND_LIMITS.fresh) return 'light';
	if (kmh < WIND_LIMITS.strong) return 'fresh';
	return 'strong';
}

/**
 * Jam di sekitar panah (relatif terhadap jam panahnya) tempat nilai sumber yang jarang dicari. BMKG mengirim
 * satu entri per blok 3 jam pada jam ke-0, 1, atau 2 dalam blok itu, jadi jarak antarentrinya bisa sampai
 * 5 jam; dicari maju dari awal blok, satu entri tidak pernah dipakai dua panah. Laporan stasiun dicari ±1 jam.
 */
export function windOffsets(role: string, stepH: number): readonly number[] {
	if (role === 'official') return stepH >= 3 ? [0, 1, 2] : [0];
	if (role === 'observation') return stepH >= 3 ? [0, 1, -1] : [0];
	return [0];
}

/** Panjang satu blok hujan, detik. */
export const BLOCK_S = 3 * 3600;
