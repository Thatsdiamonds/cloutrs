<!--
  Hujan per blok 3 jam pada sumbu waktu timeline. Dua besaran, dua bentuk, supaya tidak pernah
  dibandingkan lewat gelap-terang yang sama:

    peluang hujan Gabungan Clout (%)  : batang, tingginya = peluang, angkanya dicetak; tanpa kalibrasi = porsi model
    suara model                       : berapa model cuaca yang memprakirakan hujan
    takaran (mm per 3 jam)            : kotak pada ramp biru, satu baris per sumber

  Sumber kategori (BMKG, stasiun) hanya tahu hujan atau tidak; hujannya digambar sebagai titik
  berbingkai, bukan warna takaran.
-->
<script lang="ts">
	import type { CompareData, N, RainStripRow, WeightBasis } from '../api/types';
	import { rainProb, TERMS, VALIDATION } from '../copy';
	import { frameCells, type FrameCell, type TimeMarks } from '../util/axis';
	import { num } from '../util/format';
	import { BLOCK_S, RAIN_MM_LEGEND, rainMmClass, shortLabel, type RainVote } from '../util/series';
	import LaneRow from './LaneRow.svelte';

	interface Props {
		strip: CompareData['rain_strip'];
		/** baris takaran yang digambar, sudah berurutan */
		rows: RainStripRow[];
		/** peluang hujan gabungan per blok; null bila payload tidak membawanya */
		prob: ReadonlyArray<N> | null;
		/** menentukan arti angka peluangnya */
		basis: WeightBasis;
		/** suara model per blok; null bila tidak ada baris model */
		votes: RainVote[] | null;
		marks: TimeMarks;
		/** lebar bidang gambar, px */
		trackPx: number;
		/** blok yang sedang dibaca kursor; -1 = tidak ada */
		readBlock: number;
		/** sumber yang sedang disorot; baris lain diredupkan */
		focusId: string | null;
		primary: boolean;
	}
	let { strip, rows, prob, basis, votes, marks, trackPx, readBlock, focusId, primary }: Props = $props();

	const words = $derived(rainProb(basis));
	/** tinggi jalur angka di atas batang peluang, px */
	const NUM_H = 12;

	const blocks = $derived(frameCells(marks.frame, strip.times, BLOCK_S));
	/** Lebar bagian blok yang tampil, px. Angka hanya dicetak bila muat; nilainya tetap ada di bacaan kursor. */
	const cellPx = (b: FrameCell): number => (trackPx * b.width) / 100;
	const probH = $derived(primary ? 46 : 38);
	const focused = $derived(focusId !== null && rows.some((r) => r.id === focusId));
	const mm = (v: number): string => num(v, Number.isInteger(v) ? 0 : 1);

	type Kind = 'value' | 'dry' | 'yes' | 'none';
	function amount(r: RainStripRow, j: number): { kind: Kind; bg: string | null } {
		const k = rainMmClass(r.precip[j] ?? null, strip.threshold_mm);
		if (k > 0) return { kind: 'value', bg: `var(--r${k})` };
		if (k === 0) return { kind: 'dry', bg: null };
		const bit = r.rain[j] ?? null;
		return { kind: bit === 1 ? 'yes' : bit === 0 ? 'dry' : 'none', bg: null };
	}
</script>

