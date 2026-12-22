<!--
  Keterangan pilihan: nama titik data yang dipakai dan jaraknya dari tempat yang diketuk di peta.
  Data hanya ada di titik-titik tetap, jadi ketukan di luar radius cakupan ditandai jelas supaya
  angkanya tidak disangka prakiraan untuk tempat yang diketuk.
-->
<script lang="ts">
	import { app } from '../state/app.svelte';
	import { num } from '../util/format';

	interface Props {
		/** satu baris saja, tanpa kalimat penjelasan */
		compact?: boolean;
		/** nama titik sudah tampil di judul panel: cukup jaraknya */
		bare?: boolean;
	}
	let { compact = false, bare = false }: Props = $props();

	const tap = $derived(app.tapInfo);
	const name = $derived(app.locationName(app.locationId));

	function km(v: number): string {
		if (v < 1) return 'kurang dari 1 km';
		return `${num(v, v < 10 ? 1 : 0)} km`;
	}
</script>

{#if app.picked && app.locationId}
	<p class="pick">
		{#if !bare}<strong>{name}</strong>{/if}
		{#if tap}
			{#if !bare}<span class="sep" aria-hidden="true">·</span>{/if}
			<span class="tnum">
				{#if tap.onPoint}{bare ? 'Anda mengetuk titik ini' : 'di titik ini'}{:else}{bare ? 'Titik data terdekat, ' : ''}{km(tap.km)} dari titik yang Anda ketuk{/if}
			</span>
			{#if tap.outside}<span class="flag">Di luar cakupan</span>{/if}
		{/if}
	</p>
	{#if tap?.outside && !compact}
		<p class="why">
			Tempat yang Anda ketuk berjarak lebih dari {num(app.coverageKm, 0)} km dari titik data terdekat. Angka di sini berlaku untuk {name}, bukan untuk tempat yang Anda ketuk.
		</p>
	{/if}
{/if}

<style>
	.pick {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 6px;
		font-size: 13px;
	}
	.sep {
		color: var(--ink-3);
	}
	.pick span:not(.flag) {
		color: var(--ink-2);
	}
	.why {
		margin-top: 4px;
		padding: 6px 10px;
		border-left: 3px solid var(--soga);
		background: var(--soga-soft);
		font-size: 12.5px;
	}
</style>
