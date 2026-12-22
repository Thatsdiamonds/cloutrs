<!--
  Pita blok 3 jam: dari blok yang sedang berjalan sampai akhir prakiraan. Angka dan warnanya memakai
  skala yang sama dengan lingkaran di peta. Tiap kolom adalah tombol yang memindahkan waktu terpilih;
  hanya satu kolom yang masuk urutan Tab, sisanya dijangkau dengan panah kiri dan kanan.
-->
<script lang="ts">
	import type { WeightBasis } from '../api/types';
	import { rainProb } from '../copy';
	import { VARIABLE_META } from '../map/points';
	import type { Variable } from '../state/app.svelte';
	import { amountText, blockStamp, clockRange, compassLong, type BlockView } from '../util/card';
	import { num, pct } from '../util/format';
	import { rampClass, rampInk } from '../util/series';
	import { dayName, localParts } from '../util/time';

	interface Props {
		blocks: BlockView[];
		variable: Variable;
		/** menentukan arti angka hujan */
		basis: WeightBasis;
		offsetS: number;
		/** blok yang memuat waktu terpilih; -1 selama mengikuti "sekarang" */
		selected: number;
		/** blok yang sedang berjalan; -1 bila tidak ada */
		current: number;
		onselect: (t: number) => void;
	}
	let { blocks, variable, basis, offsetS, selected, current, onselect }: Props = $props();

	const meta = $derived(VARIABLE_META[variable]);
	const hasBmkg = $derived(variable === 'hujan' && blocks.some((b) => b.bmkgRain !== null));
	const words = $derived(rainProb(basis));
	const caption = $derived(
		variable === 'hujan' ? words.block : variable === 'suhu' ? 'Suhu rata-rata per blok 3 jam' : 'Angin tertinggi per blok 3 jam'
	);

	let rowEl = $state<HTMLDivElement | null>(null);
	let focusFrom = $state<number | null>(null);
	const tabStop = $derived.by(() => {
		const i = blocks.findIndex((b) => b.from === focusFrom);
		return i >= 0 ? i : Math.max(0, selected >= 0 ? selected : current);
	});

	const two = (n: number): string => (n < 10 ? `0${n}` : String(n));

	function shownMm(v: number | null): string {
		if (v === null) return '–';
		if (v < 0.05) return '0';
		return v < 1 ? '<1' : num(v, 0);
	}

	const cells = $derived(
		blocks.map((b, i) => {
			const v = variable === 'hujan' ? b.prob : variable === 'suhu' ? b.t : b.ws;
			const cls = rampClass(v, meta.lo, meta.hi);
			const h = localParts(b.from, offsetS).h;
			const mm = amountText(b.precip);
			const value =
				variable === 'hujan'
					? `${words.name} ${v === null ? 'belum tersedia' : pct(v)}${mm ? `, takaran model ${mm}` : ''}`
					: variable === 'suhu'
						? `suhu ${v === null ? 'belum tersedia' : `${num(v, 0)} °C`}`
						: `angin ${v === null ? 'belum tersedia' : `${num(v, 0)} km/jam${b.wd !== null ? ` dari ${compassLong(b.wd)}` : ''}`}`;
			const bmkg = hasBmkg ? `, BMKG: ${b.bmkgDesc?.toLowerCase() ?? 'belum ada data'}` : '';
			return {
				from: b.from,
				text: v === null ? '–' : variable === 'hujan' ? String(Math.round(v * 100)) : num(v, 0),
				bg: cls > 0 ? `var(--${meta.ramp}${cls})` : 'var(--r0)',
				ink: cls > 0 ? rampInk(cls) : 'var(--ink-2)',
				mm: shownMm(b.precip),
				rain: b.bmkgRain,
				hour: two(h),
				day: i === 0 || h === 0 ? dayName(b.from, offsetS) : null,
				label: `${dayName(b.from, offsetS, true)} ${clockRange(b.from, b.to, offsetS)}: ${value}${bmkg}`
			};
		})
	);

	function onkeydown(e: KeyboardEvent) {
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		const last = cells.length - 1;
		const next = e.key === 'ArrowRight' ? tabStop + 1 : e.key === 'ArrowLeft' ? tabStop - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
		if (next === null) return;
		e.preventDefault();
		rowEl?.querySelectorAll<HTMLButtonElement>('button')[Math.min(last, Math.max(0, next))]?.focus();
	}
