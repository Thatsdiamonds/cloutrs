<!--
  Dasar angka: satu pernyataan jangkauan bila tidak ada verifikasi setempat, lalu daftar model dan
  bobotnya di balik rincian. Angin tidak punya bobot dan belum dicocokkan, jadi tidak disebut berbobot.
-->
<script lang="ts">
	import type { ForecastData } from '../api/types';
	import { TERMS, VALIDATION } from '../copy';
	import { app } from '../state/app.svelte';
	import { PEAK_MIN_PROB, type BlockView } from '../util/card';
	import { num, pct } from '../util/format';

	let { f, blocks }: { f: ForecastData; blocks: readonly BlockView[] } = $props();

	const loc = $derived(f.location);
	const place = $derived(loc.name.split(',')[0]);
	const near = $derived(loc.nearest_station);
	const nearName = $derived(near?.name.split(',')[0] ?? null);
	const nearKm = $derived(near ? `${num(near.distance_km, 0)} km` : null);
	const lender = $derived(loc.weights_from ? app.locationName(loc.weights_from) : nearName ? `stasiun ${nearName}` : 'stasiun terdekat');

	const wind = $derived(app.variable === 'angin');
	const what = $derived(app.variable === 'suhu' ? 'suhu' : 'hujan');
	const weights = $derived(app.variable === 'suhu' ? f.weights.t : f.weights.rain);
	const equal = $derived(f.weights.basis === 'equal');
	const models = $derived(
		f.summary.sources.map((id) => ({ id, label: app.sourceLabel(id), w: wind || equal ? null : (weights[id] ?? null) })).sort((a, b) => (b.w ?? 0) - (a.w ?? 0))
	);
	const how = $derived(
		wind || equal
			? 'rata-rata sederhana, tanpa bobot'
			: f.weights.basis === 'borrowed'
				? `bobot ${what} dipinjam dari ${lender}`
				: `bobot ${what} dari pencocokan ${f.weights.n_days} hari`
	);
	/** ada blok yang peluangnya di kisaran yang dalam uji terbukti terlalu tinggi */
	const highBlocks = $derived(app.variable === 'hujan' && !equal && blocks.some((b) => b.prob !== null && b.prob >= PEAK_MIN_PROB));
	const bmkgOut = $derived(!('bmkg' in f.weights.rain) && !f.summary.sources.includes('bmkg'));
</script>

{#if highBlocks}<p class="high">{VALIDATION.blocksHigh}</p>{/if}
{#if loc.coverage === 'derived'}
	<p class="tier">
		Tidak ada stasiun pengamatan di {place}.
		{#if f.weights.basis === 'borrowed'}
			Bobot model dan kalibrasi peluang hujan dipinjam dari {lender}{nearKm ? `, stasiunnya ${nearKm} dari sini` : ''}. Suhu tidak mendapat koreksi setempat, jadi praktis rata-rata model cuaca.
		{/if}
		Ketepatan di {place} sendiri belum pernah diukur.
	</p>
{:else if loc.coverage === 'none'}
	<p class="tier">
		Semua angka di sini rata-rata sederhana {models.length || ''} {TERMS.weatherModel}, tanpa label keyakinan:
		{nearName ? `stasiun terdekat (${nearName}, ${nearKm})` : 'stasiun pengamatan terdekat'} terlalu jauh untuk dijadikan pembanding.
	</p>
{/if}

<details class="basis">
	<summary>{models.length > 0 ? `${models.length} ${TERMS.weatherModel}, ${how}` : `Daftar ${TERMS.weatherModel} tidak tersedia`}</summary>
	{#if models.length > 0}
		<ul>
			{#each models as m (m.id)}
				<li>{m.label}{#if m.w !== null}<span class="w tnum">{pct(m.w)}</span>{/if}</li>
			{/each}
		</ul>
	{/if}
	{#if wind}
		<p>Angin, kelembapan, dan tutupan awan belum dicocokkan dengan pengamatan di lokasi mana pun.</p>
	{:else if f.weights.basis === 'verified' && loc.station}
		<p>
			Dicocokkan dengan stasiun {loc.station.name} ({loc.station.icao}), {loc.station.distance_km < 1 ? 'di lokasi ini' : `${num(loc.station.distance_km, 0)} km dari lokasi ini`}.
		</p>
	{:else if equal && loc.coverage !== 'none'}
		<p>Data verifikasi belum cukup, jadi semua model diberi bobot sama.</p>
	{/if}
	{#if bmkgOut}<p>BMKG belum ikut dihitung dalam {TERMS.blend}: arsip prakiraannya belum cukup untuk dinilai.</p>{/if}
</details>

<style>
	.tier {
		padding: 6px 10px;
		border-left: 3px solid var(--soga);
		background: var(--soga-soft);
		font-size: 12.5px;
		line-height: 1.4;
	}
	.high {
		margin-bottom: 6px;
		font-size: 12.5px;
		line-height: 1.4;
		color: var(--ink-2);
	}
	.basis {
		margin-top: 8px;
		font-size: 12.5px;
		line-height: 1.45;
		color: var(--ink-2);
	}
	summary {
		cursor: pointer;
	}
	summary:hover {
		color: var(--ink);
	}
	ul {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: 4px 6px;
		margin: 6px 0;
		padding: 0;
	}
	li {
		display: inline-flex;
		align-items: baseline;
		gap: 6px;
		padding: 1px 8px;
		border: 1px solid var(--line);
		border-radius: 999px;
		color: var(--ink);
	}
	.w {
		color: var(--ink-2);
	}
</style>
