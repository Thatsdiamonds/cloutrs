<!--
  Timeline perbandingan: satu sumbu waktu bersama, tiap properti satu lajur, semua lajur
  ditumpuk dalam satu kolom. Satu kursor membaca semua lajur pada jam yang sama.

  - Lajur garis (suhu, hujan/jam, kelembapan, angin, awan) memakai uPlot dengan kursor
    tersinkron; lajur hujan 3 jam dan arah angin digambar dengan DOM pada sumbu yang sama.
  - Grafik dibuat sekali; data baru -> setData, geser waktu -> setScale. Lajur yang
    dilipat atau belum terlihat tidak membuat grafik sama sekali.
  - Pemilih variabel di bilah atas menentukan lajur mana yang ditonjolkan; "Bandingkan
    model" menentukan apakah garis tiap model ikut digambar.
  - Lajur tanpa data untuk lokasi ini dilipat dengan keterangan, tidak pernah grafik kosong.
-->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import type { CompareSeries, N, RainStripRow } from '../api/types';
	import { app, type Variable } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { AXIS_L, AXIS_R, nearestIndex, timeTicks } from '../util/axis';
	import { num } from '../util/format';
	import { rainMmClass, rampClass, rampInk, seriesVar } from '../util/series';
	import { compass, fmtDayClock, localParts, zoneLabel } from '../util/time';
	import LineChart, { type ChartSeries } from './LineChart.svelte';
	import Panel from './Panel.svelte';
	import PickNote from './PickNote.svelte';

	type Field = 't' | 'precip' | 'rh' | 'ws' | 'tcc';
	type LaneId = Field | 'rain3h' | 'wd';
	interface Lane {
		id: LaneId;
		title: string;
		unit: string;
		kind: 'line' | 'rain' | 'wind';
		/** variabel bilah atas yang menonjolkan lajur ini */
		vars: Variable[];
		digits: 0 | 1;
		zero?: boolean;
		fixed?: [number, number];
		stepped?: boolean;
	}
	const LANES: Lane[] = [
		{ id: 't', title: 'Suhu', unit: '°C', kind: 'line', vars: ['suhu'], digits: 1 },
		{ id: 'precip', title: 'Hujan per jam', unit: 'mm', kind: 'line', vars: ['hujan'], digits: 1, zero: true, stepped: true },
		{ id: 'rain3h', title: 'Hujan per 3 jam', unit: '', kind: 'rain', vars: ['hujan'], digits: 1 },
		{ id: 'rh', title: 'Kelembapan', unit: '%', kind: 'line', vars: ['suhu'], digits: 0 },
		{ id: 'ws', title: 'Kecepatan angin', unit: 'km/jam', kind: 'line', vars: ['angin'], digits: 1, zero: true },
		{ id: 'wd', title: 'Arah angin', unit: '', kind: 'wind', vars: ['angin'], digits: 0 },
		{ id: 'tcc', title: 'Tutupan awan', unit: '%', kind: 'line', vars: ['hujan'], digits: 0, fixed: [0, 100] }
	];
	const SYNC_KEY = 'clout-timeline';
	const BLOCK_S = 3 * 3600;

	const status = $derived(panelStatus(app.compare.view, app.now, (e) => e.data.times.length === 0 || e.data.series.length === 0));
	const c = $derived(app.compare.data);
	const offsetS = $derived(app.offsetS);
	const nowAt = $derived(c && c.times.length ? c.times[c.now_index] : null);

	let hidden = $state<string[]>([]);
	let narrow = $state(false);
	let manual = $state<Record<string, boolean>>({});
	let hoverIdx = $state<number | null>(null);
	let announce = $state('');
	let lanesEl = $state<HTMLDivElement | null>(null);
	const charts: Record<string, ReturnType<typeof LineChart> | undefined | null> = {};

	// ---- seri ----
	const hasAny = (a: readonly unknown[] | null | undefined): boolean => !!a && a.some((v) => v !== null);
	const listRank = (r: string): number => (r === 'blend' ? 0 : r === 'observation' ? 1 : r === 'official' ? 2 : 3);
	const drawRank = (r: string): number => (r === 'model' ? 0 : r === 'official' ? 1 : r === 'blend' ? 2 : 3);
	const shown = (s: { id: string; role: string }): boolean => !hidden.includes(s.id) && (s.role !== 'model' || app.compareModels);

	const listed = $derived(c ? [...c.series].sort((a, b) => listRank(a.role) - listRank(b.role)) : []);
	const models = $derived(listed.filter((s) => s.role === 'model'));
	const visible = $derived(listed.filter(shown));

	function styleOf(s: CompareSeries, lane: Lane): ChartSeries {
		const base = { id: s.id, label: s.label, values: s[lane.id as Field] };
		if (s.role === 'blend') return { ...base, color: '--ink', width: 3, stepped: lane.stepped };
		if (s.role === 'observation') return { ...base, color: '--ink', mark: 'points', hollow: true };
		if (s.role === 'official') return { ...base, color: seriesVar(s.id, s.role), mark: 'both', width: 1, spanGaps: true };
		return { ...base, color: seriesVar(s.id, s.role), width: 1.5, stepped: lane.stepped };
	}

	/** Per lajur garis: seri yang digambar + sumber yang tidak punya nilai untuk properti itu. */
	const lines = $derived.by(() => {
		const out: Record<string, { chart: ChartSeries[]; missing: string[] }> = {};
		for (const lane of LANES) {
			if (lane.kind !== 'line') continue;
			const f = lane.id as Field;
			const withData = visible.filter((s) => hasAny(s[f]));
			out[lane.id] = {
				chart: [...withData].sort((a, b) => drawRank(a.role) - drawRank(b.role)).map((s) => styleOf(s, lane)),
				missing: visible.filter((s) => !hasAny(s[f])).map((s) => s.label)
			};
		}
		return out;
	});

	const rainRows = $derived(
		c && c.rain_strip.times.length > 0
			? c.rain_strip.rows
					.filter(shown)
					.filter((r) => hasAny(r.precip) || hasAny(r.rain) || hasAny(r.prob))
					.sort((a, b) => listRank(a.role) - listRank(b.role))
			: []
	);
	const windRows = $derived(visible.filter((s) => hasAny(s.wd)));
	const windMissing = $derived(visible.filter((s) => !hasAny(s.wd)).map((s) => s.label));

	function laneHas(lane: Lane): boolean {
		if (lane.kind === 'rain') return rainRows.length > 0;
		if (lane.kind === 'wind') return windRows.length > 0;
		return (lines[lane.id]?.chart.length ?? 0) > 0;
	}
	const isPrimary = (lane: Lane): boolean => lane.vars.includes(app.variable);
	const isOpen = (lane: Lane): boolean => laneHas(lane) && (manual[`${app.variable}:${lane.id}`] ?? (isPrimary(lane) || !narrow));
	function toggleLane(lane: Lane) {
		manual = { ...manual, [`${app.variable}:${lane.id}`]: !isOpen(lane) };
	}
	function toggleSeries(id: string) {
		hidden = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id];
	}

	// ---- jendela waktu bersama ----
	const back = $derived(app.rangeH === 24 ? 12 : 24);
	const panCtx = $derived(`${app.locationId}:${app.rangeH}`);
	let pan = $state({ ctx: '', min: 0 });
	const win = $derived.by(() => {
		if (!c || nowAt === null || c.times.length < 2) return null;
		const lo = c.times[0];
		const hi = c.times[c.times.length - 1];
		const span = Math.min((back + app.rangeH) * 3600, hi - lo);
		if (span <= 0) return null;
		const want = pan.ctx === panCtx ? pan.min : nowAt - back * 3600;
		const min = Math.min(Math.max(want, lo), hi - span);
		return { min, max: min + span, span, lo, hi };
	});
	const canPan = $derived(!!win && win.hi - win.lo > win.span + 1);
	const panned = $derived(pan.ctx === panCtx);
	function panTo(min: number) {
		pan = { ctx: panCtx, min };
	}
	function panBy(hours: number) {
		if (win) panTo(Math.min(Math.max(win.min + hours * 3600, win.lo), win.hi - win.span));
	}
	const pos = (t: number): number => (win ? ((t - win.min) / win.span) * 100 : 0);
	const inWin = (t: number): boolean => !!win && t >= win.min && t <= win.max;

	const ticks = $derived(win ? timeTicks(win.min, win.max, offsetS) : []);

	// ---- kursor bersama ----
	const readIdx = $derived(c ? Math.min(c.times.length - 1, hoverIdx ?? c.now_index) : 0);
	const readTime = $derived(c && c.times.length ? `${fmtDayClock(c.times[readIdx], offsetS)} ${zoneLabel(offsetS)}` : '');
	const cursorT = $derived(c && hoverIdx !== null && hoverIdx < c.times.length ? c.times[hoverIdx] : null);

	function setCursorAll(i: number | null) {
		hoverIdx = i;
		for (const k in charts) charts[k]?.cursorTo(i);
	}

	function idxAt(clientX: number): number | null {
		if (!c || !win || !lanesEl) return null;
		const r = lanesEl.getBoundingClientRect();
		const w = r.width - AXIS_L - AXIS_R;
		if (w <= 0) return null;
		const f = (clientX - r.left - AXIS_L) / w;
		if (f < -0.02 || f > 1.02) return null;
		return nearestIndex(c.times, win.min + Math.min(1, Math.max(0, f)) * win.span);
	}

	let drag: { id: number; x: number; y: number; min: number; panning: boolean } | null = null;
	function onDown(e: PointerEvent) {
		if (e.button !== 0 || !win) return;
		if ((e.target as Element).closest('button, a, summary, select, input')) return;
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, min: win.min, panning: false };
	}
	function onMove(e: PointerEvent) {
		if (drag && drag.id === e.pointerId && win && lanesEl) {
			const dx = e.clientX - drag.x;
			if (!drag.panning && canPan && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - drag.y)) {
				drag.panning = true;
				try {
					lanesEl.setPointerCapture(e.pointerId);
				} catch {
					/* penunjuk sudah lepas */
				}
				setCursorAll(null);
			}
			if (drag.panning) {
				const w = Math.max(1, lanesEl.clientWidth - AXIS_L - AXIS_R);
				panTo(Math.min(Math.max(drag.min - (dx / w) * win.span, win.lo), win.hi - win.span));
				return;
			}
		}
		// lajur DOM (bukan kanvas uPlot) ikut menggerakkan kursor bersama
		if (e.pointerType === 'mouse') {
			const el = e.target as Element;
			if (el.closest('.track') && !el.closest('.u-over')) setCursorAll(idxAt(e.clientX));
		}
	}
	function onUp(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId) return;
		const was = drag;
		drag = null;
		if (was.panning) return;
		if (e.pointerType !== 'mouse') {
			const i = idxAt(e.clientX);
			if (i !== null) setCursorAll(i); // ketuk untuk membaca satu jam
		}
	}
	function onLeave(e: PointerEvent) {
		if (e.pointerType === 'mouse' && !drag?.panning) setCursorAll(null);
	}

	async function onKey(e: KeyboardEvent) {
		if (!c || !win || e.target !== lanesEl) return;
		let i = hoverIdx ?? c.now_index;
		if (e.key === 'ArrowLeft') i -= e.shiftKey ? 3 : 1;
		else if (e.key === 'ArrowRight') i += e.shiftKey ? 3 : 1;
		else if (e.key === 'Home') i = c.now_index;
		else if (e.key === 'Escape') return setCursorAll(null);
		else return;
		e.preventDefault();
		i = Math.min(c.times.length - 1, Math.max(0, i));
		const t = c.times[i];
		if (t < win.min) panTo(t);
		else if (t > win.max) panTo(t - win.span);
		await tick(); // skala grafik harus sudah mengikuti jendela baru
		setCursorAll(i);
		const b = c.series.find((s) => s.role === 'blend');
		announce = b
			? `${fmtDayClock(t, offsetS)}: suhu ${num(b.t[i], 1)} °C, hujan ${num(b.precip[i], 1)} mm, kelembapan ${num(b.rh[i], 0)} %, angin ${num(b.ws[i], 0)} km/jam ${windText(b.wd[i])}, awan ${num(b.tcc[i], 0)} %`
			: fmtDayClock(t, offsetS);
	}

	function resetView() {
		pan = { ctx: '', min: 0 };
		setCursorAll(null);
	}

	onMount(() => {
		const mq = matchMedia('(max-width: 760px)');
		const on = () => (narrow = mq.matches);
		on();
		mq.addEventListener('change', on);
		return () => mq.removeEventListener('change', on);
	});

	// ---- lajur hujan 3 jam ----
	const blocks = $derived.by(() => {
		if (!c || !win) return [] as Array<{ j: number; left: number; width: number }>;
		const out: Array<{ j: number; left: number; width: number }> = [];
		const st = c.rain_strip.times;
		for (let j = 0; j < st.length; j++) {
			if (st[j] + BLOCK_S <= win.min || st[j] >= win.max) continue;
			out.push({ j, left: pos(st[j]), width: (BLOCK_S / win.span) * 100 });
		}
		return out;
	});
	const blockText = $derived(blocks.length <= (narrow ? 9 : 14));
	const readBlock = $derived.by(() => {
		if (!c) return -1;
		const t = c.times[readIdx];
		const st = c.rain_strip.times;
		for (let j = st.length - 1; j >= 0; j--) if (st[j] <= t) return t < st[j] + BLOCK_S ? j : -1;
		return -1;
	});

	interface Cell {
		bg: string;
		ink: string;
		text: string;
		kind: 'value' | 'dry' | 'yes' | 'none';
	}
	const NONE: Cell = { bg: 'transparent', ink: 'var(--ink-3)', text: '', kind: 'none' };
	const DRY: Cell = { bg: 'var(--r0)', ink: 'var(--ink-3)', text: '', kind: 'dry' };
	function rainCell(r: RainStripRow, j: number, thr: number): Cell {
		if (r.prob) {
			const p = r.prob[j] ?? null;
			if (p === null) return NONE;
			const k = rampClass(p, 0, 1);
			return { bg: `var(--r${k})`, ink: rampInk(k), text: String(Math.round(p * 100)), kind: 'value' };
		}
		const k = rainMmClass(r.precip[j] ?? null, thr);
		if (k >= 1) return { bg: `var(--r${k})`, ink: rampInk(k), text: '', kind: 'value' };
		if (k === 0) return DRY;
		const bit = r.rain[j] ?? null;
		if (bit === 1) return { bg: 'var(--r3)', ink: 'var(--ramp-ink-lo)', text: '', kind: 'yes' };
		return bit === 0 ? DRY : NONE;
	}
	function rainText(r: RainStripRow, j: number): string {
		if (j < 0) return '–';
		const parts: string[] = [];
		const p = r.prob ? (r.prob[j] ?? null) : null;
		if (p !== null) parts.push(`${Math.round(p * 100)}%`);
		const v = r.precip[j] ?? null;
		if (v !== null) parts.push(`${num(v, 1)} mm`);
		else if (r.rain[j] === 1) parts.push('hujan');
		else if (r.rain[j] === 0) parts.push('kering');
		return parts.length ? parts.join(' · ') : '–';
	}

	// ---- lajur arah angin ----
	const windMarks = $derived.by(() => {
		if (!c || !win) return [] as number[];
		const hours = win.span / 3600;
		const cap = narrow ? 10 : 16;
		const step = [1, 3, 6, 12].find((s) => hours / s <= cap) ?? 12;
		const out: number[] = [];
		for (let i = 0; i < c.times.length; i++) {
			const t = c.times[i];
			if (t < win.min || t > win.max) continue;
			if (localParts(t, offsetS).h % step === 0) out.push(i);
		}
		return out;
	});
	/** Sumber jarang (BMKG 3-jaman, observasi) memakai nilai terdekat dalam ±1 jam. */
	function windAt(s: CompareSeries, i: number): { i: number; d: number } | null {
		const sparse = s.role === 'official' || s.role === 'observation';
		for (const k of sparse ? [i, i + 1, i - 1] : [i]) {
			const d = s.wd[k];
			if (d !== null && d !== undefined) return { i: k, d };
		}
		return null;
	}
	function windText(d: N | undefined): string {
		return d === null || d === undefined ? '–' : `dari ${compass(d)} (${Math.round(d)}°)`;
	}

	// ---- tabel ----
	type TableProp = Field | 'wd';
	const TABLE_PROPS: Array<{ id: TableProp; label: string }> = [
		{ id: 't', label: 'Suhu (°C)' },
		{ id: 'precip', label: 'Hujan per jam (mm)' },
		{ id: 'rh', label: 'Kelembapan (%)' },
		{ id: 'ws', label: 'Kecepatan angin (km/jam)' },
		{ id: 'wd', label: 'Arah angin (derajat)' },
		{ id: 'tcc', label: 'Tutupan awan (%)' }
	];
	let tableOpen = $state(false);
	let tablePick = $state<TableProp | null>(null);
	const tableProp = $derived<TableProp>(tablePick ?? (app.variable === 'suhu' ? 't' : app.variable === 'angin' ? 'ws' : 'precip'));
	const tableRows = $derived.by(() => {
		if (!c || !win || !tableOpen) return [] as number[];
		const out: number[] = [];
		for (let i = 0; i < c.times.length; i++) {
			const t = c.times[i];
			if (t >= win.min && t <= win.max && localParts(t, offsetS).h % 3 === 1) out.push(i);
		}
		return out;
	});
