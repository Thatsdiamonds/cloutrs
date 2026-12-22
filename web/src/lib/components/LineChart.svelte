<!--
  Pembungkus uPlot. Pustaka dimuat malas; grafik dibuat sekali lalu diperbarui di tempat:
  data baru -> setData, rentang waktu baru -> setScale, tinggi baru -> setSize. Dibuat ulang
  hanya bila susunan seri atau tema berubah. Satu sumbu y.

  Dipakai dua cara:
  - mandiri (halaman Riwayat): label sumbu waktu, kursor, tooltip, dan papan ketik sendiri;
  - terkendali (`cursorAt` diberikan, lajur timeline): penunjuk dan garis kursor milik induk,
    grafik hanya menaruh titik baca pada jam itu. `lazy` menunda pembuatan sampai terlihat.
-->
<script lang="ts" module>
	export interface ChartSeries {
		id: string;
		label: string;
		/** nama variabel CSS, mis. '--s1' */
		color: string;
		values: Array<number | null>;
		width?: number;
		/** 'line' (bawaan), 'points' (titik saja), 'both', 'bars' (batang; tiap batang menutup selang sebelum cap waktunya) */
		mark?: 'line' | 'points' | 'both' | 'bars';
		/** opasitas dasar 0..1 */
		alpha?: number;
		hollow?: boolean;
		dash?: number[];
		stepped?: boolean;
		spanGaps?: boolean;
		/** digambar abu-abu tipis sebagai latar */
		muted?: boolean;
	}

	/** Pita rendah–tinggi di belakang semua seri. */
	export interface ChartBand {
		lo: ReadonlyArray<number | null>;
		hi: ReadonlyArray<number | null>;
		/** bertangga: nilai tiap cap waktu berlaku untuk selang sebelumnya */
		stepped?: boolean;
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import type uPlotType from 'uplot';
	import { AXIS_L, AXIS_R, PLOT_PAD_B, PLOT_PAD_T, nearestIndex, tickDigits, tickLabel, timeSplits } from '../util/axis';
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
		/** batas tetap sumbu y; menggantikan batas yang dihitung dari data */
		yRange?: readonly [number, number] | null;
		band?: ChartBand | null;
		digits?: 0 | 1 | 2 | 3;
		/** label sumbu waktu di bawah grafik */
		xLabels?: boolean;
		/** deret harian: label sumbu dan tooltip berupa tanggal, bukan jam */
		daily?: boolean;
		lazy?: boolean;
		/** waktu yang dibaca menurut induk (epoch detik; null = tidak ada). Bila diberikan, grafik tidak menanggapi penunjuk maupun papan ketik. */
		cursorAt?: number | null;
		/** id seri yang disorot; seri lain diredupkan */
		focusId?: string | null;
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
		yRange = null,
		band = null,
		digits = 1,
		xLabels = true,
		daily = false,
		lazy = false,
		cursorAt = undefined,
		focusId = null
	}: Props = $props();

	const controlled = $derived(cursorAt !== undefined);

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
	let bandCurrent: ChartBand | null = null;
	let lastFocus: string | null = null;

	const structure = $derived(
		series.map((s) => `${s.id}:${s.color}:${s.mark ?? 'line'}:${s.muted ? 1 : 0}:${s.width ?? 2}:${s.alpha ?? 1}:${s.stepped ? 1 : 0}`).join('|') + `#${xLabels}#${zeroBased}#${controlled}#${yRange?.join(',') ?? ''}`
	);
	const hasData = $derived(times.length > 1 && series.some((s) => s.values.some((v) => v !== null)));
	const range = $derived<[number, number]>([xMin ?? times[0] ?? 0, xMax ?? times[times.length - 1] ?? 1]);

	const readout = $derived(
		hover !== null && hover < times.length
			? {
					time: daily ? fmtDate(times[hover], offsetS) : `${fmtDayClock(times[hover], offsetS)} ${zoneLabel(offsetS)}`,
					rows: series
						.filter((s) => !s.muted || s.values[hover as number] !== null)
						.map((s) => ({ id: s.id, label: s.label, color: s.color, v: s.values[hover as number] ?? null, muted: !!s.muted }))
				}
			: null
	);

	/** Memindahkan kursor ke indeks waktu (null = sembunyikan). */
	function cursorTo(index: number | null): void {
		if (!plot) return;
		if (index === null || index < 0 || index >= times.length) plot.setCursor({ left: -10, top: -10 });
		else plot.setCursor({ left: plot.valToPos(times[index], 'x'), top: PLOT_PAD_T });
	}

	/** Titik baca pada waktu milik induk; di luar jendela tampil tidak ada titik. */
	function placeCursor(t: number | null): void {
		cursorTo(t === null || t < range[0] || t > range[1] ? null : nearestIndex(times, t));
	}

	const baseAlpha = (s: ChartSeries): number => (s.muted ? 0.55 : (s.alpha ?? 1));

	/** Seri yang disorot tampil penuh dan sedikit lebih tebal; seri lain tinggal seperlima. */
	function applyFocus(p: uPlotType): void {
		const on = focusId !== null && series.some((s) => s.id === focusId);
		series.forEach((s, i) => {
			const o = p.series[i + 1];
			if (!o) return;
			const hit = on && s.id === focusId;
			o.alpha = on ? (hit ? 1 : 0.2) : baseAlpha(s);
			if (s.mark === undefined || s.mark === 'line') o.width = (s.width ?? 2) + (hit ? 0.75 : 0);
		});
	}

	/** Nilai terendah dan tertinggi pita di dalam jendela waktu, supaya sumbu y memuatnya. */
	function bandExtent(): [number, number] | null {
		const b = bandCurrent;
		if (!b) return null;
		let lo = Infinity;
		let hi = -Infinity;
		for (let i = 0; i < times.length; i++) {
			if (times[i] < range[0] || times[i] > range[1]) continue;
			const l = b.lo[i] ?? null;
			const h = b.hi[i] ?? null;
			if (l !== null && l < lo) lo = l;
			if (h !== null && h > hi) hi = h;
		}
		return lo <= hi ? [lo, hi] : null;
	}

	function drawBand(up: uPlotType, fill: string): void {
		const b = bandCurrent;
		if (!b) return;
		const { left, top, width: w, height: h } = up.bbox;
		const ctx = up.ctx;
		const x = (t: number): number => up.valToPos(t, 'x', true);
		const y = (v: number): number => up.valToPos(v, 'y', true);
		ctx.save();
		ctx.beginPath();
		ctx.rect(left, top, w, h);
		ctx.clip();
		ctx.fillStyle = fill;
		ctx.globalAlpha = 0.22;
		ctx.beginPath();
		let i = 0;
		while (i < times.length) {
			if ((b.lo[i] ?? null) === null || (b.hi[i] ?? null) === null) {
				i++;
				continue;
			}
			let j = i;
			while (j + 1 < times.length && (b.lo[j + 1] ?? null) !== null && (b.hi[j + 1] ?? null) !== null) j++;
			// [i, j] = satu rentang tanpa jeda
			if (b.stepped) {
				for (let k = Math.max(1, i); k <= j; k++) {
					const x0 = x(times[k - 1]);
					const y1 = y(b.hi[k] as number);
					ctx.rect(x0, y1, x(times[k]) - x0, y(b.lo[k] as number) - y1);
				}
			} else {
				ctx.moveTo(x(times[i]), y(b.hi[i] as number));
				for (let k = i + 1; k <= j; k++) ctx.lineTo(x(times[k]), y(b.hi[k] as number));
				for (let k = j; k >= i; k--) ctx.lineTo(x(times[k]), y(b.lo[k] as number));
				ctx.closePath();
			}
			i = j + 1;
		}
		ctx.fill();
		ctx.restore();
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
			padding: [PLOT_PAD_T, AXIS_R, xLabels ? 0 : PLOT_PAD_B, 0],
			legend: { show: false },
			cursor: {
				x: !controlled, // terkendali: garisnya digambar induk, sama untuk semua lajur
				y: false,
				drag: { x: false, y: false, setScale: false },
				points: { size: 8, width: 2, stroke: surface },
				// menyentak ke jam data: garis kursor selalu berada di jam yang angkanya dibaca
				move: (up, left, top) => {
					const t = left < 0 ? undefined : up.data[0][up.posToIdx(left)];
					return [t === undefined ? left : up.valToPos(t, 'x'), top];
				}
			},
			scales: {
				x: { time: false, range: () => range },
				y: {
					range: (_u, dataMin, dataMax) => {
						if (yRange) return [yRange[0], yRange[1]];
						const b = bandExtent();
						const min = b ? Math.min(dataMin ?? b[0], b[0]) : dataMin;
						const max = b ? Math.max(dataMax ?? b[1], b[1]) : dataMax;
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
					values: (_u, splits) => splits.map((v) => num(v, tickDigits(splits)))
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
						width: mark === 'points' || mark === 'bars' ? 0 : (s.width ?? 2),
						fill: mark === 'bars' ? color : undefined,
						alpha: baseAlpha(s),
						dash: s.dash,
						spanGaps: s.spanGaps ?? false,
						paths: mark === 'bars' ? u.paths.bars?.({ size: [0.86, 40], align: -1 }) : s.stepped ? u.paths.stepped?.({ align: -1 }) : undefined,
						points: mark === 'line' || mark === 'bars' ? { show: false } : { show: true, size: 6, width: 1.5, stroke: color, fill: s.hollow ? surface : color }
					};
				})
			],
			hooks: {
				drawAxes: [(up) => drawBand(up, ink2)],
				setCursor: [
					(up) => {
						if (controlled) return;
						const i = up.cursor.idx;
						const next = typeof i === 'number' && (up.cursor.left ?? -1) >= 0 ? i : null;
						tipLeft = up.cursor.left ?? 0;
						if (next !== hoverCurrent) {
							hoverCurrent = next;
							hover = next;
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
		applyFocus(plot);
	}

	$effect(() => {
		const u = lib;
		const key = `${structure}#${themeTick}`;
		const s = series;
		const tm = times;
		const r = range;
		const now = nowAt;
		const b = band;
		const focus = focusId;
		const size = height;
		const at = cursorAt;
		if (!u || !host || (lazy && !seen)) return;
		const redraw = now !== nowAtCurrent || focus !== lastFocus;
		nowAtCurrent = now;
		const bandChanged = b !== bandCurrent;
		bandCurrent = b;
		const rangeKey = `${r[0]}:${r[1]}`;
		if (!plot || built !== key) {
			build(u);
			built = key;
			plot?.batch(() => {}); // gambar sekarang, supaya skala sudah ada saat kursor dipasang
		} else {
			const p = plot;
			const dataChanged = s !== lastSeries || tm !== lastTimes || bandChanged;
			const rangeChanged = rangeKey !== lastRange;
			const sizeChanged = size !== p.height;
			if (dataChanged || redraw) applyFocus(p);
			// kursor yang bergerak saja tidak menggambar ulang kanvas
			if (dataChanged || rangeChanged || sizeChanged || redraw) {
				// batch menerapkan skala baru pada panggilan ini juga; posisi kursor di bawah bergantung padanya
				p.batch(() => {
					if (sizeChanged) p.setSize({ width: p.width, height: size });
					if (dataChanged) p.setData([tm, ...s.map((x) => x.values)] as uPlotType.AlignedData); // di tempat; skala ikut dihitung ulang
					else if (rangeChanged) p.setScale('x', { min: r[0], max: r[1] });
					else if (redraw) p.redraw(false);
				});
			}
		}
		if (at !== undefined) placeCursor(at);
		lastFocus = focus;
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
		if (controlled || !plot || times.length === 0) return;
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
	<div class={['host', { controlled }]} bind:this={host} role="img" aria-label={ariaLabel} tabindex={controlled ? undefined : 0} onkeydown={onKey}></div>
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
	/* penunjuk ditangani induk */
	.host.controlled {
		pointer-events: none;
	}
	/* kursor: garis utuh nila, beda dari garis putus-putus "sekarang" */
	.host :global(.u-hz .u-cursor-x) {
		border-right: 1px solid var(--nila);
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
