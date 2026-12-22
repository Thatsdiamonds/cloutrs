<!--
  Laporan stasiun terakhir di samping prakiraan untuk jam yang sama. Lokasi tanpa stasiun dikatakan
  apa adanya; bacaan stasiun lain tidak pernah dipakai sebagai pengganti.
-->
<script lang="ts">
	import type { ForecastData } from '../api/types';
	import { rainProb } from '../copy';
	import { app } from '../state/app.svelte';
	import { compassLong, hourOfReport } from '../util/card';
	import { kmh, num, pct, temp } from '../util/format';
	import { fmtWhen } from '../util/time';

	let { f }: { f: ForecastData } = $props();

	const loc = $derived(f.location);
	const place = $derived(loc.name.split(',')[0]);
	const station = $derived(loc.station);
	const stationName = $derived(station?.name.split(',')[0] ?? '');
	const o = $derived(app.observedNow);
	const wind = (ws: number | null, wd: number | null): string => `angin ${kmh(ws)}${wd !== null ? ` dari ${compassLong(wd)}` : ''}`;

	const seen = $derived(
		o ? [o.t !== null && temp(o.t), o.rain !== null && (o.rain === 1 ? 'hujan' : 'tidak hujan'), o.ws !== null && wind(o.ws, o.wd)].filter(Boolean).join(' · ') : ''
	);
	const expected = $derived.by(() => {
		if (!o) return null;
		const i = hourOfReport(f.hourly.times, o.at);
		if (i < 0) return null;
		const h = f.hourly;
		const parts = [h.t[i] != null && temp(h.t[i]), h.rain_prob[i] != null && `${rainProb(f.weights.basis).name} blok itu ${pct(h.rain_prob[i])}`, app.variable === 'angin' && h.ws[i] != null && kmh(h.ws[i])];
		return parts.filter(Boolean).join(' · ') || null;
	});
</script>

<p class="station">
	{#if loc.coverage !== 'observed' || !station}
		<strong>Sekarang di stasiun:</strong> tidak ada pengamatan di {place}, jadi prakiraan tidak bisa dibandingkan dengan keadaan sekarang.
	{:else if !o}
		<strong>Sekarang di stasiun {stationName}:</strong> belum ada laporan dalam 3 jam terakhir.
	{:else}
		<strong>Stasiun {stationName}</strong> ({station.distance_km < 1 ? 'di lokasi ini' : `${num(station.distance_km, 0)} km`}), {fmtWhen(o.at, app.now, app.offsetS)}:
		<span class="tnum">{seen || 'laporan kosong'}.</span>
		<span class="fc tnum">{expected ? `Prakiraan jam itu: ${expected}.` : 'Prakiraan untuk jam itu sudah tidak tersimpan.'}</span>
	{/if}
</p>

<style>
	.station {
		font-size: 13px;
		line-height: 1.4;
	}
	.fc {
		color: var(--ink-2);
	}
</style>
