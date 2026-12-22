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

export type Ramp = 'r' | 't' | 'w';

/** Kelas 1..6 pada ramp berurutan; 0 = tidak ada nilai. */
export function rampClass(v: N, lo: number, hi: number): number {
	if (v === null) return 0;
	const x = (v - lo) / (hi - lo);
	return Math.min(6, Math.max(1, Math.floor(x * 6) + 1));
}

/** Kelas hujan per blok 3 jam, mm. 0 = di bawah ambang. */
export function rainMmClass(mm: N, threshold: number): number {
	if (mm === null) return -1;
	if (mm < threshold) return 0;
	if (mm < 2) return 1;
	if (mm < 5) return 2;
	if (mm < 10) return 3;
	if (mm < 20) return 4;
	if (mm < 35) return 5;
	return 6;
}

export const RAIN_MM_LEGEND = ['< ambang', '≥ ambang', '2', '5', '10', '20', '35+'];

export function rampInk(cls: number): string {
	return cls >= 4 ? 'var(--ramp-ink-hi)' : 'var(--ramp-ink-lo)';
}
