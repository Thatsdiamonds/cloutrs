<!--
  Grafik deret waktu dengan kursor bersama: menunjuk satu grafik menampilkan jam yang sama di semua
  grafik, tabel jam, dan bacaan angka di kanannya. Klik mengunci jam itu (ikut di URL sebagai `t`).
-->
<script lang="ts">
	import { app } from '../../state/app.svelte';
	import { AXIS_L, AXIS_R, framePos, nearestIndex, PLOT_PAD_B, PLOT_PAD_T, type TimeMarks as Marks } from '../../util/axis';
	import { num } from '../../util/format';
	import { fmtDayClock } from '../../util/time';
	import LineChart, { type ChartBand, type ChartSeries } from '../LineChart.svelte';
	import TimeMarks from '../TimeMarks.svelte';
	import Tanda from './Tanda.svelte';
	import type { Badge } from './cols';
	import { view } from './view.svelte';

	interface Props {
		title: string;
		unit: string;
		badge?: Badge | null;
		times: number[];
		series: ChartSeries[];
		band?: ChartBand | null;
		digits?: 0 | 1 | 2;
		height?: number;
		zeroBased?: boolean;
		yRange?: readonly [number, number] | null;
		xLabels?: boolean;
		/** awal parameter dua hari sebelumnya */
		boundary?: number | null;
		/** garis mendatar bernilai tetap, dengan nama */
		levels?: Array<{ v: number; label: string }>;
		note?: string;
		/** tambahan di kanan judul */
		aside?: import('svelte').Snippet;
	}
	let { title, unit, badge = null, times, series, band = null, digits = 1, height = 120, zeroBased = false, yRange = null, xLabels = false, boundary = null, levels = [], note, aside }: Props = $props();

	const min = $derived(times[0] ?? 0);
	const max = $derived(times[times.length - 1] ?? 1);
	const frame = $derived({ min, max, span: Math.max(1, max - min) });
	const nowAt = $derived(times.length ? times[app.nowIndexOn(times)] : null);
	const lockT = $derived(app.cursorT !== null && app.cursorT >= min && app.cursorT <= max ? app.cursorT : null);
	const readT = $derived(view.hoverT !== null && view.hoverT >= min && view.hoverT <= max ? view.hoverT : (lockT ?? nowAt));
	const i = $derived(readT === null ? -1 : nearestIndex(times, readT));
	const marks = $derived<Marks>({ frame, nowAt, hoverT: view.hoverT, lockT, thin: [] });
	const bottom = $derived(xLabels ? 30 : PLOT_PAD_B);

	function timeAt(e: PointerEvent | MouseEvent): number | null {
		const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const x = (e.clientX - box.left - AXIS_L) / (box.width - AXIS_L - AXIS_R);
		return times.length ? times[nearestIndex(times, min + Math.min(1, Math.max(0, x)) * frame.span)] : null;
	}
	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') view.hoverT = null;
		else if (e.key === 'Enter') app.selectTime(readT);
		else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') view.hoverT = times[Math.min(times.length - 1, Math.max(0, i + (e.key === 'ArrowRight' ? 1 : -1)))] ?? null;
		else return;
		e.preventDefault();
	}
</script>

<div class="sync">
	<div class="kiri">
		<h3>{title} <small>{unit}</small>{#if badge}<Tanda kind={badge} />{/if}{@render aside?.()}</h3>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
		<div
			class="area"
			role="group"
			tabindex="0"
			aria-label="{title}. Panah kiri dan kanan membaca jam lain, Enter mengunci."
			data-keyzone="panel"
			onpointermove={(e) => (view.hoverT = timeAt(e))}
			onpointerleave={() => (view.hoverT = null)}
			onclick={(e) => {
				const t = timeAt(e);
				app.selectTime(t === app.cursorT ? null : t);
			}}
			onkeydown={onKey}
			onblur={() => (view.hoverT = null)}
		>
			<LineChart {times} {series} offsetS={app.offsetS} {unit} {height} {band} {digits} {zeroBased} {yRange} {xLabels} lazy cursorAt={readT} ariaLabel="{title}, {unit}" />
			<div class="plot" style:inset="{PLOT_PAD_T}px {AXIS_R}px {bottom}px {AXIS_L}px">
				<TimeMarks {marks} />
				{#if boundary !== null && boundary > min && boundary < max}<i class="batas" style:left="{framePos(frame, boundary)}%"></i>{/if}
				{#if yRange}{#each levels as l (l.label)}<i class="level" style:bottom="{((l.v - yRange[0]) / (yRange[1] - yRange[0])) * 100}%"><span>{l.label}</span></i>{/each}{/if}
			</div>
		</div>
		{#if note}<p class="catatan">{note}</p>{/if}
	</div>
	<div class="baca tnum" aria-live="off">
		<p>{readT === null ? '–' : `${fmtDayClock(times[i], app.offsetS)}`}</p>
		<ul>
			{#each series as s (s.id)}
				<li><i style:background="var({s.color})" class={{ ring: s.hollow }} style:--c="var({s.color})"></i><span>{s.label}</span><b>{num(s.values[i] ?? null, digits)}</b></li>
			{/each}
			{#if band}<li class="pita"><i class="band"></i><span>Pita</span><b>{num(band.lo[i] ?? null, digits)}–{num(band.hi[i] ?? null, digits)}</b></li>{/if}
		</ul>
	</div>
</div>

<style>
	.sync {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 250px;
		gap: 0 10px;
		align-items: start;
	}
	.area {
		position: relative;
		cursor: crosshair;
	}
	.plot {
		position: absolute;
		pointer-events: none;
	}
	.batas {
		position: absolute;
		top: 0;
		bottom: 0;
		border-left: 1px dotted var(--soga);
	}
	.level {
		position: absolute;
		left: 0;
		right: 0;
		border-top: 1px dashed var(--ink-3);
		font-style: normal;
		font-size: 10.5px;
		color: var(--ink-2);
	}
	.level span {
		position: absolute;
		right: 2px;
		bottom: 0;
	}
	.baca {
		padding: 2px 0 0 10px;
		border-left: 1px solid var(--line);
		font-size: 11.5px;
	}
	.baca p {
		margin-bottom: 2px;
		font-weight: 650;
	}
	.baca ul {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.baca li {
		display: flex;
		align-items: center;
		gap: 5px;
		min-width: 0;
		line-height: 1.5;
	}
	.baca li.pita {
		grid-column: 1 / -1;
	}
	.baca li span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--ink-2);
	}
	.baca li b {
		margin-left: auto;
		font-weight: 600;
	}
	.baca i {
		flex: none;
		width: 7px;
		height: 7px;
		border-radius: 2px;
	}
	.baca i.ring {
		border-radius: 50%;
		border: 2px solid var(--c);
		background: var(--surface) !important;
	}
	.baca i.band {
		background: var(--ink-2);
		opacity: 0.25;
	}
</style>
