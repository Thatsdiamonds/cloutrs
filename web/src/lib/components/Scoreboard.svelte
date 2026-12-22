<!--
  Papan skor: akurasi tiap sumber terhadap observasi, per kelompok lead.
  Semua angka dari payload `scores`; tidak ada yang dihitung atau dikarang di klien
  selain menandai nilai terbaik per kolom.
-->
<script lang="ts">
	import type { Lead, N, ScoreRow } from '../api/types';
	import { app } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { num, pct, signed } from '../util/format';
	import { seriesVar } from '../util/series';
	import { fmtIsoDate } from '../util/time';
	import Panel from './Panel.svelte';

	interface Col {
		key: keyof ScoreRow;
		label: string;
		hint: string;
		/** arah "lebih baik" untuk menandai yang terbaik; null = tidak dibandingkan */
		better: 'low' | 'high' | null;
		fmt: (v: N) => string;
	}
	const COLS_RAIN: Col[] = [
		{ key: 'rain_csi_daily', label: 'CSI harian', hint: 'Critical Success Index hujan harian, 0–1, makin tinggi makin baik', better: 'high', fmt: (v) => num(v, 2) },
		{ key: 'rain_pod_daily', label: 'POD', hint: 'Porsi hari hujan yang berhasil diprakirakan', better: 'high', fmt: pct },
		{ key: 'rain_far_daily', label: 'FAR', hint: 'Porsi prakiraan hujan yang ternyata tidak hujan', better: 'low', fmt: pct },
		{ key: 'rain_brier_daily', label: 'Brier harian', hint: 'Skor Brier hujan harian, makin rendah makin baik', better: 'low', fmt: (v) => num(v, 3) },
		{ key: 'rain_csi_3h', label: 'CSI 3 jam', hint: 'Critical Success Index per blok 3 jam', better: 'high', fmt: (v) => num(v, 2) },
		{ key: 'rain_brier_3h', label: 'Brier 3 jam', hint: 'Skor Brier per blok 3 jam, makin rendah makin baik', better: 'low', fmt: (v) => num(v, 3) },
		{ key: 'weight_rain', label: 'Bobot', hint: 'Bobot sumber ini dalam gabungan hujan', better: null, fmt: pct }
	];
	const COLS_TEMP: Col[] = [
		{ key: 't_mae', label: 'MAE', hint: 'Rata-rata galat mutlak suhu, °C, makin rendah makin baik', better: 'low', fmt: (v) => num(v, 2) },
		{ key: 't_bias', label: 'Bias', hint: 'Rata-rata selisih prakiraan dikurangi observasi, °C', better: null, fmt: (v) => signed(v, 2) },
		{ key: 't_mae_debiased', label: 'MAE tanpa bias', hint: 'MAE setelah bias dikoreksi, °C', better: 'low', fmt: (v) => num(v, 2) },
		{ key: 'n_hours', label: 'Jam', hint: 'Jumlah jam yang dibandingkan', better: null, fmt: (v) => num(v, 0) },
		{ key: 'weight_t', label: 'Bobot', hint: 'Bobot sumber ini dalam gabungan suhu', better: null, fmt: pct }
	];

	const status = $derived(panelStatus(app.scores.view, app.now, (e) => e.data.basis === 'none' || e.data.buckets.length === 0));
	const s = $derived(app.scores.data);
	let pick = $state<Lead | null>(null);
	const bucket = $derived(s ? (s.buckets.find((b) => b.lead === pick) ?? s.buckets[0] ?? null) : null);
	const group = $derived<'hujan' | 'suhu'>(app.variable === 'suhu' ? 'suhu' : 'hujan');
	const cols = $derived(group === 'suhu' ? COLS_TEMP : COLS_RAIN);

	const order = (r: ScoreRow): number => (r.role === 'blend' ? 0 : r.role === 'model' ? 1 : r.role === 'official' ? 2 : 3);
	const rows = $derived(bucket ? [...bucket.rows].sort((a, b) => order(a) - order(b)) : []);

	/** nilai terbaik per kolom (di antara baris yang punya nilai) */
	const best = $derived.by(() => {
		const out: Record<string, number> = {};
		for (const col of cols) {
			if (!col.better) continue;
			const vals = rows.map((r) => r[col.key]).filter((v): v is number => typeof v === 'number');
			if (vals.length > 1) out[col.key] = col.better === 'low' ? Math.min(...vals) : Math.max(...vals);
		}
		return out;
	});
	const lender = $derived(app.location?.weights_from ? app.locationName(app.location.weights_from) : null);
