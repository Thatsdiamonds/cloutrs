<!--
  Grafik SVG untuk sumbu yang bukan waktu (jam dalam sehari, blok, kelompok peluang) atau sumbu angka.
  Satu sumbu y. Penunjuk menampilkan semua nilai pada posisi x terdekat; angkanya juga ada di tabel.
-->
<script lang="ts" module>
	import type { N } from '../../api/types';

	export interface XYSeries {
		id: string;
		label: string;
		color: string;
		values: ReadonlyArray<N>;
		mark?: 'line' | 'dots' | 'bars';
		width?: number;
		dash?: string;
		hollow?: boolean;
		/** jari-jari titik per nilai, px */
		radii?: readonly number[];
		/** batas selang per nilai */
		lo?: ReadonlyArray<N>;
		hi?: ReadonlyArray<N>;
	}
</script>

<script lang="ts">
	import { niceTicks } from '../../util/analysis';
	import { tickDigits } from '../../util/axis';
	import { num } from '../../util/format';

	interface Props {
		title: string;
		unit?: string;
		/** nama tiap posisi x */
		labels: readonly string[];
		/** posisi x berupa angka 0..1 (diagram keandalan); bila tidak ada, x = kategori berjarak sama */
		xs?: readonly number[] | null;
		series: XYSeries[];
		height?: number;
		digits?: 0 | 1 | 2 | 3;
		zeroBased?: boolean;
		yRange?: readonly [number, number] | null;
		/** garis y = x */
		diagonal?: boolean;
		percent?: boolean;
		xTitle?: string;
		yTitle?: string;
		/** baris tambahan pada bacaan, mis. jumlah kasus */
		extra?: (i: number) => string;
	}
	let { title, unit = '', labels, xs = null, series, height = 180, digits = 1, zeroBased = false, yRange = null, diagonal = false, percent = false, xTitle, yTitle, extra }: Props = $props();

	const L = 42;
	const R = 18;
	const T = 12;
	const B = $derived(xTitle ? 34 : 20);
	let width = $state(400);
	let at = $state<number | null>(null);

	const n = $derived(labels.length);
	const plotW = $derived(Math.max(50, width - L - R));
	const plotH = $derived(height - T - B);
	const ticks = $derived.by(() => {
		if (yRange) return niceTicks(yRange[0], yRange[1], 5).filter((t) => t >= yRange[0] - 1e-9 && t <= yRange[1] + 1e-9);
		let lo = Infinity;
		let hi = -Infinity;
		for (const s of series) for (const set of [s.values, s.lo ?? [], s.hi ?? []]) for (const v of set) if (v !== null) ((lo = Math.min(lo, v)), (hi = Math.max(hi, v)));
		if (lo > hi) return [0, 1];
		if (zeroBased || series.some((s) => s.mark === 'bars')) lo = Math.min(0, lo);
		return niceTicks(lo, hi, 4);
	});
	const y0 = $derived(yRange?.[0] ?? ticks[0]);
	const y1 = $derived(yRange?.[1] ?? ticks[ticks.length - 1]);
	const x = (i: number): number => L + (xs ? xs[i] : (i + 0.5) / n) * plotW;
	const y = (v: number): number => T + (1 - (v - y0) / (y1 - y0)) * plotH;
	const show = (v: N): string => (v === null ? '–' : percent ? `${Math.round(v * 100)}%` : num(v, digits));
	const every = $derived(xs ? 1 : Math.max(1, Math.ceil((n * 38) / plotW)));
	const xTicks = $derived(xs ? [0, 0.2, 0.4, 0.6, 0.8, 1] : []);
	const hasData = $derived(series.some((s) => s.values.some((v) => v !== null)));
	const nBars = $derived(series.filter((s) => s.mark === 'bars').length);

	function path(s: XYSeries): string {
		let d = '';
		let pen = false;
		s.values.forEach((v, i) => {
			if (v === null) return void (pen = false);
			d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
			pen = true;
		});
		return d;
	}
	/** batang dengan ujung data membulat, bertumpu pada nol */
	function bar(s: XYSeries, v: number, i: number): string {
		const slot = plotW / n;
		const w = Math.min(24, (slot - 2) / nBars - 1);
		const k = series.filter((q) => q.mark === 'bars').indexOf(s);
		const x0 = x(i) - (nBars * (w + 1)) / 2 + k * (w + 1);
		const base = y(Math.max(y0, Math.min(y1, 0)));
		const top = y(v);
		const r = Math.min(3, w / 2, Math.abs(base - top));
		return top <= base ? `M${x0} ${base}V${top + r}Q${x0} ${top} ${x0 + r} ${top}H${x0 + w - r}Q${x0 + w} ${top} ${x0 + w} ${top + r}V${base}Z` : `M${x0} ${base}V${top - r}Q${x0} ${top} ${x0 + r} ${top}H${x0 + w - r}Q${x0 + w} ${top} ${x0 + w} ${top - r}V${base}Z`;
	}
	function onMove(e: PointerEvent) {
		const box = (e.currentTarget as SVGElement).getBoundingClientRect();
		const px = e.clientX - box.left;
		let best = 0;
		for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
		at = n ? best : null;
	}
	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape') at = null;
		else if (e.key === 'ArrowRight') at = Math.min(n - 1, (at ?? -1) + 1);
		else if (e.key === 'ArrowLeft') at = Math.max(0, (at ?? n) - 1);
		else return;
		e.preventDefault();
	}
