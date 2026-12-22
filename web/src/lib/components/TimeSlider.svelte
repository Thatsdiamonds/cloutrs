<!--
  Slider waktu di bawah peta. Sepenuhnya di sisi klien: hanya mengubah indeks pada
  payload `map` yang sudah ada. Pita di belakang slider menunjukkan nilai lokasi
  terpilih sepanjang waktu, jadi pengguna menggeser "di atas" hujannya.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { clampIndex, sliderRange, VARIABLE_META } from '../map/points';
	import { app } from '../state/app.svelte';
	import { rampClass } from '../util/series';
	import { dayName, fmtDayClock, localParts, zoneLabel } from '../util/time';

	const data = $derived(app.map.data);
	const range = $derived(data ? sliderRange(data, app.rangeH) : { lo: 0, hi: 0 });
	const idx = $derived(data ? clampIndex(data, app.rangeH, app.timeIndex) : 0);
	const usable = $derived(!!data && data.times.length > 1 && range.hi > range.lo);
	const span = $derived(Math.max(1, range.hi - range.lo));
	const point = $derived(data?.points.find((p) => p.location_id === app.locationId) ?? data?.points[0] ?? null);

	// pita: dihitung ulang hanya bila data / lokasi / variabel berubah, bukan saat digeser
	const cells = $derived.by(() => {
		if (!data || !point) return [] as string[];
		const meta = VARIABLE_META[app.variable];
		const src = app.variable === 'hujan' ? point.rain_prob : app.variable === 'suhu' ? point.t : point.ws;
		const out: string[] = [];
		for (let i = range.lo; i <= range.hi; i++) {
			const c = rampClass(src[i] ?? null, meta.lo, meta.hi);
			out.push(c > 0 ? `var(--${meta.ramp}${c})` : 'var(--r0)');
		}
		return out;
	});

	// tanda awal hari (00.00 waktu lokal)
	const days = $derived.by(() => {
		if (!data) return [] as Array<{ at: number; label: string }>;
		const out: Array<{ at: number; label: string }> = [];
		for (let i = range.lo; i <= range.hi; i++) {
			const p = localParts(data.times[i], app.offsetS);
			if (p.h === 0 && p.mi === 0) out.push({ at: ((i - range.lo) / span) * 100, label: dayName(data.times[i], app.offsetS, true) });
		}
		return out;
	});
	const nowAt = $derived(data ? ((data.now_index - range.lo) / span) * 100 : 0);
	const text = $derived(data && data.times.length ? `${fmtDayClock(data.times[idx], app.offsetS)} ${zoneLabel(app.offsetS)}` : 'Menunggu data');
	const isNow = $derived(!!data && idx === data.now_index);

	let playing = $state(false);
	let timer: ReturnType<typeof setInterval> | null = null;

	function stop() {
		playing = false;
		if (timer) clearInterval(timer);
		timer = null;
	}
	function play() {
		if (!data || !usable) return;
		if (idx >= range.hi) app.timeIndex = range.lo;
		playing = true;
		timer = setInterval(() => {
			const cur = data ? clampIndex(data, app.rangeH, app.timeIndex) : 0;
			if (cur >= range.hi) stop();
			else app.timeIndex = cur + 1;
		}, 650);
	}
	onDestroy(stop);

	function onInput(e: Event) {
		stop();
		app.timeIndex = Number((e.currentTarget as HTMLInputElement).value);
	}
</script>

