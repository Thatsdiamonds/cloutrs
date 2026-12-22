import type { N } from '../../api/types';
import { seriesVar, shortLabel } from '../../util/series';

export interface Col<R> {
	id: string;
	head: string;
	/** satuan, ditulis di kepala tabel dan di kepala CSV */
	unit?: string;
	/** keterangan panjang pada kepala kolom */
	title?: string;
	/** kepala kelompok di atas beberapa kolom berurutan */
	group?: string;
	/** variabel CSS warna sumber, untuk tanda kecil di kepala kolom */
	color?: string;
	left?: boolean;
	digits?: 0 | 1 | 2 | 3;
	/** nilai mentah: dipakai CSV, dan ditampilkan bila `text` tidak ada */
	value: (row: R, i: number) => N | string;
	text?: (row: R, i: number) => string;
	/** kelas sel: n0..n5 (netral), dm3..dp3 (dua arah), 'strong', 'dim' */
	tone?: (row: R, i: number) => string | undefined;
}

export type Badge = 'V' | 'G' | 'BV' | 'E' | 'BMKG' | 'STN';

/** Nama pendek dan warna sebuah sumber, termasuk pembanding yang bukan model. */
export function sourceLook(id: string, label: string): { short: string; color: string; dash?: number[]; width: number; role: string } {
	if (id === 'blend') return { short: 'Gabungan', color: '--ink', width: 2.5, role: 'blend' };
	if (id === 'ens_mean') return { short: 'Rata-rata', color: '--ink-3', dash: [6, 3], width: 1.5, role: 'baseline' };
	if (id === 'climatology') return { short: 'Klimatologi', color: '--ink-3', dash: [2, 3], width: 1.5, role: 'baseline' };
	const role = id === 'bmkg' ? 'official' : 'model';
	return { short: shortLabel(id, role, label), color: seriesVar(id, role), width: 1.5, role };
}

/** Satu kolom per sumber dari matriks [sumber][…]. */
export function sourceCols<R>(ids: readonly string[], name: (id: string) => string, value: (k: number, row: R, i: number) => N, extra: Partial<Col<R>> = {}): Array<Col<R>> {
	return ids.map((id, k) => {
		const look = sourceLook(id, name(id));
		return { id, head: look.short, title: name(id), color: look.color, digits: 1, ...extra, value: (row: R, i: number) => value(k, row, i) };
	});
}
