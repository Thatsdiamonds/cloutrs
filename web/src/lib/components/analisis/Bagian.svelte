<!--
  Satu bagian halaman: jangkar, judul, keterangan (satuan, periode, jumlah kasus, sumber), dan keadaan
  memuat / kosong / galat milik payload-nya sendiri. `lent` menyebut stasiun asal angka pinjaman.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { AnalysisVerification } from '../../api/types';
	import type { PanelStatus } from '../../state/panel';
	import { app } from '../../state/app.svelte';
	import { sectionStatus } from '../../util/analysis';
	import { num } from '../../util/format';
	import Panel from '../Panel.svelte';
	import Tanda from './Tanda.svelte';
	import type { Badge } from './cols';

	interface Props {
		id: string;
		no: number;
		title: string;
		status: PanelStatus;
		onretry: () => void;
		badge?: Badge | null;
		/** satuan · periode · n · sumber, satu baris */
		meta?: Array<string | null | false | undefined>;
		lent?: AnalysisVerification | null;
		skeleton?: string;
		children: Snippet;
	}
	let { id, no, title, status, onretry, badge = null, meta = [], lent = null, skeleton = '220px', children }: Props = $props();
	const facts = $derived(meta.filter((m): m is string => !!m));
	const ready = $derived(['ready', 'stale', 'degraded'].includes(status.state));
</script>

<div {id} class="bagian" data-bagian tabindex="-1">
	<Panel title="{no}. {title}" {id} status={sectionStatus(status)} {onretry} {skeleton} emptyText="Belum ada data untuk bagian ini.">
		{#snippet aside()}{#if badge && ready}<Tanda kind={badge} />{/if}{/snippet}
		{#if facts.length}<p class="meta tnum">{facts.join(' · ')}</p>{/if}
		{#if lent?.basis === 'borrowed'}
			<p class="lent">
				Diukur di stasiun {lent.measured_at.station_name} ({lent.measured_at.icao}), {num(lent.measured_at.distance_km, 0)} km dari {app.locationName(app.locationId)}. Ketepatan di {app.locationName(app.locationId)} sendiri belum pernah
				diukur.
			</p>
		{/if}
		<div class="isi">{@render children()}</div>
	</Panel>
</div>

<style>
	.bagian {
		min-width: 0;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
		scroll-margin-top: 8px;
	}
	.bagian:focus {
		outline: none;
	}
	.bagian :global(.panel) {
		padding: 10px 14px 14px;
	}
	.bagian :global(.panel > header) {
		margin-bottom: 4px;
	}
	.bagian :global(.panel > header h2) {
		font-size: 15px;
		color: var(--ink);
	}
	.meta {
		margin-bottom: 8px;
		font-size: 12px;
		color: var(--ink-2);
		text-wrap: pretty;
	}
	.lent {
		margin-bottom: 10px;
		padding: 6px 10px;
		border: 1px dashed var(--soga);
		border-radius: var(--radius);
		background: var(--soga-soft);
		color: var(--soga);
		font-size: 12.5px;
		font-weight: 600;
	}
	.isi {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 14px;
	}
	/* tata letak bersama isi bagian */
	.isi :global(.dua) {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr));
		gap: 14px 18px;
		align-items: start;
	}
	/* dua atau empat kolom, tidak pernah tiga dengan satu sisa */
	.isi :global(.empat) {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 14px 18px;
		align-items: start;
	}
	@media (min-width: 1700px) {
		.isi :global(.empat) {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.isi :global(.tiga) {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
		gap: 14px 18px;
		align-items: start;
	}
	.isi :global(.catatan) {
		max-width: 110ch;
		font-size: 12px;
		color: var(--ink-2);
		text-wrap: pretty;
	}
	.isi :global(.teks) {
		max-width: 100ch;
		font-size: 13px;
		text-wrap: pretty;
	}
	.isi :global(h3) {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 4px;
		font-size: 12.5px;
		font-weight: 650;
	}
	.isi :global(h3 small) {
		font-size: 11.5px;
		font-weight: 400;
		color: var(--ink-2);
	}
</style>