<div class={['slider', { off: !usable }]}>
	<button class="btn play" onclick={() => (playing ? stop() : play())} disabled={!usable} aria-label={playing ? 'Hentikan pemutaran' : 'Putar waktu'}>
		<span class={playing ? 'ico pause' : 'ico go'} aria-hidden="true"></span>
	</button>

	<div class="track">
		<div class="ribbon" aria-hidden="true">
			{#each cells as c, i (i)}<span style:background={c}></span>{/each}
		</div>
		{#if usable}
			<span class="now" style:left="{nowAt}%" aria-hidden="true"></span>
			<span class="thumb-line" style:left="{((idx - range.lo) / span) * 100}%" aria-hidden="true"></span>
		{/if}
		<input
			type="range"
			min={range.lo}
			max={range.hi}
			step="1"
			value={idx}
			oninput={onInput}
			disabled={!usable}
			aria-label="Waktu prakiraan pada peta"
			aria-valuetext={text}
		/>
		<div class="days narrow" aria-hidden="true">
			{#each days as d (d.at)}<span style:left="{d.at}%">{d.label}</span>{/each}
		</div>
	</div>

	<output class="readout tnum" aria-live="off">{text}</output>
	<button class="btn quiet" onclick={() => (stop(), (app.timeIndex = null))} disabled={!usable || isNow}>Sekarang</button>
</div>

<style>
	.slider {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 16px 8px;
		background: var(--surface);
		border-top: 1px solid var(--line);
	}
	.slider.off {
		color: var(--ink-3);
	}
	.play {
		width: 34px;
		padding: 0;
		justify-content: center;
		flex: none;
	}
	.ico.go {
		border: 6px solid transparent;
		border-left: 10px solid currentColor;
		margin-left: 6px;
	}
	.ico.pause {
		width: 10px;
		height: 12px;
		border-inline: 3px solid currentColor;
	}
	.track {
		position: relative;
		flex: 1;
		min-width: 0;
		height: 44px;
	}
	.ribbon {
		position: absolute;
		inset: 4px 0 auto 0;
		height: 18px;
		display: flex;
		gap: 1px;
		border-radius: 3px;
		overflow: hidden;
		background: var(--surface-2);
	}
	.ribbon span {
		flex: 1;
		min-width: 0;
	}
	.now {
		position: absolute;
		top: 0;
		width: 0;
		height: 26px;
		border-left: 1.5px dashed var(--ink-2);
		pointer-events: none;
	}
	.thumb-line {
		position: absolute;
		top: 0;
		width: 3px;
		height: 26px;
		margin-left: -1.5px;
		background: var(--ink);
		border-radius: 2px;
		box-shadow: 0 0 0 2px var(--surface);
		pointer-events: none;
	}
	input[type='range'] {
		position: absolute;
		inset: 0 -8px auto -8px;
		width: calc(100% + 16px);
		height: 26px;
		margin: 0;
		background: transparent;
		appearance: none;
		-webkit-appearance: none;
		cursor: pointer;
	}
	input[type='range']::-webkit-slider-runnable-track {
		height: 26px;
		background: transparent;
	}
	input[type='range']::-moz-range-track {
		height: 26px;
		background: transparent;
	}
	input[type='range']::-webkit-slider-thumb {
		-webkit-appearance: none;
		width: 16px;
		height: 26px;
		background: transparent;
		border: 0;
	}
	input[type='range']::-moz-range-thumb {
		width: 16px;
		height: 26px;
		background: transparent;
		border: 0;
	}
	input[type='range']:focus-visible {
		outline: 2px solid var(--nila);
		outline-offset: 2px;
	}
	.days {
		position: absolute;
		inset: 28px 0 0 0;
		font-size: 11.5px;
		color: var(--ink-2);
		pointer-events: none;
	}
	.days span {
		position: absolute;
		padding-left: 4px;
		border-left: 1px solid var(--line-strong);
		line-height: 1.2;
		white-space: nowrap;
	}
	.readout {
		flex: none;
		min-width: 122px;
		font-weight: 650;
		font-size: 14px;
		text-align: right;
	}
	@media (max-width: 760px) {
		.slider {
			gap: 8px;
			padding: 8px 10px 6px;
			flex-wrap: wrap;
		}
		.track {
			order: 3;
			flex-basis: 100%;
		}
		.readout {
			min-width: 0;
			margin-left: auto;
			font-size: 13px;
		}
	}
</style>
