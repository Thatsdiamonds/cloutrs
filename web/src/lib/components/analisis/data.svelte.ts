/** Pintasan ke payload dan statusnya untuk bagian-bagian halaman Analisis. Dibaca reaktif seperti `app`. */
import type { ResourceView } from '../../api/resource';
import type { GetKind, N } from '../../api/types';
import { panelStatus, type PanelStatus } from '../../state/panel';
import { app } from '../../state/app.svelte';
import { byTime, sourceNames } from '../../util/analysis';
import { isoLocal } from '../../util/csv';
import { fmtDayClock, fmtStamp } from '../../util/time';
import type { Badge, Col } from './cols';

type Kinds = 'analysis' | 'forecast' | 'compare' | 'scores' | 'history' | 'insights' | 'locations' | 'map' | 'alerts';

export const d = {
	get a() {
		return app.analysis.data;
	},
	get f() {
		return app.forecast.data;
	},
	get c() {
		return app.compare.data;
	},
	get s() {
		return app.scores.data;
	},
	get h() {
		return app.history.data;
	},
	/** nama lengkap sumber menurut payload yang ada */
	get name(): (id: string) => string {
		const named = this.a ? sourceNames(this.a) : null;
		return (id) => {
			const n = named?.(id) ?? id;
			return n === id ? app.sourceLabel(id) : n;
		};
	},
	get here(): string {
		return app.locationName(app.locationId);
	}
};

/** Kata status untuk suhu dan hujan: hanya lokasi berstasiun yang boleh menyebutnya diverifikasi di sini. */
export const verifiedWord = (): string => ({ verified: 'diverifikasi', borrowed: 'diukur di stasiun lain', equal: 'tanpa verifikasi di sini' })[app.rainBasis];

/** Tekanan dan jarak pandang punya galat mentah hanya di lokasi berstasiun dengan cukup hari. */
export const extraBadge = (name: 'pmsl' | 'vis'): Badge => (d.a?.extra?.check?.rows.some((r) => r.var === name && r.mae !== null) ? 'G' : 'BV');

/** Untuk payload yang dibuat sebelum variabel tambahan disimpan. */
export const NO_EXTRA = 'Tekanan, hembusan, jarak pandang, CAPE, dan awan per lapisan belum ada di pembaruan data ini.';
/** Mengapa CAPE hanya tampil per model. */
export const CAPE_NOTE = 'CAPE antarmodel tidak sebanding: penyedia tidak menjelaskan parsel udara yang dipakai tiap model, dan angkanya bisa berbeda beberapa kali lipat pada jam yang sama. Karena itu tidak ada rata-rata, gabungan, atau batas bahayanya.';

export function st(kind: Kinds): PanelStatus {
	return panelStatus(app[kind].view as ResourceView<GetKind>, app.now);
}
export const retry = (kind: Kinds) => (): void => app[kind].retry();

/** Menyusun ulang satu deret ke sumbu waktu lain menurut jamnya. */
export function align(from: readonly number[], values: ReadonlyArray<N>, to: readonly number[]): N[] {
	const at = byTime(from);
	return to.map((t) => values[at(t)] ?? null);
}

export const timeCol = <R>(t: (r: R) => N, head = 'Waktu', stamp = false): Col<R> => ({
	id: `t:${head}`,
	head,
	left: true,
	value: (r) => {
		const v = t(r);
		return v === null ? null : isoLocal(v, app.offsetS);
	},
	text: (r) => {
		const v = t(r);
		return v === null ? '–' : stamp ? fmtStamp(v, app.offsetS) : fmtDayClock(v, app.offsetS);
	}
});
