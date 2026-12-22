<!--
  Tutupan awan sebagai pita panas pada sumbu waktu timeline: satu baris per sumber, satu kotak per
  blok 3 jam, abu-abu makin pekat makin tertutup. Di musim hujan tutupan awan menempel di 100%,
  sehingga garis saling menimpa; di sini kesepakatan terbaca sebagai lajur tegak yang sewarna dan
  jam yang lebih cerah langsung terlihat.
-->
<script lang="ts" module>
	import type { N } from '../api/types';

	export interface HeatRow {
		id: string;
		role: string;
		/** nama pendek untuk talang */
		short: string;
		label: string;
		/** rata-rata per blok, % */
		means: N[];
	}
</script>

<script lang="ts">
	import { frameCells, type FrameCell, type TimeMarks } from '../util/axis';
	import { BLOCK_S, CLOUD_CLASSES, cloudClass } from '../util/series';
	import LaneRow from './LaneRow.svelte';

	interface Props {
		rows: HeatRow[];
		/** awal tiap blok 3 jam, epoch detik */
		blockStarts: readonly number[];
		marks: TimeMarks;
		/** lebar bidang gambar, px */
		trackPx: number;
		/** blok yang sedang dibaca kursor; -1 = tidak ada */
		readBlock: number;
		focusId: string | null;
		primary: boolean;
	}
	let { rows, blockStarts, marks, trackPx, readBlock, focusId, primary }: Props = $props();

	const blocks = $derived(frameCells(marks.frame, blockStarts, BLOCK_S));
	const cellPx = (b: FrameCell): number => (trackPx * b.width) / 100;
	const focused = $derived(focusId !== null && rows.some((r) => r.id === focusId));
</script>

<div class="strip">
	{#each rows as r (r.id)}
		{const lead = $derived(r.role === 'blend')}
		<LaneRow label={r.short} title={r.label} source={r} {marks} height={lead ? (primary ? 24 : 20) : 15} dim={focused && focusId !== r.id} {lead}>
			{#each blocks as b (b.j)}
				{const v = $derived(r.means[b.j] ?? null)}
				{const k = $derived(cloudClass(v))}
				<i class={['cell', 'tnum', `c${k}`, { none: k < 0, read: b.j === readBlock }]} style:left="{b.left}%" style:width="calc({b.width}% - 1px)"
					>{lead && v !== null && cellPx(b) >= 22 ? Math.round(v) : ''}</i
				>
			{/each}
		</LaneRow>
	{/each}
	<p class="key">
		<span>cerah</span>
		{#each CLOUD_CLASSES as k (k)}<i class="kc c{k}"></i>{/each}
		<span>tertutup awan</span>
		<span class="sep">tiap kotak: rata-rata 3 jam, tiap warna 20%</span>
		<span><i class="kc none"></i>tidak ada data</span>
	</p>
</div>

<style>
	.strip {
		display: grid;
		gap: 2px;
		margin-top: 4px;
	}
	.cell,
	.kc {
		border-radius: 1px;
		font-style: normal;
	}
	.cell {
		position: absolute;
		top: 0;
		bottom: 0;
		overflow: hidden;
		display: grid;
		place-items: center;
		font-size: 10.5px;
		font-weight: 650;
		font-stretch: 80%;
		color: var(--ink);
	}
	/* abu-abu berurutan: campuran tinta ke permukaan, jadi di tema gelap awan tebal = lebih terang */
	.c0 {
		background: color-mix(in srgb, var(--ink-2) 6%, var(--surface));
	}
	.c1 {
		background: color-mix(in srgb, var(--ink-2) 24%, var(--surface));
	}
	.c2 {
		background: color-mix(in srgb, var(--ink-2) 44%, var(--surface));
	}
	.c3 {
		background: color-mix(in srgb, var(--ink-2) 68%, var(--surface));
		color: var(--surface);
	}
	.c4 {
		background: color-mix(in srgb, var(--ink-2) 96%, var(--surface));
		color: var(--surface);
	}
	.none {
		background: repeating-linear-gradient(135deg, transparent 0 3px, var(--line) 3px 4px);
	}
	.cell.read {
		box-shadow: inset 0 0 0 1.5px var(--nila);
	}
	.key {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 4px;
		margin-top: 4px;
		padding-left: var(--ax-l);
		font-size: 11.5px;
		color: var(--ink-2);
	}
	.key span {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}
	.key .sep {
		margin-inline: 8px;
	}
	.kc {
		display: inline-block;
		width: 14px;
		height: 11px;
		outline: 1px solid var(--line);
		outline-offset: -1px;
	}
</style>