</script>

{#snippet swatch(s: { id: string; role: string })}
	<i class="sw {s.role}" style:--c="var({seriesVar(s.id, s.role)})" aria-hidden="true"></i>
{/snippet}

{#snippet marks()}
	{#if nowAt !== null && inWin(nowAt)}<i class="now" style:left="{pos(nowAt)}%" aria-hidden="true"></i>{/if}
	{#if cursorT !== null && inWin(cursorT)}<i class="cur" style:left="{pos(cursorT)}%" aria-hidden="true"></i>{/if}
{/snippet}

{#snippet closeBtn()}
	<button class="btn quiet" onclick={() => app.clearPick()}>Tutup</button>
{/snippet}

<Panel title="Perbandingan: {app.locationName(app.locationId)}" id="timeline" {status} onretry={app.compare.retry} aside={closeBtn} skeleton="420px" emptyText="Belum ada deret prakiraan untuk lokasi ini.">
	{#if app.tapInfo}<div class="picknote"><PickNote compact bare /></div>{/if}
	{#if c && win}
		<div class="tl" style:--ax-l="{AXIS_L}px" style:--ax-r="{AXIS_R}px">
			<ul class="legend" aria-label="Sumber yang digambar">
				{#each listed.filter((s) => s.role !== 'model' || app.compareModels) as s (s.id)}
					<li>
						<button class="lg" aria-pressed={!hidden.includes(s.id)} onclick={() => toggleSeries(s.id)}>
							{@render swatch(s)}{s.label}
						</button>
					</li>
				{/each}
				{#if !app.compareModels && models.length > 0}
					<li class="lg-hint">{models.length} model tunggal disembunyikan. Nyalakan “Bandingkan model” untuk melihat garisnya.</li>
				{/if}
			</ul>

			<div class="bar">
				<p class="when tnum">
					<strong>{readTime}</strong>
					<span>{hoverIdx === null ? 'sekarang' : cursorT !== null && nowAt !== null && cursorT < nowAt ? 'sudah lewat' : 'prakiraan'}</span>
				</p>
				<div class="nav">
					{#if canPan}
						<button class="btn quiet" onclick={() => panBy(-6)} disabled={win.min <= win.lo} aria-label="Geser 6 jam lebih awal">◀</button>
						<button class="btn quiet" onclick={() => panBy(6)} disabled={win.max >= win.hi} aria-label="Geser 6 jam lebih akhir">▶</button>
					{/if}
					<button class="btn quiet" onclick={resetView} disabled={!panned && hoverIdx === null}>Sekarang</button>
				</div>
				<div class="axis" aria-hidden="true">
					<div class="axis-track">
						{#each ticks as k (k.t)}<span class={['tick', { day: k.day }]} style:left="{pos(k.t)}%">{k.label}</span>{/each}
					</div>
				</div>
			</div>

			<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
			<div
				class={['lanes', { pannable: canPan }]}
				bind:this={lanesEl}
				role="group"
				tabindex="0"
				aria-label="Lajur timeline untuk {app.locationName(app.locationId)}. Panah kiri dan kanan memindahkan kursor per jam, Home kembali ke jam sekarang, Escape melepas kursor."
				onpointerdown={onDown}
				onpointermove={onMove}
				onpointerup={onUp}
				onpointercancel={() => (drag = null)}
				onpointerleave={onLeave}
				onkeydown={onKey}
			>
				{#each LANES as lane (lane.id)}
					{const has = $derived(laneHas(lane))}
					{const open = $derived(isOpen(lane))}
					{const primary = $derived(isPrimary(lane))}
					<section class={['lane', { primary, open }]} aria-label={lane.title}>
						<div class="lane-head">
							<button class="lane-btn" aria-expanded={open} disabled={!has} onclick={() => toggleLane(lane)}>
								<i class="chev" aria-hidden="true"></i>
								<span class="lane-title">{lane.title}</span>
								{#if lane.unit}<span class="lane-unit">{lane.unit}</span>{/if}
							</button>
							{#if !has}
								<span class="lane-empty">Tidak ada data untuk lokasi ini</span>
							{:else if lane.kind === 'line'}
								<ul class="vals tnum">
									{#each visible as s (s.id)}
										{const v = $derived(s[lane.id as Field][readIdx] ?? null)}
										{#if v !== null}
											<li class={{ lead: s.role === 'blend' }} title={s.label}>{@render swatch(s)}<span class="sr-only">{s.label}</span>{num(v, lane.digits)}</li>
										{/if}
									{/each}
								</ul>
							{:else if lane.kind === 'rain'}
								<ul class="vals tnum">
									{#each rainRows as r (r.id)}
										<li class={{ lead: r.role === 'blend' }} title={r.label}>{@render swatch(r)}<span class="sr-only">{r.label}</span>{rainText(r, readBlock)}</li>
									{/each}
								</ul>
							{:else}
								<ul class="vals tnum">
									{#each windRows as s (s.id)}
										{const w = $derived(windAt(s, readIdx))}
										{#if w}
											<li class={{ lead: s.role === 'blend' }} title={s.label}>{@render swatch(s)}<span class="sr-only">{s.label}</span>{compass(w.d)} {Math.round(w.d)}°</li>
										{/if}
									{/each}
								</ul>
							{/if}
						</div>

						{#if open}
							{#if lane.kind === 'line'}
								{const l = $derived(lines[lane.id])}
								<div class="track chart-track">
									<LineChart
										bind:this={() => charts[lane.id], (v) => (charts[lane.id] = v)}
										times={c.times}
										series={l.chart}
										{offsetS}
										unit={lane.unit}
										height={primary ? 150 : 96}
										xMin={win.min}
										xMax={win.max}
										{nowAt}
										zeroBased={lane.zero ?? false}
										yFixed={lane.fixed ?? null}
										digits={lane.digits}
										xLabels={false}
										tip={false}
										keys={false}
										lazy
										syncKey={SYNC_KEY}
										onhover={(i) => (hoverIdx = i)}
										ariaLabel="{lane.title} per jam menurut tiap sumber"
									/>
								</div>
								{#if l.missing.length > 0}
									<p class="lane-note">Tanpa nilai {lane.title.toLowerCase()}: {l.missing.join(', ')}.</p>
								{/if}
							{:else if lane.kind === 'rain'}
								<div class="rows">
									{#each rainRows as r (r.id)}
										<div class="row">
											<span class="row-label narrow" title={r.label}>{@render swatch(r)}{r.label}</span>
											<div class="track cells">
												{#each blocks as b (b.j)}
													{const cell = $derived(rainCell(r, b.j, c.rain_strip.threshold_mm))}
													<i class="cell {cell.kind}" style:left="{b.left}%" style:width="calc({b.width}% - 1px)" style:background={cell.bg} style:color={cell.ink}
														>{blockText ? cell.text : ''}</i
													>
												{/each}
												{@render marks()}
											</div>
										</div>
									{/each}
								</div>
								<p class="lane-note">
									{#if rainRows.some((r) => r.prob)}Baris gabungan: peluang hujan (%).{/if}
									Baris model: mm per 3 jam, makin gelap makin lebat (ambang {num(c.rain_strip.threshold_mm, 1)} mm). Sumber kategori (BMKG, observasi):
									<i class="cell yes inline" aria-hidden="true"></i> hujan, tanpa takaran.
								</p>
							{:else}
								<div class="rows">
									{#each windRows as s (s.id)}
										<div class="row">
											<span class="row-label narrow" title={s.label}>{@render swatch(s)}{s.label}</span>
											<div class="track arrows">
												{#each windMarks as i (i)}
													{const w = $derived(windAt(s, i))}
													{#if w}<i class="arrow" style:left="{pos(c.times[w.i])}%" style:rotate="{w.d + 180}deg" style:--c="var({seriesVar(s.id, s.role)})"></i>{/if}
												{/each}
												{@render marks()}
											</div>
										</div>
									{/each}
								</div>
								<p class="lane-note">
									Panah menunjuk ke arah angin bertiup.
									{#if windMissing.length > 0}Tanpa arah angin: {windMissing.join(', ')}.{/if}
								</p>
							{/if}
						{/if}
					</section>
				{/each}
			</div>
			<p class="sr-only" aria-live="polite">{announce}</p>

			<details class="table" bind:open={tableOpen}>
				<summary>Lihat sebagai tabel</summary>
				<label class="pick">
					Properti
					<select value={tableProp} onchange={(e) => (tablePick = e.currentTarget.value as TableProp)}>
						{#each TABLE_PROPS as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
					</select>
				</label>
				<div class="scroll">
					<table class="tnum">
						<thead>
							<tr>
								<th scope="col">Waktu ({zoneLabel(offsetS)})</th>
								{#each listed as s (s.id)}<th scope="col" class="narrow">{s.label}</th>{/each}
							</tr>
						</thead>
						<tbody>
							{#each tableRows as i (i)}
								<tr class={{ past: nowAt !== null && c.times[i] < nowAt }}>
									<th scope="row">{fmtDayClock(c.times[i], offsetS)}</th>
									{#each listed as s (s.id)}<td>{num(s[tableProp][i] ?? null, tableProp === 't' || tableProp === 'precip' || tableProp === 'ws' ? 1 : 0)}</td>{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</details>
		</div>
	{:else if c}
		<p class="lane-note">Deret waktu dari server terlalu pendek untuk digambar.</p>
	{/if}
</Panel>

<style>
	.tl {
		min-width: 0;
	}
	.picknote {
		margin-bottom: 10px;
	}

	/* ---- legenda bersama ---- */
	.legend {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 2px;
		margin: 0 0 8px -7px;
		padding: 0;
	}
	.lg {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 3px 7px;
		border: 0;
		border-radius: var(--radius);
		background: none;
		font-size: 12.5px;
		cursor: pointer;
	}
	.lg:hover {
		background: var(--surface-2);
	}
	.lg[aria-pressed='false'] {
		color: var(--ink-3);
		text-decoration: line-through;
	}
	.lg[aria-pressed='false'] .sw {
		opacity: 0.3;
	}
	.lg-hint {
		padding-left: 7px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.sw {
		flex: none;
		display: inline-block;
		width: 14px;
		height: 2px;
		border-radius: 1px;
		background: var(--c);
	}
	.sw.blend {
		height: 4px;
	}
	.sw.observation {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--surface);
		border: 2px solid var(--c);
	}
	.sw.official {
		width: 8px;
		height: 8px;
		border-radius: 50%;
	}

	/* ---- bilah waktu: lengket di atas lajur ---- */
	.bar {
		position: sticky;
		top: 0;
		z-index: 4;
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 4px 8px;
		padding-top: 6px;
		background: var(--surface);
		border-bottom: 1px solid var(--line-strong);
	}
	.when {
		display: flex;
		align-items: baseline;
		gap: 8px;
		font-size: 14px;
	}
	.when span {
		font-size: 12px;
		color: var(--ink-2);
	}
	.nav {
		display: flex;
		gap: 4px;
	}
	.nav .btn {
		min-height: 26px;
		padding-inline: 8px;
	}
	.axis {
		grid-column: 1 / -1;
		padding-left: var(--ax-l);
		padding-right: var(--ax-r);
	}
	.axis-track {
		position: relative;
		height: 20px;
		overflow: hidden;
	}
	.tick {
		position: absolute;
		bottom: 0;
		padding-left: 4px;
		border-left: 1px solid var(--line-strong);
		font-size: 11.5px;
		line-height: 15px;
		color: var(--ink-2);
		white-space: nowrap;
		font-stretch: 85%;
	}
	.tick.day {
		color: var(--ink);
		font-weight: 650;
		line-height: 20px;
	}

	/* ---- lajur ---- */
	.lanes {
		touch-action: pan-y;
		outline-offset: 2px;
	}
	.lanes.pannable {
		cursor: grab;
	}
	.lanes.pannable:active {
		cursor: grabbing;
	}
	.lane {
		border-bottom: 1px solid var(--line);
		padding: 5px 0 6px;
	}
	.lane-head {
		display: flex;
		align-items: baseline;
		gap: 4px 12px;
		flex-wrap: wrap;
		min-height: 24px;
	}
	.lane-btn {
		display: inline-flex;
		align-items: baseline;
		gap: 6px;
		padding: 2px 6px 2px 0;
		border: 0;
		background: none;
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-2);
		cursor: pointer;
	}
	.lane.primary .lane-btn {
		color: var(--ink);
		font-weight: 700;
	}
	.lane.primary .lane-title {
		box-shadow: inset 0 -2px 0 var(--nila);
	}
	.lane-btn:disabled {
		cursor: default;
		color: var(--ink-3);
	}
	.chev {
		align-self: center;
		width: 0;
		height: 0;
		border: 4px solid transparent;
		border-left: 6px solid currentColor;
		border-right: 0;
		transition: rotate 0.12s;
	}
	.lane.open .chev {
		rotate: 90deg;
	}
	.lane-btn:disabled .chev {
		visibility: hidden;
	}
	.lane-unit {
		font-size: 12px;
		font-weight: 500;
		color: var(--ink-2);
	}
	.lane-empty {
		font-size: 12.5px;
		color: var(--ink-3);
	}
	.vals {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: 0 10px;
		margin: 0 0 0 auto;
		padding: 0 var(--ax-r) 0 0;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.vals li {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}
	.vals li.lead {
		color: var(--ink);
		font-weight: 700;
	}
	.vals .sw {
		width: 9px;
	}
	.vals .sw.observation,
	.vals .sw.official {
		width: 7px;
		height: 7px;
	}
	.lane-note {
		margin: 4px 0 0;
		padding-left: var(--ax-l);
		font-size: 12px;
		color: var(--ink-2);
	}
	.chart-track {
		margin-top: 2px;
	}

	/* ---- lajur DOM: baris sumber pada sumbu yang sama ---- */
	.rows {
		display: grid;
		gap: 2px;
		margin-top: 4px;
	}
	.row {
		display: flex;
		align-items: center;
		padding-right: var(--ax-r);
	}
	.row-label {
		flex: none;
		display: flex;
		align-items: center;
		gap: 4px;
		width: var(--ax-l);
		padding-right: 5px;
		overflow: hidden;
		font-size: 11px;
		font-stretch: 70%;
		line-height: 1.1;
		color: var(--ink-2);
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.row-label .sw {
		width: 7px;
	}
	.row-label .sw.observation,
	.row-label .sw.official {
		width: 7px;
		height: 7px;
	}
	.track {
		position: relative;
		flex: 1;
		min-width: 0;
	}
	.cells {
		height: 18px;
		overflow: hidden;
	}
	.lane.primary .cells {
		height: 22px;
	}
	.cell {
		position: absolute;
		top: 0;
		bottom: 0;
		display: grid;
		place-items: center;
		overflow: hidden;
		font-style: normal;
		font-size: 10.5px;
		font-weight: 650;
		font-stretch: 80%;
		border-radius: 1px;
	}
	.cell.none {
		background: repeating-linear-gradient(135deg, transparent 0 3px, var(--line) 3px 4px) !important;
	}
	.cell.yes::after {
		content: '';
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--ramp-ink-lo);
	}
	.cell.inline {
		position: static;
		display: inline-grid;
		width: 16px;
		height: 12px;
		vertical-align: -2px;
		background: var(--r3);
	}
	.arrows {
		height: 20px;
		overflow: hidden;
		background: linear-gradient(var(--line), var(--line)) 0 50% / 100% 1px no-repeat;
	}
	.arrow {
		position: absolute;
		top: 3px;
		width: 12px;
		height: 14px;
		margin-left: -6px;
		background: var(--c);
		clip-path: polygon(50% 0, 92% 100%, 50% 72%, 8% 100%);
	}
	.now,
	.cur {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 0;
		pointer-events: none;
	}
	.now {
		border-left: 1.5px dashed var(--ink-2);
	}
	.cur {
		border-left: 1px solid var(--ink);
	}

	/* ---- tabel ---- */
	.table {
		margin-top: 10px;
		font-size: 12.5px;
	}
	summary {
		cursor: pointer;
		color: var(--nila);
		font-weight: 550;
		width: fit-content;
	}
	.pick {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 8px;
		color: var(--ink-2);
	}
	.pick select {
		font: inherit;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		padding: 3px 6px;
	}
	.scroll {
		overflow: auto;
		max-height: 300px;
		margin-top: 8px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
	}
	table {
		border-collapse: collapse;
		width: 100%;
	}
	th,
	td {
		padding: 4px 8px;
		text-align: right;
		white-space: nowrap;
		border-bottom: 1px solid var(--line);
	}
	thead th {
		position: sticky;
		top: 0;
		background: var(--surface-2);
		font-weight: 650;
	}
	tbody th {
		position: sticky;
		left: 0;
		text-align: left;
		font-weight: 550;
		background: var(--surface);
	}
	thead th:first-child {
		left: 0;
		z-index: 1;
		text-align: left;
	}
	tr.past td,
	tr.past th {
		color: var(--ink-2);
	}
	@media (prefers-reduced-motion: reduce) {
		.chev {
			transition: none;
		}
	}
</style>
