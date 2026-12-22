import type { Coverage, MapData, MapPoint, N, RainSkillLabel, SkillLabel } from '../api/types';
import { NO_SKILL, rainProb, SKILL } from '../copy';
import type { Variable } from '../state/app.svelte';
import { num, pct } from '../util/format';
import { rampClass, type Ramp } from '../util/series';
import { compass } from '../util/time';
import { nearestSample, sampleAngleAt, sampleAt, type AxisPos } from '../util/timepos';

/** Warna cincin titik: label rekam jejak, atau netral bila tidak ada klaim yang bisa dibuat. */
export type RingTone = SkillLabel | 'neutral';

export interface PointView {
	id: string;
	name: string;
	/** nama tanpa keterangan kota, untuk label di peta */
	short: string;
	lat: number;
	lon: number;
	coverage: Coverage;
	/** rekam jejak untuk variabel yang sedang tampil; null bila tidak dinilai */
	skill: RainSkillLabel | null;
	ring: RingTone;
	/** kalimat rekam jejak untuk daftar, tooltip, dan pembaca layar */
	skillText: string;
	/** angka di dalam titik, tanpa satuan */
	text: string;
	/** satuan pendek di belakang angka: '%', '°', atau kosong */
	unit: string;
	/** kalimat nilai lengkap untuk daftar dan pembaca layar */
	valueText: string;
	cls: number;
	ramp: Ramp;
	confidence: N;
	rainProb: N;
	precip: N;
	t: N;
	ws: N;
	wd: N;
}

/**
 * Skala tiap variabel pada peta dan pita slider. Peluang hujan pada payload peta adalah peluang
 * hujan tercatat di stasiun untuk blok 3 jam yang memuat jam itu, bukan peluang per jam atau per hari.
 * Di lokasi berjangkauan 'none' angkanya porsi model (lihat `rainProb` di copy.ts).
 */
export const VARIABLE_META: Record<Variable, { ramp: Ramp; lo: number; hi: number; legend: string; ticks: string[]; unit: string }> = {
	hujan: { ramp: 'r', lo: 0, hi: 1, legend: rainProb('verified').block, ticks: ['0%', '50%', '100%'], unit: '%' },
	suhu: { ramp: 't', lo: 20, hi: 35, legend: 'Suhu', ticks: ['20 °C', '27,5', '35 °C'], unit: '°' },
	angin: { ramp: 'w', lo: 0, hi: 30, legend: 'Kecepatan angin', ticks: ['0', '15', '30 km/jam'], unit: '' }
};

/**
 * Rekam jejak sebuah titik untuk variabel yang sedang tampil. Cincin hanya berwarna bila ada label
 * terverifikasi untuk variabel itu: angin tidak diverifikasi, 'setara' berarti tidak lebih baik dari
 * klimatologi, dan di luar jangkauan 'observed' tidak ada rekam jejak sama sekali.
 */
export function ringOf(p: Pick<MapPoint, 'coverage' | 'skill'>, variable: Variable): { tone: RingTone; label: RainSkillLabel | null } {
	const by = p.skill.by_var;
	if (p.coverage !== 'observed' || variable === 'angin' || !by) return { tone: 'neutral', label: null };
	const label = variable === 'hujan' ? by.rain : by.t;
	if (label === null || label === 'setara') return { tone: 'neutral', label };
	return { tone: label, label };
}

/** Kalimat rekam jejak, diawali huruf kecil supaya bisa disambung dengan koma. */
export function skillText(p: Pick<MapPoint, 'coverage' | 'skill'>, variable: Variable): string {
	if (p.coverage !== 'observed') return NO_SKILL.charAt(0).toLowerCase() + NO_SKILL.slice(1);
	if (variable === 'angin') return 'angin belum diverifikasi';
	const what = variable === 'hujan' ? 'hujan harian' : 'suhu';
	const { label } = ringOf(p, variable);
	if (label === null) return `rekam jejak ${what} belum tersedia`;
	if (label === 'setara') return 'hujan harian 30 hari terakhir belum lebih baik daripada klimatologi';
	const detail = variable === 'suhu' && p.skill.t_mae !== null ? `, selisih rata-rata ${num(p.skill.t_mae, 2)} °C` : '';
	return `rekam jejak ${what} 30 hari ${SKILL[label]}${detail}`;
}

/**
 * Nilai tiap titik pada satu posisi waktu. Posisi boleh berada di antara dua jam data (selama
 * pemutaran): kelas warna, arah angin, dan keyakinan dibaca di antara kedua jam itu, sehingga
 * berubah berangsur. Tulisannya selalu nilai satu jam data, karena peluang di antara dua blok
 * tidak pernah diprakirakan. Indeks bulat tetap diterima.
 */
export function pointViews(map: MapData, at: number | Pick<AxisPos, 'i' | 'frac'>, variable: Variable): PointView[] {
	const meta = VARIABLE_META[variable];
	const pos = typeof at === 'number' ? { i: at, frac: 0 } : at;
	const near = nearestSample(pos, map.times.length);
	return map.points.map((p) => {
		const prob = sampleAt(p.rain_prob, pos);
		const t = sampleAt(p.t, pos);
		const ws = sampleAt(p.ws, pos);
		const wd = sampleAngleAt(p.wd, pos);
		const precip = sampleAt(p.precip, pos);
		const v = variable === 'hujan' ? prob : variable === 'suhu' ? t : ws;
		const said = (variable === 'hujan' ? p.rain_prob : variable === 'suhu' ? p.t : p.ws)[near] ?? null;
		const text = said === null ? '–' : variable === 'hujan' ? String(Math.round(said * 100)) : num(said, 0);
		const valueText =
			variable === 'hujan'
				? `${rainProb(p.coverage === 'none' ? 'equal' : 'verified').name} blok 3 jam ${pct(prob)}${precip !== null && precip > 0 ? `, ${num(precip, 1)} mm/jam` : ''}`
				: variable === 'suhu'
					? `suhu ${t === null ? 'tidak tersedia' : num(t, 1) + ' °C'}`
					: `angin ${ws === null ? 'tidak tersedia' : num(ws, 0) + ' km/jam'}${wd !== null ? ' dari ' + compass(wd) : ''}`;
		const ring = ringOf(p, variable);
		return {
			id: p.location_id,
			name: p.name,
			short: p.name.split(',')[0],
			lat: p.lat,
			lon: p.lon,
			coverage: p.coverage,
			skill: ring.label,
			ring: ring.tone,
			skillText: skillText(p, variable),
			text,
			unit: said === null ? '' : meta.unit,
			valueText,
			cls: rampClass(v, meta.lo, meta.hi),
			ramp: meta.ramp,
			confidence: sampleAt(p.confidence, pos),
			rainProb: prob,
			precip,
			t,
			ws,
			wd
		};
	});
}
