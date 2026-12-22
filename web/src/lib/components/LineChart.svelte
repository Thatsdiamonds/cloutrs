<!--
  Pembungkus uPlot. Pustaka dimuat malas; grafik dibuat sekali lalu diperbarui di tempat:
  data baru -> setData, rentang waktu baru -> setScale. Dibuat ulang hanya bila susunan
  seri, tema, atau tingginya berubah. Satu sumbu y.

  Dipakai dua cara:
  - mandiri (halaman Riwayat): label sumbu waktu dan tooltip sendiri;
  - sebagai lajur timeline: `syncKey` menyamakan kursor antar-lajur, `lazy` menunda
    pembuatan sampai lajur terlihat, `onhover` melaporkan indeks waktu ke induk.
-->
<script lang="ts" module>
	export interface ChartSeries {
		id: string;
		label: string;
		/** nama variabel CSS, mis. '--s1' */
		color: string;
		values: Array<number | null>;
		width?: number;
		/** 'line' (bawaan), 'points' (titik saja), 'both' */
		mark?: 'line' | 'points' | 'both';
		hollow?: boolean;
		dash?: number[];
		stepped?: boolean;
		spanGaps?: boolean;
		/** digambar abu-abu tipis sebagai latar */
		muted?: boolean;
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import type uPlotType from 'uplot';
	import { AXIS_L, AXIS_R, tickLabel, timeSplits } from '../util/axis';
	import { num } from '../util/format';
	import { fmtDate, fmtDayClock, zoneLabel } from '../util/time';

	interface Props {
		times: number[];
		series: ChartSeries[];
		offsetS: number;
		unit: string;
		ariaLabel: string;
		height?: number;
		xMin?: number | null;
		xMax?: number | null;
		/** epoch detik garis "sekarang"; null = tidak ada */
		nowAt?: number | null;
		zeroBased?: boolean;
		yFixed?: [number, number] | null;
		digits?: 0 | 1 | 2;
		/** label sumbu waktu di bawah grafik */
		xLabels?: boolean;
		/** deret harian: label sumbu dan tooltip berupa tanggal, bukan jam */
		daily?: boolean;
		/** tooltip bawaan; lajur timeline memakai bacaan milik induknya */
		tip?: boolean;
		syncKey?: string | null;
		lazy?: boolean;
		/** fokus + panah keyboard ditangani di sini (false bila induk yang menangani) */
		keys?: boolean;
		onhover?: (index: number | null) => void;
	}
	let {
		times,
		series,
		offsetS,
		unit,
		ariaLabel,
		height = 230,
		xMin = null,
		xMax = null,
		nowAt = null,
		zeroBased = false,
		yFixed = null,
		digits = 1,
		xLabels = true,
		daily = false,
		tip = true,
		syncKey = null,
		lazy = false,
		keys = true,
		onhover
	}: Props = $props();

	let host = $state<HTMLDivElement | null>(null);
	let lib = $state.raw<typeof uPlotType | null>(null);
	let loadFailed = $state(false);
	let seen = $state(false);
	let hover = $state<number | null>(null);
	let tipLeft = $state(0);
	let themeTick = $state(0);
	let plot: uPlotType | null = null;
	let built = '';
	let lastSeries: ChartSeries[] | null = null;
	let lastTimes: number[] | null = null;
	let lastRange = '';
	// nilai terbaru untuk hook (hook dibuat sekali per grafik)
	let nowAtCurrent: number | null = null;
	let hoverCurrent: number | null = null;

	const structure = $derived(
		series.map((s) => `${s.id}:${s.color}:${s.mark ?? 'line'}:${s.muted ? 1 : 0}:${s.width ?? 2}:${s.stepped ? 1 : 0}`).join('|') + `#${xLabels}#${yFixed}#${zeroBased}`
	);
	const hasData = $derived(times.length > 1 && series.some((s) => s.values.some((v) => v !== null)));
	const range = $derived<[number, number]>([xMin ?? times[0] ?? 0, xMax ?? times[times.length - 1] ?? 1]);

	const readout = $derived(
		tip && hover !== null && hover < times.length
			? {
					time: daily ? fmtDate(times[hover], offsetS) : `${fmtDayClock(times[hover], offsetS)} ${zoneLabel(offsetS)}`,
					rows: series
						.filter((s) => !s.muted || s.values[hover as number] !== null)
						.map((s) => ({ id: s.id, label: s.label, color: s.color, v: s.values[hover as number] ?? null, muted: !!s.muted }))
				}
			: null
	);

	/** Memindahkan kursor ke indeks waktu (null = sembunyikan). Dipanggil induk untuk keyboard, sentuhan, dan lajur non-grafik. */
	export function cursorTo(index: number | null): void {
		if (!plot) return;
		if (index === null || index < 0 || index >= times.length) move(plot, -10, -10);
		else move(plot, plot.valToPos(times[index], 'x'), 8);
	}

	/** setCursor(opts, fireHook, publish): argumen ketiga ada di uPlot tetapi belum ada di tipenya; false = jangan siarkan ke grup sinkron. */
	function move(p: uPlotType, left: number, top: number): void {
		(p.setCursor as (o: { left: number; top: number }, fire?: boolean, pub?: boolean) => void)({ left, top }, true, false);
	}

	function css(name: string): string {
		return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
	}

	function build(u: typeof uPlotType) {
		if (!host) return;
		plot?.destroy();
		plot = null;
		const ink = css('--ink');
		const ink2 = css('--ink-2');
		const ink3 = css('--ink-3');
		const line = css('--line');
		const surface = css('--surface');
		const family = css('--font') || 'system-ui, sans-serif';
		const font = `12px ${family}`;

		const opts: uPlotType.Options = {
			width: Math.max(160, host.clientWidth),
			height,
			padding: [8, AXIS_R, xLabels ? 0 : 6, 0],
			legend: { show: false },
			cursor: {
				x: true,
				y: false,
				drag: { x: false, y: false, setScale: false },
				points: { size: 8, width: 2, stroke: surface },
				...(syncKey ? { sync: { key: syncKey, scales: ['x', null] as [string, null] } } : {})
			},
			scales: {
				x: { time: false, range: () => range },
				y: {
					range: (_u, min, max) => {
						if (yFixed) return yFixed;
						if (min === null || max === null || !Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
						if (zeroBased) return [0, Math.max(1, Math.ceil(max * 1.15))];
						const pad = Math.max(0.5, (max - min) * 0.12);
						return [Math.floor(min - pad), Math.ceil(max + pad)];
					}
				}
			},
			axes: [
				{
					stroke: ink2,
					font,
					size: xLabels ? 30 : 0,
					gap: 4,
					grid: { stroke: line, width: 1 },
					ticks: { show: xLabels, stroke: line, width: 1, size: 4 },
					splits: (_u, _i, min, max) => timeSplits(min, max, offsetS),
					values: (_u, splits) => (xLabels ? splits.map((t) => (daily ? fmtDate(t, offsetS, false) : tickLabel(t, offsetS))) : splits.map(() => ''))
				},
				{
					stroke: ink2,
					font,
					size: AXIS_L,
					gap: 6,
					space: 26,
					grid: { stroke: line, width: 1 },
					ticks: { show: false },
					values: (_u, splits) => splits.map((v) => num(v, Number.isInteger(v) ? 0 : 1))
				}
			],
			series: [
				{},
				...series.map((s): uPlotType.Series => {
					const color = s.muted ? ink3 : css(s.color) || ink;
					const mark = s.mark ?? 'line';
					return {
						label: s.label,
						stroke: color,
						width: mark === 'points' ? 0 : (s.width ?? 2),
						alpha: s.muted ? 0.55 : 1,
						dash: s.dash,
						spanGaps: s.spanGaps ?? false,
						paths: s.stepped ? u.paths.stepped?.({ align: -1 }) : undefined,
						points: mark === 'line' ? { show: false } : { show: true, size: 6, width: 1.5, stroke: color, fill: s.hollow ? surface : color }
					};
				})
			],
			hooks: {
				setCursor: [
					(up) => {
						const i = up.cursor.idx;
						const next = typeof i === 'number' && (up.cursor.left ?? -1) >= 0 ? i : null;
						if (tip) tipLeft = up.cursor.left ?? 0;
						if (next !== hoverCurrent) {
							hoverCurrent = next;
							if (tip) hover = next;
							onhover?.(next);
						}
					}
				],
				draw: [
					(up) => {
						if (nowAtCurrent === null) return;
						const x = Math.round(up.valToPos(nowAtCurrent, 'x', true));
						const { left, top, width: w, height: h } = up.bbox;
						if (x < left || x > left + w) return;
						const ctx = up.ctx;
						const dpr = devicePixelRatio || 1;
						ctx.save();
						ctx.fillStyle = ink;
						ctx.globalAlpha = 0.045;
						ctx.fillRect(left, top, x - left, h); // masa lalu
						ctx.globalAlpha = 1;
						ctx.strokeStyle = ink2;
						ctx.lineWidth = 1.5 * dpr;
						ctx.setLineDash([5 * dpr, 4 * dpr]);
						ctx.beginPath();
						ctx.moveTo(x, top);
						ctx.lineTo(x, top + h);
						ctx.stroke();
						if (xLabels) {
							ctx.setLineDash([]);
							ctx.fillStyle = ink2;
							ctx.font = `${11 * dpr}px ${family}`;
							ctx.textBaseline = 'top';
							const right = x + 5 * dpr + ctx.measureText('sekarang').width < left + w;
							ctx.textAlign = right ? 'left' : 'right';
							ctx.fillText('sekarang', x + (right ? 5 : -5) * dpr, top + 2);
						}
						ctx.restore();
					}
				]
			}
		};
		plot = new u(opts, [times, ...series.map((s) => s.values)] as uPlotType.AlignedData, host);
	}

	$effect(() => {
		const u = lib;
		const key = `${structure}#${themeTick}#${height}`;
		const s = series;
		const tm = times;
		const r = range;
		const now = nowAt;
		if (!u || !host || (lazy && !seen)) return;
		const nowChanged = now !== nowAtCurrent;
		nowAtCurrent = now;
		const rangeKey = `${r[0]}:${r[1]}`;
		if (!plot || built !== key) {
			build(u);
			built = key;
		} else if (s !== lastSeries || tm !== lastTimes) {
			plot.setData([tm, ...s.map((x) => x.values)] as uPlotType.AlignedData); // di tempat; skala ikut dihitung ulang
		} else if (rangeKey !== lastRange) {
			plot.setScale('x', { min: r[0], max: r[1] });
		} else if (nowChanged) {
			plot.redraw(false);
		}
		lastSeries = s;
		lastTimes = tm;
		lastRange = rangeKey;
	});

	onMount(() => {
		let alive = true;
		Promise.all([import('uplot'), import('uplot/dist/uPlot.min.css')])
			.then(([m]) => {
				if (alive) lib = m.default;
			})
			.catch((e) => {
				console.warn('[grafik] uPlot gagal dimuat', e);
				loadFailed = true;
			});

		let io: IntersectionObserver | null = null;
		if (lazy && host && 'IntersectionObserver' in window) {
			io = new IntersectionObserver(
				(entries) => {
					if (entries.some((e) => e.isIntersecting)) {
						seen = true;
						io?.disconnect();
					}
				},
				{ rootMargin: '240px 0px' }
			);
			io.observe(host);
		} else {
			seen = true;
		}

		let raf = 0;
		const ro = new ResizeObserver(() => {
			cancelAnimationFrame(raf);
			raf = requestAnimationFrame(() => {
				if (plot && host && host.clientWidth > 0 && Math.abs(plot.width - host.clientWidth) > 0.5) plot.setSize({ width: host.clientWidth, height });
			});
		});
		if (host) ro.observe(host);
		const dark = matchMedia('(prefers-color-scheme: dark)');
		const onScheme = () => themeTick++;
		dark.addEventListener('change', onScheme);
		return () => {
			alive = false;
			cancelAnimationFrame(raf);
			ro.disconnect();
			io?.disconnect();
			dark.removeEventListener('change', onScheme);
			plot?.destroy();
			plot = null;
		};
	});

	function onKey(e: KeyboardEvent) {
		if (!keys || !plot || times.length === 0) return;
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape') return;
		e.preventDefault();
		if (e.key === 'Escape') return cursorTo(null);
		let i = hoverCurrent ?? times.findIndex((t) => t >= (nowAt ?? range[0]));
		if (i < 0) i = 0;
		i = Math.min(times.length - 1, Math.max(0, i + (e.key === 'ArrowRight' ? 1 : -1)));
		while (i > 0 && times[i] > range[1]) i--;
		while (i < times.length - 1 && times[i] < range[0]) i++;
		cursorTo(i);
	}
</script>

<div class="chart" style:--h="{height}px">
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div class="host" bind:this={host} role="img" aria-label={ariaLabel} tabindex={keys ? 0 : undefined} onkeydown={onKey}></div>
	{#if loadFailed}
		<p class="msg">Grafik tidak bisa dimuat. Nilainya tetap tersedia di tabel.</p>
	{:else if !lib || (lazy && !seen)}
		<div class="skeleton cover" aria-hidden="true"></div>
	{:else if !hasData}
		<p class="msg">Tidak ada nilai untuk digambar pada rentang ini.</p>
	{/if}
	{#if readout}
		<div class={['tip', { flip: host ? tipLeft > host.clientWidth * 0.5 : false }]} style:left="{tipLeft + AXIS_L}px" role="status">
			<p class="tip-time">{readout.time}</p>
			{#each readout.rows as r (r.id)}
				<p class={['tip-row', { muted: r.muted }]}>
					<span class="key" style:background={r.muted ? 'var(--ink-3)' : `var(${r.color})`}></span>
					<strong class="tnum">{r.v === null ? '–' : num(r.v, digits)}</strong>
					<span class="tip-unit">{r.v === null ? '' : unit}</span>
					<span class="tip-label">{r.label}</span>
				</p>
			{/each}
		</div>
	{/if}
</div>

<style>
	.chart {
		position: relative;
		height: var(--h);
	}
	.host {
		height: var(--h);
	}
	.host:focus-visible {
		outline-offset: 4px;
	}
	.cover {
		position: absolute;
		inset: 4px 0;
	}
	.msg {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		padding: 0 24px;
		text-align: center;
		font-size: 12.5px;
		color: var(--ink-2);
		pointer-events: none;
	}
	.tip {
		position: absolute;
		top: 6px;
		z-index: 5;
		min-width: 150px;
		padding: 7px 10px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
		box-shadow: var(--shadow);
		font-size: 12.5px;
		pointer-events: none;
		transform: translateX(10px);
	}
	.tip.flip {
		transform: translateX(calc(-100% - 10px));
	}
	.tip-time {
		font-weight: 650;
		margin-bottom: 3px;
	}
	.tip-row {
		display: grid;
		grid-template-columns: 12px auto auto 1fr;
		align-items: baseline;
		gap: 5px;
		line-height: 1.5;
		white-space: nowrap;
	}
	.tip-row.muted {
		color: var(--ink-2);
	}
	.key {
		width: 12px;
		height: 2.5px;
		border-radius: 1px;
		align-self: center;
	}
	.tip-unit {
		color: var(--ink-2);
		font-size: 11.5px;
	}
	.tip-label {
		color: var(--ink-2);
		padding-left: 4px;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 150px;
	}
</style>