</script>

<div class="strip">
	<p class="cap">
		<span title={variable === 'hujan' ? words.explain : undefined}>{caption}</span>{#if hasBmkg}<span class="key"><i class="dot" aria-hidden="true"></i>BMKG menyebut hujan</span>{/if}
	</p>
	<div class="grid narrow tnum">
		<div class="names" aria-hidden="true">
			<span class="day"></span>
			<span class="tile">{variable === 'hujan' ? '%' : variable === 'suhu' ? '°C' : 'km/jam'}</span>
			{#if variable === 'hujan'}<span class="mm">mm</span>{/if}
			{#if hasBmkg}<span class="off">BMKG</span>{/if}
			<span class="hour">mulai</span>
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div class="cells" role="group" aria-label={caption} bind:this={rowEl} {onkeydown}>
			{#each cells as c, i (c.from)}
				<button
					type="button"
					class={{ now: i === current, first: c.day !== null && i > 0 }}
					aria-pressed={i === selected}
					aria-label="{c.label}{i === current ? ' (sedang berjalan)' : ''}"
					title={c.label}
					tabindex={i === tabStop ? 0 : -1}
					onfocus={() => (focusFrom = c.from)}
					onclick={() => onselect(blockStamp(c.from))}
				>
					<span class="day">{c.day ?? ''}</span>
					<span class={['tile', { long: c.text.length > 2 }]} style:background={c.bg} style:color={c.ink}>{c.text}</span>
					{#if variable === 'hujan'}<span class="mm">{c.mm}</span>{/if}
					{#if hasBmkg}<span class="off">{#if c.rain === 1}<i class="dot"></i>{:else if c.rain === 0}–{/if}</span>{/if}
					<span class="hour">{c.hour}</span>
				</button>
			{/each}
		</div>
	</div>
</div>

<style>
	.cap {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0 12px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.key {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.grid {
		display: grid;
		grid-template-columns: 38px minmax(0, 1fr);
		margin-top: 2px;
		font-size: 11.5px;
		line-height: 14px;
	}
	.names,
	button {
		display: grid;
		grid-auto-rows: min-content;
	}
	.names {
		color: var(--ink-2);
	}
	.names .tile {
		place-items: center start;
	}
	.cells {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
	}
	button {
		min-width: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: none;
		font: inherit;
		text-align: center;
		cursor: pointer;
		transition: background-color var(--dur-1) var(--ease-out);
	}
	button:hover {
		background: var(--surface-2);
	}
	button:active {
		background: var(--nila-soft);
	}
	.day {
		height: 14px;
		overflow: visible;
		white-space: nowrap;
		text-align: left;
		padding-left: 3px;
		font-weight: 650;
	}
	.first {
		box-shadow: inset 1px 0 0 var(--line-strong);
	}
	.tile {
		display: grid;
		place-items: center;
		height: 24px;
		margin-inline: 1px;
		font-weight: 650;
		font-size: 12px;
	}
	/* "100" di kolom sempit */
	.tile.long {
		font-size: 10.5px;
		letter-spacing: -0.04em;
	}
	.mm,
	.off,
	.hour {
		height: 14px;
		color: var(--ink-2);
	}
	.dot {
		display: inline-block;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--s7);
	}
	.now .hour {
		color: var(--ink);
		font-weight: 700;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	[aria-pressed='true'] .tile {
		outline: 2px solid var(--nila);
		outline-offset: 1px;
	}
	[aria-pressed='true'] .hour {
		color: var(--nila);
		font-weight: 700;
	}
	button:focus-visible {
		outline-offset: 1px;
		z-index: 1;
	}
</style>
