import type { N } from '../api/types';

export const DASH = '–';

const nf0 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf3 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

export function num(v: N, digits: 0 | 1 | 2 | 3 = 1): string {
	if (v === null) return DASH;
	return (digits === 0 ? nf0 : digits === 1 ? nf1 : digits === 2 ? nf2 : nf3).format(v);
}

export function signed(v: N, digits: 1 | 2 = 1): string {
	if (v === null) return DASH;
	const s = num(Math.abs(v), digits);
	return v > 0 ? `+${s}` : v < 0 ? `−${s}` : s;
}

/** 0..1 -> "72%" */
export function pct(v: N): string {
	return v === null ? DASH : `${Math.round(v * 100)}%`;
}

export const temp = (v: N): string => (v === null ? DASH : `${num(v, 1)} °C`);
export const mm = (v: N): string => (v === null ? DASH : `${num(v, 1)} mm`);
export const kmh = (v: N): string => (v === null ? DASH : `${num(v, 0)} km/jam`);
