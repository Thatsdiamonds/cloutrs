<!--
  Papan skor: ketepatan tiap sumber terhadap pengamatan stasiun, per umur prakiraan.
  Semua angka dari payload `scores`. Yang dihitung di sini hanya perbandingan antarbaris
  (lihat util/scores.ts), pada ketelitian yang tercetak supaya dua angka kembar tidak ditandai berbeda.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import type { Lead, N, ScoreRow } from '../api/types';
	import { COVERAGE, TERMS, VALIDATION } from '../copy';
	import { app } from '../state/app.svelte';
	import { panelStatus, type PanelStatus } from '../state/panel';
	import { num, pct, signed } from '../util/format';
	import { baseRateRegime, blendStanding, cellMark, columnMarks, groupRows, leadForReading, roundTo, type Better, type CellMark } from '../util/scores';
	import { seriesRank } from '../util/series';
	import { fmtIsoDate } from '../util/time';
	import Panel from './Panel.svelte';
	import SeriesSwatch from './SeriesSwatch.svelte';

	interface Col {
		key: keyof ScoreRow;
		label: string;
		/** arah "lebih baik"; null = tidak dibandingkan */
		better: Better | null;
		/** angka di belakang koma pada nilai mentahnya yang masih terlihat setelah dicetak */
		digits: 0 | 2 | 3;
		fmt: (v: N) => string;
		/** digambar juga sebagai batang pada skala bersama dan diuji terhadap klimatologi */
		bar?: boolean;
		weight?: boolean;
	}
	const COLS_RAIN: Col[] = [
		{ key: 'rain_csi_daily', label: 'CSI harian', better: 'high', digits: 2, fmt: (v) => num(v, 2) },
		{ key: 'rain_pod_daily', label: 'POD', better: 'high', digits: 2, fmt: pct },
		{ key: 'rain_far_daily', label: 'FAR', better: 'low', digits: 2, fmt: pct },
		{ key: 'rain_brier_daily', label: 'Brier harian', better: 'low', digits: 3, fmt: (v) => num(v, 3), bar: true },
		{ key: 'rain_csi_3h', label: 'CSI 3 jam', better: 'high', digits: 2, fmt: (v) => num(v, 2) },
		{ key: 'rain_brier_3h', label: 'Brier 3 jam', better: 'low', digits: 3, fmt: (v) => num(v, 3), bar: true },
		{ key: 'weight_rain', label: 'Bobot', better: null, digits: 2, fmt: pct, weight: true }
	];
	const COLS_TEMP: Col[] = [
		{ key: 't_mae', label: 'MAE (°C)', better: 'low', digits: 2, fmt: (v) => num(v, 2) },
		{ key: 't_mae_debiased', label: 'MAE tanpa bias', better: 'low', digits: 2, fmt: (v) => num(v, 2) },
		{ key: 't_bias', label: 'Bias (°C)', better: null, digits: 2, fmt: (v) => signed(v, 2) },
		{ key: 'n_hours', label: 'Jam dinilai', better: null, digits: 0, fmt: (v) => num(v, 0) },
		{ key: 'weight_t', label: 'Bobot', better: null, digits: 2, fmt: pct, weight: true }
	];
	const LEAD_TEXT: Record<Lead, string> = { d0: 'beberapa jam sebelumnya', d1: 'sehari sebelumnya', d2: 'dua hari sebelumnya' };
	const MARK_TEXT: Record<Exclude<CellMark, null>, string> = {
		best: 'terbaik',
		matched: 'menyamai atau melampaui yang terbaik',
		'no-skill': 'tidak lebih baik daripada klimatologi'
	};

	const loc = $derived(app.location);
	const unavailable = $derived(loc?.coverage === 'none');
	const loaded = $derived(panelStatus(app.scores.view, app.now, (e) => e.data.basis === 'none' || e.data.buckets.length === 0));
	// tanpa stasiun pembanding tidak ada yang perlu ditunggu atau dicoba lagi: keterangannya langsung tampil
	const status = $derived<PanelStatus>(unavailable ? { ...loaded, state: 'ready', refreshing: false } : loaded);
	const s = $derived(app.scores.data);

	let pick = $state<Lead | null>(null);
	const wanted = $derived<Lead>(pick ?? leadForReading(app.selectedT, app.now));
	const bucket = $derived(s ? (s.buckets.find((b) => b.lead === wanted) ?? s.buckets.find((b) => b.lead === 'd1') ?? s.buckets[0] ?? null) : null);

	const group = $derived<'hujan' | 'suhu'>(app.variable === 'suhu' ? 'suhu' : 'hujan');
	// bobot kelompok "beberapa jam sebelumnya" tidak dipakai prakiraan mana pun, jadi tidak ditampilkan
	const cols = $derived((group === 'suhu' ? COLS_TEMP : COLS_RAIN).filter((c) => !c.weight || bucket?.lead !== 'd0'));

	/** nilai pada ketelitian yang tercetak */
	function shownRow(r: ScoreRow): ScoreRow {
		const out: Record<string, unknown> = { ...r };
		for (const c of cols) {
			const v = r[c.key];
			if (typeof v === 'number') out[c.key] = roundTo(v, c.digits);
		}
		return out as unknown as ScoreRow;
	}
	const rows = $derived((bucket?.rows ?? []).map(shownRow));
	// baris tanpa satu nilai pun di tab ini (mis. klimatologi pada suhu) tidak ditampilkan
	const grouped = $derived(groupRows(rows.filter((r) => cols.some((c) => c.better && r[c.key] !== null)), seriesRank));
	const marks = $derived(new Map(cols.filter((c) => c.better).map((c) => [c.key, columnMarks(rows, c.key, c.better as Better)])));
	const barMax = $derived(Math.max(0.001, ...rows.flatMap((r) => cols.filter((c) => c.bar).map((c) => (r[c.key] as N) ?? 0))));
	const standing = $derived(blendStanding(rows, cols));
	const regime = $derived(baseRateRegime(s?.rain_base_rate ?? null));
	const anyNoSkill = $derived(rows.some((r) => cols.some((c) => markOf(r, c) === 'no-skill')));

	function markOf(r: ScoreRow, c: Col): CellMark {
		const m = marks.get(c.key);
		return c.better && m ? cellMark(r, c.key, c.better, m, !!c.bar) : null;
	}
	/** Model yang keluar dari gabungan karena prakiraannya macet: skornya tetap ada, bobotnya nol. */
	const outOfBlend = (r: ScoreRow): boolean => r.role === 'model' && !r.in_blend;
	const names = (list: Col[]): string => list.map((c) => c.label.replace(' (°C)', '')).join(', ');

	const lenderId = $derived(loc?.weights_from ?? null);
	const lender = $derived(lenderId ? app.locationName(lenderId) : null);
	const near = $derived(loc?.nearest_station ?? null);

	let tablist = $state<HTMLDivElement | null>(null);
	function onTabKey(e: KeyboardEvent) {
		if (!s || !bucket || e.altKey || e.ctrlKey || e.metaKey) return;
		const n = s.buckets.length;
		const at = s.buckets.findIndex((b) => b.lead === bucket.lead);
		let to: number;
		if (e.key === 'ArrowRight') to = (at + 1) % n;
		else if (e.key === 'ArrowLeft') to = (at - 1 + n) % n;
		else if (e.key === 'Home') to = 0;
		else if (e.key === 'End') to = n - 1;
		else return;
		e.preventDefault();
		pick = s.buckets[to].lead;
		void tick().then(() => tablist?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
	}
</script>

{#snippet row(r: ScoreRow)}
	<tr class={{ blend: r.role === 'blend' }}>
		<th scope="row">
			<span class="who">
				{#if r.role === 'baseline'}<i class="none" aria-hidden="true"></i>{:else}<SeriesSwatch id={r.id} role={r.role} />{/if}
				<span>{r.role === 'blend' ? TERMS.blend : r.label}{#if outOfBlend(r)}<small>tidak ikut gabungan</small>{/if}</span>
			</span>
		</th>
		{#each cols as col (col.key)}
			{const v = $derived(r[col.key] as N)}
			{const mark = $derived(markOf(r, col))}
			<td class={mark ?? ''}>
				{#if mark === 'best' || mark === 'matched'}<span class="tick" aria-hidden="true">✓</span>{/if}{col.weight && outOfBlend(r) ? '–' : col.fmt(v)}{#if mark}<span class="sr-only"> ({MARK_TEXT[mark]})</span>{/if}
				{#if col.bar}<span class="bar" style:--p={v === null ? 0 : v / barMax} aria-hidden="true"></span>{/if}
			</td>
		{/each}
	</tr>
{/snippet}

<Panel
	title="Papan skor{s && !unavailable ? ` ${s.window_days} hari terakhir` : ''}"
	id="skor"
	{status}
	onretry={app.scores.retry}
	skeleton="220px"
	emptyText="Belum ada skor: jumlah hari yang bisa dicocokkan dengan stasiun belum cukup."
>
	{#if unavailable && loc}
		<p class="meta">
			<span class="cov" data-tier="none">{COVERAGE.none.label}</span>
		</p>
		<p class="lead">
			Ketepatan prakiraan di {loc.name} tidak bisa diperiksa{near ? `: stasiun cuaca terdekat (${near.name}) berjarak ${num(near.distance_km, 0)} km` : ''}. Karena itu tidak ada skor yang ditampilkan,
			dan angka prakiraannya adalah rata-rata sederhana model cuaca.
		</p>
	{:else if s && bucket}
		<p class="meta">
			{#if s.basis === 'borrowed'}
				<span class="cov" data-tier="derived">{lender ? `Skor milik ${lender}` : COVERAGE.derived.label}</span>
				<span>
					Di {loc?.name ?? 'lokasi ini'} tidak ada stasiun cuaca untuk mencocokkan prakiraan. Skor di bawah diukur
					{lender ? `di ${lender}, yang stasiunnya` : `dengan stasiun ${near?.name ?? 'terdekat'}, yang`}
					{near ? `berjarak ${num(near.distance_km, 0)} km` : 'jauh dari sini'}; ketepatan di {loc?.name ?? 'lokasi ini'} sendiri belum pernah diukur.
				</span>
			{:else if loc?.station}
				<span>Dicocokkan dengan stasiun {loc.station.name}{loc.station.distance_km < 1 ? ' di lokasi ini' : `, ${num(loc.station.distance_km, 0)} km dari lokasi ini`}.</span>
			{/if}
			{#if s.window_from && s.window_to}
				<span class="tnum">{fmtIsoDate(s.window_from)} sampai {fmtIsoDate(s.window_to)}, {bucket.n_days} hari.</span>
			{/if}
		</p>

		{#if s.buckets.length > 1}
			<div class="tabbar">
				<span class="tabs-label" id="skor-tabs">Prakiraan dibuat:</span>
				<div class="tabs" role="tablist" aria-labelledby="skor-tabs" tabindex="-1" bind:this={tablist} onkeydown={onTabKey}>
					{#each s.buckets as b (b.lead)}
						<button
							role="tab"
							id="skor-tab-{b.lead}"
							aria-controls="skor-tabpanel"
							aria-selected={b.lead === bucket.lead}
							tabindex={b.lead === bucket.lead ? 0 : -1}
							onclick={() => (pick = b.lead)}>{LEAD_TEXT[b.lead] ?? b.label}</button
						>
					{/each}
				</div>
			</div>
		{/if}

		<div id="skor-tabpanel" role={s.buckets.length > 1 ? 'tabpanel' : undefined} aria-labelledby={s.buckets.length > 1 ? `skor-tab-${bucket.lead}` : undefined}>
			{#if app.variable === 'angin'}
				<p class="note">Prakiraan angin belum dicocokkan dengan pengamatan. Yang tampil adalah skor hujan.</p>
			{/if}
			{#if bucket.lead === 'd0'}
				<p class="note">Skor di tab ini paling optimistis karena prakiraannya dibuat sesaat sebelum kejadian. Bobot tidak dihitung dari sini.</p>
			{/if}

			{#if standing}
				<p class="lead">
					{#if standing.best.length}{TERMS.blend} terbaik pada <strong>{names(standing.best)}</strong>.{:else}{TERMS.blend} tidak terbaik pada ukuran mana pun di tab ini.{/if}
					{#if standing.beaten.length}Ada sumber lain yang lebih baik pada <strong>{names(standing.beaten)}</strong>.{/if}
					{#if standing.behindBaseline.length}
						Pembanding sederhana mengungguli {TERMS.blend} pada {names(standing.behindBaseline.map((x) => x.col))}.
					{/if}
				</p>
			{/if}

			<div class="scroll">
				<table class="tnum">
					<caption class="sr-only">Skor {group} tiap sumber, prakiraan dibuat {LEAD_TEXT[bucket.lead] ?? bucket.label}, {bucket.n_days} hari</caption>
					<thead>
						<tr>
							<th scope="col">Sumber</th>
							{#each cols as col (col.key)}<th scope="col" class="narrow">{col.label}{#if col.bar}<span aria-hidden="true">*</span>{/if}</th>{/each}
						</tr>
					</thead>
					<tbody>
						{#each grouped.forecasters as r (r.id)}{@render row(r)}{/each}
					</tbody>
					{#if grouped.baselines.length}
						<tbody class="base">
							<tr class="divider"><th scope="rowgroup" colspan={cols.length + 1}>Pembanding sederhana, bukan prakiraan yang bersaing</th></tr>
							{#each grouped.baselines as r (r.id)}{@render row(r)}{/each}
						</tbody>
					{/if}
				</table>
			</div>

			<div class="key">
				<p>
					<span class="tick best-key" aria-hidden="true">✓</span> hijau: terbaik di kolomnya. <span class="tick" aria-hidden="true">✓</span> abu-abu: pembanding yang menyamai atau melampauinya.
					{#if anyNoSkill}Angka abu-abu dengan batang kosong: tidak lebih baik daripada Klimatologi.{/if}
				</p>
				{#if group === 'hujan'}
					<p>
						* Brier model tunggal dihitung dari tebakan hujan/tidak, sedangkan Brier {TERMS.blend} dari peluang. Perbandingan ini menguntungkan {TERMS.blend}.
					</p>
					<p>{VALIDATION.climatology}</p>
					<dl>
						<div><dt>CSI</dt><dd>ketepatan tebakan hujan, 0–1, makin tinggi makin baik</dd></div>
						<div><dt>POD</dt><dd>hari hujan yang tertebak</dd></div>
						<div><dt>FAR</dt><dd>alarm palsu: diprakirakan hujan, ternyata kering</dd></div>
						<div><dt>Brier</dt><dd>selisih peluang dari kejadian, makin rendah makin baik</dd></div>
						<div><dt>Klimatologi</dt><dd>menebak dari kebiasaan saja: seberapa sering hujan di stasiun itu, untuk 3 jam menurut jamnya</dd></div>
					</dl>
				{:else}
					<dl>
						<div><dt>MAE</dt><dd>rata-rata selisih suhu, tanpa melihat arah; makin rendah makin baik</dd></div>
						<div><dt>Bias</dt><dd>+ berarti terlalu panas, − terlalu dingin</dd></div>
						<div><dt>MAE tanpa bias</dt><dd>selisih yang tersisa setelah bias dikoreksi</dd></div>
					</dl>
				{/if}
				{#if cols.some((c) => c.weight)}
					<p>Bobot: porsi tiap model dalam {TERMS.blend} untuk prakiraan {bucket.lead === 'd2' ? 'dua hari ke depan atau lebih' : 'sampai dua hari ke depan'}.</p>
				{/if}
			</div>

			{#if group === 'hujan' && s.rain_base_rate !== null}
				<p class="foot tnum">
					{#if regime === 'wet'}
						Stasiun mencatat hujan pada {pct(s.rain_base_rate)} hari, jadi menebak “selalu hujan” pun mendapat CSI dan POD tinggi. Pada periode seperti ini, bandingkan kolom Brier.
					{:else if regime === 'dry'}
						Stasiun mencatat hujan hanya pada {pct(s.rain_base_rate)} hari, jadi CSI dan POD ditentukan oleh segelintir hari. Pada periode seperti ini, bandingkan kolom Brier.
					{:else}
						Stasiun mencatat hujan pada {pct(s.rain_base_rate)} hari dalam periode ini.
					{/if}
				</p>
			{/if}
		</div>

		{#if s.notes.length > 0}
			<details class="notes">
				<summary>Cara skor ini dihitung ({s.notes.length} catatan)</summary>
				<ul>
					{#each s.notes as n, i (i)}<li>{n}</li>{/each}
				</ul>
			</details>
		{/if}
	{/if}
</Panel>

<style>
	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		font-size: 13px;
		color: var(--ink-2);
	}
	.lead {
		margin-top: 10px;
		max-width: 62em;
		font-size: 13.5px;
		text-wrap: pretty;
	}
	.tabbar {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 8px;
		margin-top: 10px;
		box-shadow: inset 0 -1px 0 var(--line-strong);
	}
	.tabs-label {
		font-size: 13px;
		color: var(--ink-2);
	}
	.tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
	}
	.tabs button {
		padding: 6px 10px;
		border: 0;
		background: none;
		font-size: 13px;
		font-weight: 550;
		color: var(--ink-2);
		white-space: nowrap;
		cursor: pointer;
	}
	.tabs button[aria-selected='true'] {
		color: var(--ink);
		box-shadow: inset 0 -2px 0 var(--nila);
	}
	.tabs button:focus-visible {
		outline-offset: -2px;
	}
	.note {
		margin-top: 8px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.scroll {
		overflow-x: auto;
		margin-top: 8px;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 13px;
	}
	th,
	td {
		padding: 5px 7px;
		text-align: right;
		white-space: nowrap;
		border-bottom: 1px solid var(--line);
	}
	thead th {
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-2);
		border-bottom-color: var(--line-strong);
	}
	th:first-child {
		text-align: left;
		padding-left: 0;
	}
	tbody th {
		font-weight: 550;
	}
	.who {
		display: flex;
		align-items: center;
		gap: 7px;
	}
	.who small {
		display: block;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--ink-2);
	}
	.who .none {
		flex: none;
		width: 14px;
	}
	tr.blend > * {
		background: var(--surface-2);
	}
	tr.blend th {
		font-weight: 700;
	}
	.divider th {
		padding-top: 10px;
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-2);
	}
	.base th,
	.base td,
	td.no-skill {
		color: var(--ink-2);
	}
	td.best {
		color: var(--good-text);
	}
	.tick {
		margin-right: 3px;
		font-size: 11px;
		font-weight: 700;
	}
	.best-key {
		color: var(--good-text);
	}
	.bar {
		display: block;
		width: 100%;
		min-width: 44px;
		height: 3px;
		margin-top: 2px;
		border-radius: 1px;
		background: linear-gradient(90deg, currentColor calc(var(--p) * 100%), var(--line) 0);
		opacity: 0.75;
	}
	/* batang kosong: hanya garis tepi sepanjang nilainya */
	td.no-skill .bar {
		background:
			linear-gradient(var(--surface), var(--surface)) 0 1px / calc(var(--p) * 100% - 1px) 1px no-repeat,
			linear-gradient(90deg, currentColor calc(var(--p) * 100%), var(--line) 0);
	}
	.key {
		display: grid;
		gap: 5px;
		margin-top: 10px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.key .tick {
		margin-right: 0;
	}
	dl {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 14px;
		margin: 0;
	}
	dl div {
		display: flex;
		gap: 5px;
	}
	dt {
		flex: none;
		font-weight: 650;
		color: var(--ink);
	}
	dd {
		margin: 0;
	}
	.foot {
		margin-top: 8px;
		font-size: 12.5px;
	}
	.notes {
		margin-top: 8px;
		font-size: 12.5px;
	}
	.notes summary {
		cursor: pointer;
		color: var(--nila);
		font-weight: 550;
		width: fit-content;
	}
	.notes ul {
		margin: 6px 0 0;
		padding-left: 18px;
		color: var(--ink-2);
		display: grid;
		gap: 3px;
	}
</style>
