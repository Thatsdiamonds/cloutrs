/**
 * Keadaan pil status di bilah atas.
 *
 * Warna dan kalimatnya ditentukan dari payload utama (prakiraan atau peta), bukan dari panel lain:
 * satu panel yang gagal dimuat tidak membuat data utama "tertinggal", dan data yang belum pernah
 * ada tidak boleh dilaporkan "diperbarui".
 */
import type { HealthState } from '../api/types';

export type PillKind =
	/** belum ada payload utama, pengambilan pertama masih berjalan */
	| 'loading'
	/** belum ada payload utama dan pengambilannya gagal */
	| 'no-data'
	/** perangkat tanpa koneksi; yang tampil (bila ada) salinan tersimpan */
	| 'offline'
	/** server menjawab, tetapi belum punya data sama sekali */
	| 'waiting'
	/** payload utama melewati jadwal pembaruannya, atau server menandainya tertinggal */
	| 'behind'
	/** payload utama segar, tetapi ada pengambilan yang gagal */
	| 'fetch-failed'
	/** payload utama segar, tetapi sebagian sumber data bermasalah */
	| 'sources-failed'
	| 'ok';

export type PillLevel = 'ok' | 'partial' | 'warn' | 'idle';

export interface PillInput {
	online: boolean;
	/** payload utama sudah dipegang (segar atau dari cache) */
	hasMain: boolean;
	/** pengambilan payload utama gagal */
	mainFailed: boolean;
	/** `health.state` payload utama */
	health: HealthState | null;
	/** payload utama melewati `next_update_at` + masa tenggang */
	overdue: boolean;
	/** jumlah pengambilan yang sedang gagal, payload apa pun */
	failing: number;
	/** jumlah sumber data berstatus gagal atau tertinggal */
	badSources: number;
}

export interface PillState {
	kind: PillKind;
	level: PillLevel;
	/** umur data layak disebut di samping kalimatnya */
	showAge: boolean;
	/** hitungan "N/M sumber data" layak ditampilkan */
	showCount: boolean;
}

export function pillState(i: PillInput): PillState {
	if (!i.hasMain) {
		if (!i.online) return { kind: 'offline', level: 'warn', showAge: false, showCount: false };
		if (i.mainFailed) return { kind: 'no-data', level: 'idle', showAge: false, showCount: false };
		return { kind: 'loading', level: 'idle', showAge: false, showCount: false };
	}
	if (!i.online) return { kind: 'offline', level: 'warn', showAge: true, showCount: false };
	if (i.health === 'empty') return { kind: 'waiting', level: 'idle', showAge: false, showCount: false };
	if (i.overdue || i.health === 'stale') return { kind: 'behind', level: 'warn', showAge: true, showCount: false };
	if (i.failing > 0) return { kind: 'fetch-failed', level: 'partial', showAge: true, showCount: false };
	if (i.badSources > 0 || i.health === 'degraded') return { kind: 'sources-failed', level: 'partial', showAge: true, showCount: i.badSources > 0 };
	return { kind: 'ok', level: 'ok', showAge: true, showCount: true };
}