</script>

<div class="xy" bind:clientWidth={width}>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<svg {width} {height} role="img" aria-label={title} tabindex="0" onpointermove={onMove} onpointerleave={() => (at = null)} onkeydown={onKey} onblur={() => (at = null)}>
		{#each ticks as t (t)}
			<line x1={L} x2={width - R} y1={y(t)} y2={y(t)} class={['grid', { zero: t === 0 && y0 < 0 }]} />
			<text x={L - 6} y={y(t) + 4} text-anchor="end">{percent ? `${Math.round(t * 100)}%` : num(t, tickDigits(ticks))}</text>
		{/each}
		{#each xTicks as t (t)}<line x1={L + t * plotW} x2={L + t * plotW} y1={T} y2={T + plotH} class="grid" /><text x={L + t * plotW} y={T + plotH + 14} text-anchor="middle">{Math.round(t * 100)}%</text>{/each}
		{#if !xs}{#each labels as l, i (i)}{#if i % every === 0}<text x={x(i)} y={T + plotH + 14} text-anchor="middle">{l}</text>{/if}{/each}{/if}
		{#if xTitle}<text x={L + plotW / 2} y={height - 3} text-anchor="middle">{xTitle}</text>{/if}
		{#if diagonal}<line x1={L} y1={y(0)} x2={L + plotW} y2={y(1)} class="diag" />{/if}
		{#if at !== null}<line x1={x(at)} x2={x(at)} y1={T} y2={T + plotH} class="cur" />{/if}
		{#each series as s (s.id)}
			{#if s.mark === 'bars'}
				{#each s.values as v, i (i)}{#if v !== null && v !== 0}<path d={bar(s, v, i)} fill="var({s.color})" opacity={at === null || at === i ? 1 : 0.55} />{/if}{/each}
			{:else}
				{#if s.lo && s.hi}{#each s.values as v, i (i)}{#if v !== null && s.lo[i] !== null && s.hi[i] !== null}<line x1={x(i)} x2={x(i)} y1={y(s.lo[i] as number)} y2={y(s.hi[i] as number)} stroke="var({s.color})" stroke-width="1.5" />{/if}{/each}{/if}
				{#if s.mark !== 'dots'}<path d={path(s)} fill="none" stroke="var({s.color})" stroke-width={s.width ?? 1.5} stroke-dasharray={s.dash} stroke-linejoin="round" />{/if}
				{#each s.values as v, i (i)}
					{#if v !== null && (s.mark === 'dots' || at === i)}<circle cx={x(i)} cy={y(v)} r={s.radii?.[i] ?? 4} fill={s.hollow ? 'var(--surface)' : `var(${s.color})`} stroke={s.hollow ? `var(${s.color})` : 'var(--surface)'} stroke-width={s.hollow ? 2 : 1.5} />{/if}
				{/each}
			{/if}
		{/each}
	</svg>
	{#if yTitle}<p class="ytitle">{yTitle}</p>{/if}
	{#if !hasData}<p class="none">Tidak ada nilai untuk digambar.</p>{/if}
	{#if at !== null && hasData}
		<div class={['tip', 'tnum', { flip: x(at) > width / 2 }]} style:left="{x(at)}px" role="status">
			<p>{labels[at]}</p>
			{#each series as s (s.id)}
				<div><i style:background="var({s.color})"></i><b>{show(s.values[at] ?? null)}</b>{#if s.lo && s.hi && s.lo[at] !== null}<span>({show(s.lo[at])}–{show(s.hi[at])})</span>{/if}{#if unit}<span>{unit}</span>{/if}<span>{s.label}</span></div>
			{/each}
			{#if extra}<div class="ex">{extra(at)}</div>{/if}
		</div>
	{/if}
</div>

<style>
	.xy {
		position: relative;
		min-width: 0;
	}
	svg {
		display: block;
		max-width: 100%;
	}
	text {
		font-size: 11px;
		fill: var(--ink-2);
		font-variant-numeric: tabular-nums;
	}
	.grid {
		stroke: var(--line);
	}
	.grid.zero {
		stroke: var(--ink-2);
	}
	.diag {
		stroke: var(--ink-3);
		stroke-dasharray: 4 3;
	}
	.cur {
		stroke: var(--nila);
	}
	.ytitle {
		font-size: 11px;
		color: var(--ink-2);
	}
	.none {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.tip {
		position: absolute;
		top: 4px;
		z-index: 3;
		padding: 5px 9px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
		box-shadow: var(--shadow);
		font-size: 12px;
		white-space: nowrap;
		pointer-events: none;
		transform: translateX(10px);
	}
	.tip.flip {
		transform: translateX(calc(-100% - 10px));
	}
	.tip p {
		font-weight: 650;
	}
	.tip div {
		display: flex;
		align-items: center;
		gap: 5px;
	}
	.tip span,
	.tip .ex {
		color: var(--ink-2);
	}
	.tip i {
		width: 9px;
		height: 3px;
	}
</style>
