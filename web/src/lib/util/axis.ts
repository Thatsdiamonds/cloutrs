import { dayName, localParts } from './time';

/** Lebar talang kiri (label sumbu y / nama baris) dan sisa kanan, px. Dipakai grafik dan lajur DOM agar sejajar. */
export const AXIS_L = 60;
export const AXIS_R = 10;
/** Jarak atas dan bawah bidang gambar grafik tanpa label sumbu waktu, px. Lapisan penanda di atas kanvas memakai nilai yang sama. */
export const PLOT_PAD_T = 8;
export const PLOT_PAD_B = 6;

/** Jendela waktu yang sedang tampil pada sumbu bersama, epoch detik. */
export interface TimeFrame {
	min: number;
	max: number;
	span: number;
}

/** Posisi sebuah waktu pada jendela, dalam persen lebar bidang gambar (boleh di luar 0..100). */
export function framePos(frame: TimeFrame, t: number): number {
	return ((t - frame.min) / frame.span) * 100;
}

export interface FrameCell {
	/** indeks pada daftar awal blok */
	j: number;
	/** persen lebar bidang gambar, sudah dipotong ke jendela */
	left: number;
	width: number;
}

/**
 * Blok sepanjang `lengthS` yang terlihat di jendela. Blok di tepi dipotong ke bagian yang tampil, jadi
 * tulisan di tengahnya ikut berada di bagian itu, bukan terpotong separuh.
 */
export function frameCells(frame: TimeFrame, starts: readonly number[], lengthS: number): FrameCell[] {
	const out: FrameCell[] = [];
	starts.forEach((t, j) => {
		const from = Math.max(t, frame.min);
		const to = Math.min(t + lengthS, frame.max);
		if (to <= from) return;
		out.push({ j, left: framePos(frame, from), width: ((to - from) / frame.span) * 100 });
	});
	return out;
}

/** Penanda waktu yang digambar sama di semua lajur: "sekarang", kursor, waktu terkunci, dan jam yang didukung sebagian model. */
export interface TimeMarks {
	frame: TimeFrame;
	/** jam data "sekarang"; null = tidak digambar */
	nowAt: number | null;
	/** kursor penunjuk atau papan ketik; null = tidak ada */
	hoverT: number | null;
	/** waktu terpilih bersama (terkunci); null = mengikuti "sekarang" */
	lockT: number | null;
	/** rentang tempat gabungan didukung lebih sedikit model */
	thin: ReadonlyArray<{ from: number; to: number }>;
}

export interface TimeTick {
	t: number;
	label: string;
	/** awal hari lokal */
	day: boolean;
}

/** Garis bagi sumbu waktu pada kelipatan jam lokal (3/6/12 jam, harian, mingguan). */
export function timeSplits(min: number, max: number, offsetS: number): number[] {
	if (!(max > min)) return [];
	const hours = (max - min) / 3600;
	const step = hours <= 30 ? 3 : hours <= 60 ? 6 : hours <= 110 ? 12 : hours <= 24 * 12 ? 24 : 24 * 7;
	const stepS = Math.min(step, 24) * 3600;
	const every = step > 24 ? step / 24 : 1;
	const out: number[] = [];
	let n = 0;
	for (let t = Math.ceil((min + offsetS) / stepS) * stepS - offsetS; t <= max; t += stepS) {
		if (n++ % every === 0) out.push(t);
	}
	return out;
}

export function tickLabel(t: number, offsetS: number): string {
	const p = localParts(t, offsetS);
	return p.h === 0 ? dayName(t, offsetS) : String(p.h).padStart(2, '0');
}

export function timeTicks(min: number, max: number, offsetS: number): TimeTick[] {
	return timeSplits(min, max, offsetS).map((t) => ({ t, label: tickLabel(t, offsetS), day: localParts(t, offsetS).h === 0 }));
}

/** Indeks waktu terdekat (deret menaik). */
export function nearestIndex(times: number[], t: number): number {
	let lo = 0;
	let hi = times.length - 1;
	if (hi < 0) return 0;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (times[mid] <= t) lo = mid;
		else hi = mid;
	}
	return Math.abs(times[hi] - t) < Math.abs(times[lo] - t) ? hi : lo;
}

/** Jumlah desimal yang cukup untuk semua angka pada sumbu, supaya langkah 0,25 tidak tertulis 0,3 dan 0,8. */
export function tickDigits(splits: readonly number[]): 0 | 1 | 2 | 3 {
	for (const d of [0, 1, 2] as const) if (splits.every((v) => Math.abs(v - Number(v.toFixed(d))) < 1e-9)) return d;
	return 3;
}
