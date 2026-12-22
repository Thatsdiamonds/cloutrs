import type { MapData, N, SkillLabel } from '../api/types';
import type { Variable } from '../state/app.svelte';
import { num, pct } from '../util/format';
import { rampClass, type Ramp } from '../util/series';
import { compass } from '../util/time';

export interface PointView {
	id: string;
	name: string;
	lat: number;
	lon: number;
	verified: boolean;
	skill: SkillLabel | null;
	/** teks pendek di dalam titik */
	text: string;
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

export const VARIABLE_META: Record<Variable, { ramp: Ramp; lo: number; hi: number; legend: string; ticks: string[] }> = {
	hujan: { ramp: 'r', lo: 0, hi: 1, legend: 'Peluang hujan', ticks: ['0%', '50%', '100%'] },
	suhu: { ramp: 't', lo: 20, hi: 35, legend: 'Suhu', ticks: ['20°', '27,5°', '35°'] },
	angin: { ramp: 'w', lo: 0, hi: 36, legend: 'Angin', ticks: ['0', '18', '36 km/jam'] }
};

export const SKILL_TEXT: Record<SkillLabel, string> = { baik: 'baik', sedang: 'sedang', lemah: 'lemah' };

/** Rentang indeks slider: sedikit ke belakang, lalu sejauh rentang waktu terpilih. */
export function sliderRange(map: MapData, rangeH: number): { lo: number; hi: number } {
	const last = map.times.length - 1;
	if (last < 0) return { lo: 0, hi: 0 };
	const now = map.times[map.now_index] ?? map.times[0];
	let lo = map.now_index;
	while (lo > 0 && map.times[lo - 1] >= now - 6 * 3600) lo--;
	let hi = map.now_index;
	while (hi < last && map.times[hi + 1] <= now + rangeH * 3600) hi++;
	return { lo, hi };
}

export function clampIndex(map: MapData, rangeH: number, wanted: number | null): number {
	const { lo, hi } = sliderRange(map, rangeH);
	const i = wanted ?? map.now_index;
	return Math.min(hi, Math.max(lo, i));
}

export function pointViews(map: MapData, i: number, variable: Variable): PointView[] {
	const meta = VARIABLE_META[variable];
	return map.points.map((p) => {
		const rainProb = p.rain_prob[i] ?? null;
		const t = p.t[i] ?? null;
		const ws = p.ws[i] ?? null;
		const wd = p.wd[i] ?? null;
		const precip = p.precip[i] ?? null;
		const v = variable === 'hujan' ? rainProb : variable === 'suhu' ? t : ws;
		const text = v === null ? '–' : variable === 'hujan' ? String(Math.round(v * 100)) : num(v, 0);
		const valueText =
			variable === 'hujan'
				? `peluang hujan ${pct(rainProb)}${precip !== null && precip > 0 ? `, ${num(precip, 1)} mm/jam` : ''}`
				: variable === 'suhu'
					? `suhu ${t === null ? 'tidak tersedia' : num(t, 1) + ' °C'}`
					: `angin ${ws === null ? 'tidak tersedia' : num(ws, 0) + ' km/jam'}${wd !== null ? ' dari ' + compass(wd) : ''}`;
		return {
			id: p.location_id,
			name: p.name,
			lat: p.lat,
			lon: p.lon,
			verified: p.verified,
			skill: p.verified ? p.skill.label : null,
			text,
			valueText,
			cls: rampClass(v, meta.lo, meta.hi),
			ramp: meta.ramp,
			confidence: p.confidence[i] ?? null,
			rainProb,
			precip,
			t,
			ws,
			wd
		};
	});
}
