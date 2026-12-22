<!--
  Tabel angka: kepala dan kolom pertama lengket, angka tabular, dan tombol unduh CSV. CSV memuat nilai
  mentah payload. `fold` melipat tabel panjang; barisnya baru dibuat ketika dibuka.
-->
<script lang="ts" generics="R">
	import { app } from '../../state/app.svelte';
	import { download, fileName, toCsv } from '../../util/csv';
	import { DASH, num } from '../../util/format';
	import Tanda from './Tanda.svelte';
	import type { Badge, Col } from './cols';
	import { view } from './view.svelte';

	interface Props {
		title: string;
		/** nama isi pada nama berkas CSV */
		file: string;
		cols: Array<Col<R>>;
		rows: readonly R[];
		badge?: Badge | null;
		note?: string;
		/** tinggi maksimum sebelum menggulung, px */
		max?: number;
		fold?: boolean;
		empty?: string;
		/** waktu baris: baris jam yang sedang dibaca ikut disorot */
		rowTime?: (row: R) => number;
		readT?: number | null;
		onpick?: (row: R) => void;
		current?: (row: R) => boolean;
	}
	let { title, file, cols, rows, badge = null, note, max = 380, fold = false, empty = 'Tidak ada baris.', rowTime, readT = null, onpick, current }: Props = $props();

	let opened = $state(false);
	const show = $derived(!fold || opened);
	const groups = $derived.by(() => {
		if (!cols.some((c) => c.group)) return [];
		const out: Array<{ key: number; text: string; span: number }> = [];
		cols.forEach((c, i) => {
			const last = out[out.length - 1];
			if (last && last.text === (c.group ?? '')) last.span++;
			else out.push({ key: i, text: c.group ?? '', span: 1 });
		});
		return out;
	});

	function cell(c: Col<R>, r: R, i: number): string {
		if (c.text) return c.text(r, i);
		const v = c.value(r, i);
		return typeof v === 'number' ? num(v, c.digits ?? 1) : (v ?? DASH);
	}
	function save() {
		const env = app.analysis.env ?? app.forecast.env;
		const head = cols.map((c) => [c.group, c.head].filter(Boolean).join(' · ') + (c.unit ? ` (${c.unit})` : ''));
		const body = rows.map((r, i) => cols.map((c) => c.value(r, i)));
		download(fileName(app.locationId ?? 'lokasi', file, env?.generated_at ?? app.now, app.offsetS, 'csv'), toCsv(head, body, view.csv), 'text/csv;charset=utf-8');
	}
</script>