<div class="grid">
	{#if prob}
		<p class="cap" title={words.explain}>{words.block}, % menurut {TERMS.blend}.{basis === 'equal' ? '' : ` ${VALIDATION.blocksHigh}`}</p>
		<LaneRow label={basis === 'equal' ? 'Porsi %' : 'Peluang %'} title="{words.block}, {TERMS.blend}" {marks} height={probH} lead>
			<i class="guide" style:top="{NUM_H + (probH - NUM_H) / 2}px" aria-hidden="true"></i>
			{#each blocks as b (b.j)}
				{const p = $derived(prob[b.j] ?? null)}
				<i class={['pcell', { none: p === null, read: b.j === readBlock }]} style:left="{b.left}%" style:width="calc({b.width}% - 1px)">
					{#if p !== null}
						<span class="pnum tnum">{cellPx(b) >= (p >= 0.995 ? 20 : 14) ? Math.round(p * 100) : ''}</span>
						<span class="parea"><b style:height="{Math.min(1, Math.max(0, p)) * 100}%"></b></span>
					{/if}
				</i>
			{/each}
		</LaneRow>
	{/if}
	{#if votes}
		<LaneRow label="Model hujan" title="Jumlah model cuaca yang memprakirakan hujan (≥ {mm(strip.threshold_mm)} mm) pada blok itu, dari yang punya prakiraan" {marks} height={16}>
			{#each blocks as b (b.j)}
				{const v = $derived(votes[b.j])}
				{#if v && v.of > 0}
					<i class={['vcell', 'tnum', { all: v.yes === v.of, zero: v.yes === 0, read: b.j === readBlock }]} style:left="{b.left}%" style:width="calc({b.width}% - 1px)">
						{#if cellPx(b) >= 9}{v.yes}{/if}{#if cellPx(b) >= 22}<small>/{v.of}</small>{/if}
					</i>
				{/if}
			{/each}
		</LaneRow>
	{/if}

	{#if rows.length > 0}
		<p class={['cap', { gap: !!prob || !!votes }]}>Takaran hujan, mm per blok 3 jam.</p>
		{#each rows as r (r.id)}
			<LaneRow label={shortLabel(r.id, r.role, r.label)} title={r.label} source={r} {marks} height={primary ? 20 : 17} dim={focused && focusId !== r.id} lead={r.role === 'blend'}>
				{#each blocks as b (b.j)}
					{const cell = $derived(amount(r, b.j))}
					<i class={['cell', cell.kind, { read: b.j === readBlock }]} style:left="{b.left}%" style:width="calc({b.width}% - 1px)" style:background={cell.bg}></i>
				{/each}
			</LaneRow>
		{/each}
		<p class="key">
			<span><i class="kc dry"></i>kering (&lt; {mm(strip.threshold_mm)} mm)</span>
			{#each RAIN_MM_LEGEND as k (k.cls)}
				<span>
					<i class="kc" style:background="var(--r{k.cls})"></i>{k.to === null ? `≥ ${mm(k.from ?? strip.threshold_mm)}` : `${mm(k.from ?? strip.threshold_mm)}–${mm(k.to)}`}
				</span>
			{/each}
			<span><i class="kc yes"></i>hujan, tanpa takaran (BMKG, stasiun)</span>
			<span><i class="kc none"></i>tidak ada data</span>
		</p>
	{/if}
</div>

<style>
	.grid {
		display: grid;
		gap: 2px;
		margin-top: 4px;
	}
	.cap {
		padding-left: var(--ax-l);
		font-size: 11.5px;
		line-height: 1.3;
		color: var(--ink-2);
	}
	.cap.gap {
		margin-top: 8px;
	}
	i {
		font-style: normal;
	}

	/* ---- peluang: batang ---- */
	.guide {
		position: absolute;
		left: 0;
		right: 0;
		height: 0;
		border-top: 1px dotted var(--line-strong);
	}
	.pcell {
		position: absolute;
		top: 0;
		bottom: 0;
		display: grid;
		grid-template-rows: 12px 1fr;
	}
	.pnum {
		overflow: hidden;
		text-align: center;
		font-size: 10.5px;
		font-weight: 650;
		font-stretch: 80%;
		line-height: 12px;
		color: var(--ink);
	}
	.parea {
		position: relative;
		background: var(--surface-2);
		border-radius: 1px;
	}
	.parea b {
		position: absolute;
		inset: auto 0 0 0;
		min-height: 1px;
		border-radius: 1px 1px 0 0;
		background: color-mix(in srgb, var(--ink) 78%, var(--surface));
	}
	.pcell.read .parea {
		box-shadow: 0 0 0 1.5px var(--nila);
	}

	/* ---- suara model: angka saja ---- */
	.vcell {
		position: absolute;
		top: 0;
		bottom: 0;
		overflow: hidden;
		text-align: center;
		font-size: 10.5px;
		font-stretch: 80%;
		line-height: 16px;
		color: var(--ink-2);
		white-space: nowrap;
	}
	.vcell small {
		font-size: 9.5px;
		color: var(--ink-3);
	}
	.vcell.all {
		color: var(--ink);
		font-weight: 700;
	}
	.vcell.zero {
		color: var(--ink-3);
	}
	.vcell.read {
		box-shadow: inset 0 0 0 1px var(--nila);
		border-radius: 1px;
	}

	/* ---- takaran: kotak ---- */
	.cell,
	.kc {
		border-radius: 1px;
		background: var(--r0);
	}
	.cell {
		position: absolute;
		top: 0;
		bottom: 0;
		display: grid;
		place-items: center;
	}
	.cell.read {
		box-shadow: inset 0 0 0 1.5px var(--nila);
	}
	.none,
	.kc.none {
		background: repeating-linear-gradient(135deg, transparent 0 3px, var(--line) 3px 4px);
	}
	.yes {
		box-shadow: inset 0 0 0 1.5px var(--r4);
	}
	.cell.yes.read {
		box-shadow:
			inset 0 0 0 1.5px var(--nila),
			inset 0 0 0 3px var(--r4);
	}
	.yes::after {
		content: '';
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--r4);
	}
	.key {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 10px;
		margin-top: 4px;
		padding-left: var(--ax-l);
		font-size: 11.5px;
		color: var(--ink-2);
	}
	.key span {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}
	.kc {
		display: inline-grid;
		place-items: center;
		width: 14px;
		height: 11px;
		outline: 1px solid var(--line);
		outline-offset: -1px;
	}
</style>
