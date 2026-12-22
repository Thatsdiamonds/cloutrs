<!--
  Bilah waktu di bawah peta: pemutar, jam yang tampil, dan slider di atas pita nilai lokasi terpilih.
  Waktu terpilih adalah milik `app` (dipakai juga timeline dan kartu kesimpulan); komponen ini hanya
  menulisnya. Selama pemutaran penunjuk bergerak di antara jam data, tetapi label dan angka selalu
  menyebut jam data terdekat.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { cap, MAP_TIME, rainProb } from '../copy';
	import { registerShortcuts } from '../keys';
	import { VARIABLE_META } from '../map/points';
	import { reducedMotion } from '../motion';
	import { createPlayer, type PlayPhase } from '../playback';
	import { app } from '../state/app.svelte';
	import { num, pct } from '../util/format';
	import { rampClass } from '../util/series';
	import { relativeHours, sliderAxis, stripRuns } from '../util/slideraxis';
	import { compass, fmtDayClock } from '../util/time';
	import { blockLabel, clampPos, locate, nearestSample, PLAY_SPEEDS, stepSpeed } from '../util/timepos';

	const data = $derived(app.map.data);
	const times = $derived(data?.times ?? []);
	const lo = $derived(app.mapWindow.lo);
	const hi = $derived(app.mapWindow.hi);
	const nowIdx = $derived(app.mapNowIndex);
	const span = $derived(Math.max(1, hi - lo));
	const usable = $derived(times.length > 1 && hi > lo);

	const pos = $derived(app.mapPos);
	/** jam terpilih tidak ada di data peta; peta menampilkan jam yang sedang berjalan */
	const missed = $derived(app.mapMissesSelection);
	const shown = $derived(app.mapShown);
	/** jam data yang disebut angka; sama dengan yang tampil di peta */
	const sel = $derived(shown ? nearestSample(shown, times.length) : 0);
	/** posisi penunjuk di dalam rentang slider, boleh pecahan */
	const thumb = $derived(pos ? clampPos(pos, lo, hi) : null);
	/** jam perangkat pada bilah; null bila data yang tersimpan sudah tidak memuat jam ini */
	const clock = $derived(app.coversNow(times) ? locate(times, app.now) : null);
	const nowPos = $derived(clock ? clock.i + clock.frac : null);
	const nowAt = $derived(nowPos === null ? null : ((nowPos - lo) / span) * 100);
	const thumbAt = $derived(app.followingNow && nowAt !== null ? nowAt : thumb ? ((thumb.i + thumb.frac - lo) / span) * 100 : 0);
	const value = $derived(thumb ? Math.min(hi, Math.max(lo, nearestSample(thumb, times.length))) : lo);
	const outOfRange = $derived(missed || (!!thumb && (sel < lo || sel > hi)));
	const atEnd = $derived(usable && value >= hi);

	const meta = $derived(VARIABLE_META[app.variable]);
	const point = $derived(data?.points.find((p) => p.location_id === app.locationId) ?? null);
	const place = $derived(point?.name.split(/\s*[,(]/)[0] ?? '');

	// pita dan sumbu dihitung ulang hanya bila data, lokasi, variabel, atau rentang berubah
	const runs = $derived.by(() => {
		if (!point) return [];
		const src = app.variable === 'hujan' ? point.rain_prob : app.variable === 'suhu' ? point.t : point.ws;
		return stripRuns(
			src.map((v) => rampClass(v, meta.lo, meta.hi)),
			lo,
			hi,
			app.variable === 'hujan' ? 'ending' : 'instant'
		);
	});
	let trackW = $state(0);
	const axis = $derived(sliderAxis(times, lo, hi, nowPos ?? -1, app.offsetS, trackW));

	const text = $derived(times.length ? app.timeLabel() : 'Menunggu data');
	const relative = $derived.by(() => {
		if (!times.length) return '';
		if (missed) return 'di luar rentang peta';
		if (outOfRange) return `di luar rentang ${app.rangeH} jam`;
		// data tersimpan yang sudah lewat tidak punya "sekarang"
		if (clock === null) return sel === nowIdx ? MAP_TIME.lastData : '';
		return relativeHours(times[sel], times[nowIdx]);
	});

	/** angka di jam data terpilih, apa adanya dari payload */
	const at = $derived(
		point && times.length
			? { rain: point.rain_prob[sel] ?? null, precip: point.precip[sel] ?? null, t: point.t[sel] ?? null, ws: point.ws[sel] ?? null, wd: point.wd[sel] ?? null }
			: null
	);
	const wind = $derived(at ? `${num(at.ws, 0)} km/jam${at.ws !== null && at.wd !== null ? ` dari ${compass(at.wd)}` : ''}` : '');
	const spoken = $derived(
		missed ? `${text}, ${relative}. ${MAP_TIME.showingNow}` : at ? `${text}, ${relative}, ${place}: ${app.variable === 'hujan' ? `${rainProb(app.rainBasis).name} ${pct(at.rain)}` : app.variable === 'suhu' ? `suhu ${num(at.t, 0)} °C` : `angin ${wind}`}` : text
	);

	/* ---------- pemutaran ---------- */

	let phase = $state<PlayPhase>('idle');
	let dragging = $state(false);

	const player = createPlayer({
		env: () => (usable ? { times, lo, hi, speed: app.speed, loop: app.loop, reduced: reducedMotion() } : null),
		read: () => app.cursorT,
		origin: () => times[nowIdx] ?? null,
		write: (t) => (app.cursorT = t),
		playing: () => app.playing,
		setPlaying: (on) => (app.playing = on),
		onPhase: (p) => (phase = p)
	});

	// pemutaran boleh juga dinyalakan dari luar lewat `app.playing`
	$effect(() => {
		if (app.playing) untrack(() => player.sync());
	});

	function step(hours: number) {
		player.stop();
		app.stepTime(hours);
	}
	function goNow() {
		player.stop();
		app.goNow();
	}

	function onInput(e: Event) {
		const t = times[Number((e.currentTarget as HTMLInputElement).value)];
		if (t === undefined) return;
		if (player.holding) player.scrubTo(t);
		else app.selectTime(t);
	}
	function onGrab(e: PointerEvent) {
		if (!usable || e.button !== 0) return;
		dragging = true;
		player.beginScrub();
	}
	function onRelease() {
		if (!dragging) return;
		dragging = false;
		player.endScrub();
	}

	onMount(() => {
		const when = () => usable;
		const unregister = registerShortcuts([
			{ id: 'waktu.putar', keys: 'Space', label: 'Putar atau jeda', group: 'waktu', order: 1, when, run: () => player.toggle() },
			{ id: 'waktu.mundur', keys: ',', label: 'Mundur satu jam', group: 'waktu', order: 2, when, repeat: true, run: () => step(-1) },
			{ id: 'waktu.maju', keys: '.', label: 'Maju satu jam', group: 'waktu', order: 3, when, repeat: true, run: () => step(1) },
			{ id: 'waktu.lambat', keys: '[', label: 'Pemutaran lebih lambat', group: 'waktu', order: 4, when, run: () => app.setSpeed(stepSpeed(app.speed, -1)) },
			{ id: 'waktu.cepat', keys: ']', label: 'Pemutaran lebih cepat', group: 'waktu', order: 5, when, run: () => app.setSpeed(stepSpeed(app.speed, 1)) },
			{ id: 'waktu.sekarang', keys: 'n', label: 'Kembali ke sekarang', group: 'waktu', order: 6, when, run: goNow },
			{ id: 'waktu.ulang', keys: 'l', label: 'Nyalakan atau matikan putar berulang', group: 'waktu', order: 7, when, run: () => app.setLoop(!app.loop) }
		]);
		const onVisibility = () => {
			if (document.visibilityState === 'hidden') player.stop();
		};
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			unregister();
			document.removeEventListener('visibilitychange', onVisibility);
			player.stop();
		};
	});

	const playLabel = $derived(app.playing ? 'Jeda' : atEnd ? 'Putar ulang dari awal' : 'Putar waktu');
