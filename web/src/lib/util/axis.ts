import { dayName, localParts } from './time';

/** Lebar talang kiri (label sumbu y / nama baris) dan sisa kanan, px. Dipakai grafik dan lajur DOM agar sejajar. */
export const AXIS_L = 60;
export const AXIS_R = 10;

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