{#snippet caption()}
	<span class="t">{title}</span>
	{#if badge}<Tanda kind={badge} />{/if}
	<span class="n tnum">{num(rows.length, 0)} baris</span>
{/snippet}

{#snippet body()}
	{#if note}<p class="note">{note}</p>{/if}
	{#if rows.length === 0}
		<p class="note">{empty}</p>
	{:else}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="scroll" style:max-height="{max}px" tabindex="0" role="region" aria-label={title}>
			<table class="tnum">
				<thead>
					{#if groups.length}
						<tr class="groups">{#each groups as g (g.key)}<th colspan={g.span} scope="colgroup" class={{ blank: !g.text }}>{g.text}</th>{/each}</tr>
					{/if}
					<tr class={{ second: groups.length > 0 }}>
						{#each cols as c, k (k)}
							<th scope="col" class={{ left: c.left || k === 0 }} title={c.title}>
								{#if c.color}<i class="sw" style:background="var({c.color})" aria-hidden="true"></i>{/if}{c.head}{#if c.unit}<small>{c.unit}</small>{/if}
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each rows as r, i (i)}
						{const t = $derived(rowTime ? rowTime(r) : null)}
						<tr
							class={{ read: t !== null && t === readT, cur: current?.(r) }}
							onpointerenter={rowTime ? () => (view.hoverT = t) : undefined}
							onpointerleave={rowTime ? () => (view.hoverT = null) : undefined}
						>
							{#each cols as c, k (k)}
								{#if k === 0}
									<th scope="row" class="left">{#if onpick}<button class="pick" onclick={() => onpick(r)}>{cell(c, r, i)}</button>{:else}{cell(c, r, i)}{/if}</th>
								{:else}
									<td class={[c.left && 'left', c.tone?.(r, i)]}>{cell(c, r, i)}</td>
								{/if}
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
{/snippet}

<div class="dt">
	{#if fold}
		<details bind:open={opened}>
			<summary>{@render caption()}</summary>
			{#if show}{@render body()}{/if}
		</details>
	{:else}
		<p class="cap">{@render caption()}</p>
		{@render body()}
	{/if}
	{#if rows.length}<button class="btn quiet csv" onclick={save} aria-label="Unduh CSV: {title}">CSV</button>{/if}
</div>

<style>
	.dt {
		position: relative;
		min-width: 0;
	}
	.cap,
	summary {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 24px;
		padding-right: 48px;
		font-size: 12.5px;
	}
	summary {
		width: 100%;
		cursor: pointer;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary::before {
		content: '▸';
		color: var(--ink-2);
		font-size: 11px;
	}
	details[open] > summary::before {
		content: '▾';
	}
	summary:hover .t {
		color: var(--nila);
	}
	.t {
		font-weight: 650;
	}
	.n {
		color: var(--ink-2);
		font-size: 11.5px;
	}
	.csv {
		position: absolute;
		top: 0;
		right: 0;
		min-height: 24px;
		padding-block: 0;
		font-size: 12px;
	}
	.note {
		max-width: 110ch;
		margin: 0 0 4px;
		font-size: 12px;
		color: var(--ink-2);
		text-wrap: pretty;
	}
	.scroll {
		overflow: auto;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
	}
	table {
		width: 100%;
		border-collapse: separate;
		border-spacing: 0;
		font-size: 12px;
		line-height: 1.25;
	}
	th,
	td {
		padding: 3px 7px;
		text-align: right;
		white-space: nowrap;
		border-bottom: 1px solid var(--line);
		font-weight: 400;
	}
	.left {
		text-align: left;
	}
	td.left {
		white-space: normal;
		min-width: 9ch;
	}
	thead th {
		position: sticky;
		top: 0;
		z-index: 1;
		height: 24px;
		background: var(--surface-2);
		color: var(--ink-2);
		font-size: 11.5px;
		font-weight: 600;
		border-bottom-color: var(--line-strong);
	}
	thead tr.second th {
		top: 22px;
	}
	.groups th {
		height: 22px;
		padding-block: 2px;
		text-align: center;
		border-left: 1px solid var(--line);
		color: var(--ink);
	}
	.groups th.blank {
		border-left-color: transparent;
	}
	thead small {
		margin-left: 3px;
		font-size: 10.5px;
		font-weight: 400;
	}
	tr > th:first-child {
		position: sticky;
		left: 0;
		z-index: 1;
		background: var(--surface);
	}
	tbody th {
		font-weight: 550;
	}
	thead tr > th:first-child {
		z-index: 2;
		background: var(--surface-2);
	}
	/* sel berwarna tetap warnanya: di sana latar adalah nilainya */
	tbody tr:hover > th:first-child,
	tbody tr:hover > td:not(.n1, .n2, .n3, .n4, .n5, .dm1, .dm2, .dm3, .dp1, .dp2, .dp3) {
		background-color: var(--surface-2);
	}
	tbody tr.read > th:first-child,
	tbody tr.read:hover > th:first-child,
	tbody tr.read > td:not(.n1, .n2, .n3, .n4, .n5, .dm1, .dm2, .dm3, .dp1, .dp2, .dp3) {
		background-color: var(--nila-soft);
	}
	tr.cur > th {
		box-shadow: inset 3px 0 0 var(--nila);
	}
	tbody tr:last-child > * {
		border-bottom: 0;
	}
	.sw {
		display: inline-block;
		width: 8px;
		height: 8px;
		margin-right: 4px;
		border-radius: 2px;
	}
	.pick {
		padding: 0;
		border: 0;
		background: none;
		color: var(--nila);
		font-weight: 600;
		cursor: pointer;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	td.strong {
		font-weight: 700;
	}
	td.dim {
		color: var(--ink-2);
	}
	/* skala netral: abu-abu makin pekat = nilai makin besar, tanpa arti baik atau buruk */
	tbody td.n1 {
		background: color-mix(in srgb, var(--ink-2) 9%, var(--surface));
	}
	tbody td.n2 {
		background: color-mix(in srgb, var(--ink-2) 19%, var(--surface));
	}
	tbody td.n3 {
		background: color-mix(in srgb, var(--ink-2) 30%, var(--surface));
	}
	tbody td.n4 {
		background: color-mix(in srgb, var(--ink-2) 86%, var(--surface));
		color: var(--surface);
	}
	tbody td.n5 {
		background: var(--ink-2);
		background: color-mix(in srgb, var(--ink) 92%, var(--surface));
		color: var(--surface);
	}
	/* skala dua arah berpusat di 0: biru = di bawah nol, jingga = di atas nol */
	tbody td.dm1 {
		background: color-mix(in srgb, var(--s1) 16%, var(--surface));
	}
	tbody td.dm2 {
		background: color-mix(in srgb, var(--s1) 32%, var(--surface));
	}
	tbody td.dm3 {
		background: color-mix(in srgb, var(--s1) 52%, var(--surface));
	}
	tbody td.dp1 {
		background: color-mix(in srgb, var(--s2) 16%, var(--surface));
	}
	tbody td.dp2 {
		background: color-mix(in srgb, var(--s2) 32%, var(--surface));
	}
	tbody td.dp3 {
		background: color-mix(in srgb, var(--s2) 52%, var(--surface));
	}
</style>