</script>

<Panel
	title="Papan skor{s ? ` ${s.window_days} hari` : ''}"
	id="skor"
	{status}
	onretry={app.scores.retry}
	skeleton="220px"
	emptyText="Belum ada skor: lokasi ini belum punya observasi pembanding atau jumlah harinya belum cukup."
>
	{#if s && bucket}
		<div class="meta">
			{#if s.basis === 'borrowed'}
				<span class="flag">Skor pinjaman</span>
				<span>Lokasi ini tidak punya stasiun observasi. Skor di bawah milik {lender ?? 'lokasi lain'}.</span>
			{:else if s.station}
				<span>Dibandingkan dengan observasi stasiun {s.station}.</span>
			{/if}
			{#if s.window_from && s.window_to}
				<span class="tnum">{fmtIsoDate(s.window_from)} sampai {fmtIsoDate(s.window_to)}.</span>
			{/if}
		</div>

		{#if s.buckets.length > 1}
			<div class="tabs" role="tablist" aria-label="Kelompok lead prakiraan">
				{#each s.buckets as b (b.lead)}
					<button role="tab" aria-selected={b.lead === bucket.lead} tabindex={b.lead === bucket.lead ? 0 : -1} onclick={() => (pick = b.lead)}>{b.label}</button>
				{/each}
			</div>
		{/if}

		{#if app.variable === 'angin'}
			<p class="note">Angin belum diverifikasi terhadap observasi. Yang tampil adalah skor hujan.</p>
		{/if}

		<div class="scroll" role="tabpanel" aria-label={bucket.label}>
			<table class="tnum">
				<caption class="sr-only">Skor {group} tiap sumber, {bucket.label}, {bucket.n_days} hari</caption>
				<thead>
					<tr>
						<th scope="col">Sumber</th>
						{#each cols as col (col.key)}<th scope="col" class="narrow" title={col.hint}>{col.label}</th>{/each}
					</tr>
				</thead>
				<tbody>
					{#each rows as r (r.id)}
						<tr class={{ blend: r.role === 'blend', base: r.role === 'baseline' }}>
							<th scope="row">
								<i class={['sw', { blend: r.role === 'blend' }]} style:--c="var({r.role === 'baseline' ? '--ink-3' : seriesVar(r.id, r.role)})" aria-hidden="true"></i>
								<span>{r.label}</span>
							</th>
							{#each cols as col (col.key)}
								{const v = $derived(r[col.key] as N)}
								<td class={{ best: v !== null && best[col.key] === v }}>{col.fmt(v)}{#if v !== null && best[col.key] === v}<span class="sr-only"> (terbaik)</span>{/if}</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		<p class="foot tnum">
			{bucket.n_days} hari dibandingkan.
			{#if s.rain_base_rate !== null}Hujan terjadi pada {pct(s.rain_base_rate)} hari dalam jendela ini.{/if}
			Nilai terbaik tiap kolom ditebalkan.
		</p>
		{#if s.notes.length > 0}
			<details class="notes">
				<summary>Cara membaca skor ini ({s.notes.length} catatan)</summary>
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
	.tabs {
		display: flex;
		gap: 2px;
		margin-top: 10px;
		border-bottom: 1px solid var(--line-strong);
		overflow-x: auto;
	}
	.tabs button {
		padding: 6px 10px;
		border: 0;
		border-bottom: 2px solid transparent;
		margin-bottom: -1px;
		background: none;
		font-size: 13px;
		font-weight: 550;
		color: var(--ink-2);
		white-space: nowrap;
		cursor: pointer;
	}
	.tabs button[aria-selected='true'] {
		color: var(--ink);
		border-bottom-color: var(--nila);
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
		padding: 5px 8px;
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
		display: flex;
		align-items: center;
		gap: 7px;
	}
	tr.blend th,
	tr.blend td {
		font-weight: 700;
		background: var(--surface-2);
	}
	tr.base th,
	tr.base td {
		color: var(--ink-2);
	}
	td.best {
		font-weight: 800;
		color: var(--good-text);
	}
	.sw {
		flex: none;
		width: 12px;
		height: 2.5px;
		border-radius: 1px;
		background: var(--c);
	}
	.sw.blend {
		height: 4px;
	}
	.foot {
		margin-top: 8px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.notes {
		margin-top: 6px;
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
