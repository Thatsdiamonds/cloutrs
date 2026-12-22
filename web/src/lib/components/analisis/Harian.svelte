<!-- Grafik deret harian (atau jam lampau) yang berdiri sendiri: sumbu dan bacaannya tidak ikut kursor bersama. -->
<script lang="ts">
	import { app } from '../../state/app.svelte';
	import { noonOf } from '../../util/analysis';
	import { AXIS_L, AXIS_R } from '../../util/axis';
	import { fmtDayMonth } from '../../util/time';
	import LineChart, { type ChartSeries } from '../LineChart.svelte';

	interface Props {
		title: string;
		sub?: string;
		dates: readonly string[];
		series: ChartSeries[];
		unit?: string;
		digits?: 0 | 1 | 2 | 3;
		height?: number;
		zeroBased?: boolean;
		yRange?: readonly [number, number] | null;
	}
	let { title, sub, dates, series, unit = '', digits = 1, height = 170, zeroBased = false, yRange = null }: Props = $props();
	const times = $derived(dates.map((x) => noonOf(x, app.offsetS)));
	const ticks = $derived.by(() => {
		const n = times.length;
		if (n < 2) return [];
		const step = Math.max(1, Math.ceil(n / 7));
		const span = times[n - 1] - times[0];
		return times.flatMap((t, i) => (i % step === 0 ? [{ t, left: ((t - times[0]) / span) * 100, label: fmtDayMonth(t, app.offsetS) }] : []));
	});
</script>

<div class="h">
	<h3>{title} {#if sub}<small>{sub}</small>{/if}</h3>
	{#if times.length > 1}
		<LineChart {times} {series} offsetS={app.offsetS} {unit} {height} {digits} {zeroBased} {yRange} daily lazy xLabels={false} ariaLabel={title} />
		<div class="dates tnum" style:margin-left="{AXIS_L}px" style:margin-right="{AXIS_R}px" aria-hidden="true">{#each ticks as k (k.t)}<span style:left="{k.left}%">{k.label}</span>{/each}</div>
	{:else}
		<p class="catatan">Belum cukup hari untuk menggambar grafik.</p>
	{/if}
</div>

<style>
	.h {
		min-width: 0;
	}
	.dates {
		position: relative;
		height: 16px;
		font-size: 11px;
		color: var(--ink-2);
	}
	.dates span {
		position: absolute;
		transform: translateX(-50%);
		white-space: nowrap;
	}
</style>
