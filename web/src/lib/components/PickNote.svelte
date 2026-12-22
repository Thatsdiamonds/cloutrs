<!--
  Keterangan pilihan: lokasi yang dipakai, jaraknya dari tempat yang diklik di peta, dan jangkauan
  observasinya. Prakiraan hanya ada untuk lokasi bernama, jadi klik yang jauh ditandai jelas supaya
  angkanya tidak disangka prakiraan untuk tempat yang diklik.
-->
<script lang="ts">
	import { COVERAGE, coverageLine, TERMS } from '../copy';
	import { locationCoverage, tapDistance } from '../map/coverage';
	import { app } from '../state/app.svelte';
	import { num } from '../util/format';

	interface Props {
		/** satu baris saja, tanpa kalimat penjelasan */
		compact?: boolean;
		/** nama dan jangkauan lokasi sudah tampil di judul panel: cukup jaraknya */
		bare?: boolean;
	}
	let { compact = false, bare = false }: Props = $props();

	const tap = $derived(app.tapInfo);
	const name = $derived(app.locationName(app.locationId));
	const dist = $derived(tap && !tap.onPoint ? tapDistance(tap.km, app.coverageKm) : null);
	/** jangkauan tempat yang diklik; bila yang diklik lokasinya sendiri (atau dipilih lewat daftar), jangkauan lokasi itu */
	const cov = $derived.by(() => {
		if (tap && !tap.onPoint) return tap.coverage;
		const loc = app.location;
		return loc && loc.id === app.locationId ? locationCoverage(loc, app.coverageAt(loc.lat, loc.lon)) : null;
	});
	const covText = $derived.by(() => {
		if (!cov) return '';
		const line = coverageLine(cov.tier, cov.station, cov.km);
		return dist ? `Di sana ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line;
	});
</script>

{#if app.picked && app.locationId}
	<p class="pick">
		{#if !bare}<strong>{name}</strong>{/if}
		{#if tap}
			<span class="dist tnum">
				{#if dist}{bare ? `Lokasi terdekat, ${dist.text}` : dist.text} dari {TERMS.clickedPlace}{:else}{bare ? 'Anda mengklik lokasi ini' : 'lokasi yang Anda klik'}{/if}
			</span>
			{#if dist?.beyond}<span class="flag">Jauh dari lokasi</span>{/if}
		{/if}
		{#if !bare && cov}
			<span class="cov tnum" data-tier={cov.tier} title={COVERAGE[cov.tier].explain}>{covText}</span>
		{/if}
	</p>
	{#if dist?.beyond && !compact}
		<p class="why">
			Tempat yang Anda klik berjarak lebih dari {num(app.coverageKm, 0)} km dari lokasi terdekat. Angka di sini berlaku untuk {name}, bukan untuk {TERMS.clickedPlace}.
		</p>
	{/if}
{/if}

<style>
	.pick {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 3px 10px;
		font-size: 13px;
	}
	.dist {
		color: var(--ink-2);
	}
	/* nama stasiun bisa panjang: boleh turun baris di dalam cip */
	.cov {
		white-space: normal;
		border-radius: 10px;
	}
	.why {
		margin-top: 4px;
		padding: 6px 10px;
		border-left: 3px solid var(--soga);
		background: var(--soga-soft);
		font-size: 12.5px;
	}
</style>
