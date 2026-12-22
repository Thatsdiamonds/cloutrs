<!--
  Satu baris pada lajur DOM timeline: nama di talang kiri (selebar sumbu y grafik, supaya bidang
  gambarnya sejajar dengan lajur kanvas), lalu bidang gambar dengan penanda waktu bersama.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { TimeMarks as Marks } from '../util/axis';
	import SeriesSwatch from './SeriesSwatch.svelte';
	import TimeMarks from './TimeMarks.svelte';

	interface Props {
		/** teks talang; harus muat dalam 60 px */
		label: string;
		/** nama lengkap, tampil sebagai tooltip */
		title?: string;
		/** sumber yang diwakili baris ini; tanpa ini talang hanya berisi teks */
		source?: { id: string; role: string } | null;
		marks: Marks;
		/** tinggi bidang gambar, px */
		height?: number;
		/** diredupkan karena sumber lain sedang disorot */
		dim?: boolean;
		/** baris utama lajur: teks talang lebih tegas */
		lead?: boolean;
		children: Snippet;
	}
	let { label, title, source = null, marks, height = 18, dim = false, lead = false, children }: Props = $props();
</script>

<div class={['row', { dim }]}>
	<span class={['label', { lead }]} title={title ?? label}>
		{#if source}<SeriesSwatch id={source.id} role={source.role} small />{/if}<span class="text">{label}</span>
	</span>
	<div class="track" data-track style:height="{height}px">
		{@render children()}
		<TimeMarks {marks} />
	</div>
</div>

<style>
	.row {
		display: flex;
		align-items: center;
		padding-right: var(--ax-r);
		transition: opacity var(--dur-1) var(--ease-out);
	}
	.row.dim {
		opacity: 0.25;
	}
	.label {
		flex: none;
		display: flex;
		align-items: center;
		gap: 4px;
		width: var(--ax-l);
		padding-right: 5px;
		font-size: 11px;
		font-stretch: 75%;
		line-height: 1.1;
		color: var(--ink-2);
		white-space: nowrap;
	}
	.label.lead {
		color: var(--ink);
		font-weight: 650;
	}
	.text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.track {
		position: relative;
		flex: 1;
		min-width: 0;
		overflow: hidden;
	}
</style>