</script>

<!-- slider bisa dilepas di luar elemennya -->
<svelte:window onpointerup={onRelease} onpointercancel={onRelease} />

<div class={['slider', { off: !usable }]} role="group" aria-label="Waktu pada peta">
	<div class="bar">
		<div class="transport">
			<button class="btn icon" onclick={() => player.toggle()} disabled={!usable} aria-label={playLabel} title="{playLabel} (Spasi)">
				<svg viewBox="0 0 16 16" aria-hidden="true">
					{#if app.playing}<path d="M4 3h3v10H4zM9 3h3v10H9z" />{:else}<path d="M4.5 2.5v11l9-5.5z" />{/if}
				</svg>
			</button>
			<button class="btn icon" onclick={() => step(-1)} disabled={!usable} aria-label="Mundur satu jam" title="Mundur satu jam ( , )">
				<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3h2v10H3zM13 3v10L6 8z" /></svg>
			</button>
			<button class="btn icon" onclick={() => step(1)} disabled={!usable} aria-label="Maju satu jam" title="Maju satu jam ( . )">
				<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11 3h2v10h-2zM3 3v10l7-5z" /></svg>
			</button>
		</div>

		<output class="readout tnum" aria-live="off">
			<strong>{text}</strong>
			{#if relative}<span class="rel">{relative}</span>{/if}
		</output>

		<div class="seg" role="group" aria-label="Kecepatan pemutaran">
			{#each PLAY_SPEEDS as s (s)}
				<button aria-pressed={app.speed === s} onclick={() => app.setSpeed(s)} disabled={!usable} title="Kecepatan {String(s).replace('.', ',')}× ( [ dan ] )">{String(s).replace('.', ',')}×</button>
			{/each}
		</div>
		<button class="btn" aria-pressed={app.loop} onclick={() => app.setLoop(!app.loop)} disabled={!usable} title="Putar berulang (L)">Berulang</button>
		<button class={['btn', { following: app.followingNow }]} aria-disabled={app.followingNow} onclick={goNow} disabled={!usable} title="Kembali ke sekarang (N)">Sekarang</button>
	</div>

	{#if missed}
		<p class="info">{MAP_TIME.showingNow} ({blockLabel(times[sel], app.offsetS)}). Data peta mulai {fmtDayClock(times[0], app.offsetS)}.</p>
	{:else if at}
		<div class="info">
			<span class="key">{app.variable === 'hujan' ? `${cap(rainProb(app.rainBasis).name)} per blok 3 jam` : meta.legend} di <strong>{place}</strong></span>
			<span class="vals tnum">
				<span class={['rain', { active: app.variable === 'hujan' }]}>Hujan {pct(at.rain)} <small>({blockLabel(times[sel], app.offsetS)})</small></span>
				<span class="mm">{num(at.precip, 1)} mm/jam</span>
				<span class={{ active: app.variable === 'suhu' }}>{num(at.t, 0)} °C</span>
				<span class={['wind', { active: app.variable === 'angin' }]}>Angin {wind}</span>
			</span>
		</div>
	{/if}

	<div class="track" bind:clientWidth={trackW}>
		<div class="ribbon" aria-hidden="true">
			{#each runs as r (r.at)}
				{#if r.cls > 0}<span style:left="{r.at}%" style:width="{r.width}%" style:background="var(--{meta.ramp}{r.cls})"></span>{/if}
			{/each}
			{#if usable && nowAt !== null}<i class="past" style:width="{nowAt}%"></i>{/if}
		</div>
		{#if usable}
			<div class="axis narrow" aria-hidden="true">
				{#each axis.ticks as t (t.at)}<span class={['tick', { day: t.day }]} style:left="{t.at}%">{t.label}</span>{/each}
				{#if nowAt !== null && axis.nowShift !== null}<span class="now-label" style:left="calc({nowAt}% + {axis.nowShift}px)">sekarang</span>{/if}
			</div>
			{#if nowAt !== null}<span class="now" style:left="{nowAt}%" aria-hidden="true"></span>{/if}
			<span class={['thumb', { still: phase === 'idle' && !dragging }]} style:left="{thumbAt}%" aria-hidden="true"></span>
		{/if}
		<input
			type="range"
			name="waktu"
			min={lo}
			max={hi}
			step="1"
			{value}
			oninput={onInput}
			onpointerdown={onGrab}
			disabled={!usable}
			aria-label="Waktu prakiraan pada peta"
			aria-valuetext={spoken}
		/>
	</div>
</div>

<style>
	.slider {
		flex: none;
		display: grid;
		gap: 6px;
		padding: 8px 16px 6px;
		background: var(--surface);
		border-top: 1px solid var(--line);
		container-type: inline-size;
	}
	.slider.off {
		color: var(--ink-2);
	}
	.bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}
	.transport {
		display: flex;
		gap: 4px;
	}
	.icon {
		width: 34px;
		padding: 0;
		justify-content: center;
	}
	.icon svg {
		width: 16px;
		height: 16px;
		fill: currentColor;
	}
	.readout {
		flex: 1;
		min-width: 0;
		padding-left: 4px;
		font-size: 15px;
		white-space: nowrap;
	}
	.readout strong {
		font-weight: 650;
	}
	.rel {
		margin-left: 6px;
		color: var(--ink-2);
		font-size: 13px;
	}
	.seg {
		display: inline-flex;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		overflow: hidden;
	}
	.seg button {
		min-height: 30px;
		padding: 3px 8px;
		border: 0;
		border-left: 1px solid var(--line-strong);
		background: var(--surface);
		font-size: 13px;
		font-weight: 550;
		cursor: pointer;
	}
	.seg button:first-child {
		border-left: 0;
	}
	.seg button[aria-pressed='true'] {
		background: var(--nila);
		color: var(--nila-ink);
	}
	.seg button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.seg button:focus-visible {
		outline-offset: -2px;
	}
	.seg button[aria-pressed='true']:focus-visible {
		outline-color: var(--nila-ink);
	}
	.following {
		color: var(--ink-2);
		border-color: var(--line);
		cursor: default;
	}

	.info {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0 16px;
		font-size: 12px;
		font-stretch: 88%;
		color: var(--ink-2);
	}
	p.info {
		margin: 0;
	}
	.key strong {
		color: var(--ink);
		font-weight: 650;
	}
	.vals {
		display: flex;
		gap: 10px;
		white-space: nowrap;
	}
	.vals small {
		font-size: inherit;
		font-weight: 400;
		color: var(--ink-2);
	}
	.vals .active {
		color: var(--ink);
		font-weight: 650;
	}
	/* lebar tetap supaya angka di sebelahnya tidak bergeser selama pemutaran */
	.vals .rain {
		min-width: 13.5em;
	}
	.vals .mm {
		min-width: 5em;
	}
	.vals .wind {
		min-width: 10.5em;
	}

	.track {
		position: relative;
		min-width: 0;
		height: 42px;
	}
	.ribbon {
		position: absolute;
		inset: 4px 0 auto 0;
		height: 18px;
		border-radius: 3px;
		overflow: hidden;
		background: var(--surface-2);
	}
	.ribbon span {
		position: absolute;
		inset-block: 0;
	}
	/* jam yang sudah lewat: diarsir dan dipudarkan */
	.past {
		position: absolute;
		inset: 0 auto 0 0;
		background:
			repeating-linear-gradient(-45deg, var(--surface) 0 1.5px, transparent 1.5px 5px),
			color-mix(in srgb, var(--surface) 40%, transparent);
	}
	.now {
		position: absolute;
		top: 0;
		height: 40px;
		border-left: 1.5px dashed var(--ink);
		pointer-events: none;
	}
	.thumb {
		position: absolute;
		top: 0;
		width: 4px;
		height: 26px;
		margin-left: -2px;
		background: var(--nila);
		border-radius: 2px;
		box-shadow: 0 0 0 2px var(--surface);
		pointer-events: none;
	}
	.thumb::after {
		content: '';
		position: absolute;
		left: 50%;
		top: 50%;
		width: 12px;
		height: 12px;
		translate: -50% -50%;
		border-radius: 50%;
		background: var(--nila);
		box-shadow: 0 0 0 2px var(--surface);
	}
	/* lompatan (langkah satu jam, "Sekarang", pilihan dari timeline) diluncurkan; pemutaran dan geseran mengatur posisinya sendiri */
	.thumb.still {
		transition: left var(--dur-2) var(--ease-out);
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
	input[type='range']:disabled {
		cursor: default;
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
		outline-offset: 1px;
	}
	.axis {
		position: absolute;
		inset: 25px 0 0 0;
		font-size: 11.5px;
		line-height: 15px;
		color: var(--ink-2);
		pointer-events: none;
	}
	.axis span {
		position: absolute;
		top: 0;
		padding-left: 4px;
		white-space: nowrap;
	}
	.tick {
		min-height: 5px;
		border-left: 1px solid var(--line-strong);
	}
	.tick.day {
		min-height: 15px;
		border-left-color: var(--ink-2);
		color: var(--ink);
		font-weight: 600;
	}
	.now-label {
		color: var(--ink);
		font-weight: 650;
	}
	@container (max-width: 600px) {
		.rel {
			display: none;
		}
	}
	@media (max-width: 760px) {
		.slider {
			padding: 8px 10px 6px;
		}
		.vals {
			flex-wrap: wrap;
			gap: 0 10px;
		}
	}
</style>
