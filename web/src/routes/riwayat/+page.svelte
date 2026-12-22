<!--
  Riwayat: seberapa tepat gabungan Clout dibanding kejadian sebenarnya.
  Semua angka berasal dari payload `history` dan `insights`; halaman ini tidak menghitung klaim sendiri.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import type { HistoryDay, Outcome } from '../../lib/api/types';
	import LineChart, { type ChartSeries } from '../../lib/components/LineChart.svelte';
	import Panel from '../../lib/components/Panel.svelte';
	import { app } from '../../lib/state/app.svelte';
	import { panelStatus } from '../../lib/state/panel';
	import { num, pct } from '../../lib/util/format';
	import { fmtIsoDate, fmtStamp } from '../../lib/util/time';

	onMount(() => {
		app.setHistoryActive(true);
		return () => app.setHistoryActive(false);
	});

	const status = $derived(panelStatus(app.history.view, app.now, (e) => e.data.days.length === 0 && e.data.hourly.times.length === 0));
	const insightStatus = $derived(panelStatus(app.insights.view, app.now, (e) => e.data.insights.length === 0));
	const h = $derived(app.history.data);
	const loc = $derived(app.location);
	const offsetS = $derived(app.offsetS);
	const EMPTY = 'Belum ada riwayat: lokasi ini tidak punya observasi pembanding, jadi ketepatannya belum bisa diukur.';

	const bestLabel = $derived(h?.totals.best_single_id ? app.sourceLabel(h.totals.best_single_id) : 'model tunggal terbaik');

	// tengah hari lokal untuk tiap tanggal, supaya deret harian bisa digambar pada sumbu waktu
	function noon(date: string): number | null {
		const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
		return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], 12) / 1000 - offsetS : null;
	}
	const days = $derived((h?.days ?? []).map((d) => ({ d, t: noon(d.date) })).filter((x): x is { d: HistoryDay; t: number } => x.t !== null).sort((a, b) => a.t - b.t));
	const dayTimes = $derived(days.map((x) => x.t));
	const trend = $derived<ChartSeries[]>([
		{ id: 'single', label: `Model tunggal terbaik hari itu`, color: '--ink-3', values: days.map((x) => x.d.t_best_single_mae), width: 1.5, dash: [4, 3] },
		{ id: 'blend', label: 'Gabungan Clout', color: '--ink', values: days.map((x) => x.d.t_blend_mae), width: 2.5 }
	]);
	const hourly = $derived<ChartSeries[]>(
		h
			? [
					{ id: 'blend', label: 'Gabungan Clout', color: '--ink', values: h.hourly.t_blend, width: 2.5 },
					{ id: 'obs', label: 'Observasi', color: '--s1', values: h.hourly.t_obs, mark: 'points', hollow: true }
				]
			: []
	);

	const OUTCOME: Record<Outcome, { text: string; mark: string }> = {
		hit: { text: 'hujan, terprakirakan', mark: '●' },
		correct_negative: { text: 'kering, terprakirakan', mark: '○' },
		miss: { text: 'hujan, tidak terprakirakan', mark: '✕' },
		false_alarm: { text: 'diprakirakan hujan, ternyata kering', mark: '!' }
	};
	const counts = $derived.by(() => {
		const c: Record<Outcome, number> = { hit: 0, correct_negative: 0, miss: 0, false_alarm: 0 };
		for (const x of days) if (x.d.outcome) c[x.d.outcome]++;
		return c;
	});
	const judged = $derived(counts.hit + counts.correct_negative + counts.miss + counts.false_alarm);
</script>

<svelte:head><title>Clout: riwayat {app.locationName(app.locationId)}</title></svelte:head>

<div class="page">
	<header class="head">
		<h1>Riwayat ketepatan</h1>
		<p>
			{app.locationName(app.locationId)}
			{#if loc && !loc.verified}<span class="flag">Belum terverifikasi</span>{/if}
		</p>
		{#if h?.note}<p class="note">{h.note}</p>{/if}
	</header>

	<div class="grid">
		<Panel title="Ringkasan" id="ringkasan" {status} onretry={app.history.retry} skeleton="120px" emptyText={EMPTY}>
			{#if h}
				<p class="sub tnum">{h.totals.n_days} hari dibandingkan dengan observasi.</p>
				<table class="totals tnum">
					<thead>
						<tr><th scope="col">Ukuran</th><th scope="col">Gabungan Clout</th><th scope="col">{bestLabel}</th><th scope="col">Klimatologi</th></tr>
					</thead>
					<tbody>
						<tr>
							<th scope="row">Galat suhu rata-rata (MAE, °C)<small>makin rendah makin baik</small></th>
							<td>{num(h.totals.t_mae_blend, 2)}</td><td>{num(h.totals.t_mae_best_single, 2)}</td><td>–</td>
						</tr>
						<tr>
							<th scope="row">Brier hujan harian<small>makin rendah makin baik</small></th>
							<td>{num(h.totals.brier_blend, 3)}</td><td>{num(h.totals.brier_best_single, 3)}</td><td>{num(h.totals.brier_climatology, 3)}</td>
						</tr>
						<tr>
							<th scope="row">CSI hujan harian<small>makin tinggi makin baik</small></th>
							<td>{num(h.totals.csi_blend, 2)}</td><td>{num(h.totals.csi_best_single, 2)}</td><td>–</td>
						</tr>
					</tbody>
				</table>
			{/if}
		</Panel>

		<Panel title="Validasi label keyakinan" id="keyakinan" {status} onretry={app.history.retry} skeleton="120px" emptyText={EMPTY}>
			{#if h}
				<p class="sub"><span class="x">Eksperimental.</span> Label baru bisa dipercaya bila “tinggi” lebih sering benar daripada “sedang”, dan “sedang” lebih sering benar daripada “rendah”.</p>
				{#if h.confidence_check.length === 0}
					<p class="none">Server belum mengirim tabel validasi untuk lokasi ini.</p>
				{:else}
					<table class="check tnum">
						<thead>
							<tr><th scope="col">Label</th><th scope="col">Jumlah hari</th><th scope="col">Prakiraan hujan/tidak yang benar</th></tr>
						</thead>
						<tbody>
							{#each h.confidence_check as c (c.label)}
								<tr>
									<th scope="row">Keyakinan {c.label}</th>
									<td>{c.n_days}</td>
									<td>
										{#if c.accuracy === null}
											belum cukup data
										{:else}
											<span class="meter" style:--p={c.accuracy} aria-hidden="true"></span>{pct(c.accuracy)}
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{/if}
			{/if}
		</Panel>

		<Panel title="Gabungan dibanding observasi: suhu 7 hari terakhir" id="aktual" {status} onretry={app.history.retry} skeleton="250px" emptyText={EMPTY}>
			{#if h}
				{#if h.hourly.times.length > 1}
					<LineChart times={h.hourly.times} series={hourly} {offsetS} unit="°C" height={240} ariaLabel="Suhu per jam: gabungan Clout dibanding observasi stasiun, tujuh hari terakhir" />
					<ul class="legend">
						<li><i class="k line" style:--c="var(--ink)"></i>Gabungan Clout</li>
						<li><i class="k ring" style:--c="var(--s1)"></i>Observasi stasiun</li>
					</ul>
				{:else}
					<p class="none">Belum ada deret per jam untuk lokasi ini.</p>
				{/if}
			{/if}
		</Panel>

		<Panel title="Tren galat suhu harian" id="tren" {status} onretry={app.history.retry} skeleton="250px" emptyText={EMPTY}>
			{#if h}
				{#if days.length > 1}
					<LineChart times={dayTimes} series={trend} {offsetS} unit="°C" height={240} zeroBased daily digits={2} ariaLabel="Galat suhu rata-rata per hari: gabungan Clout dibanding model tunggal terbaik" />
					<ul class="legend">
						<li><i class="k line" style:--c="var(--ink)"></i>Gabungan Clout</li>
						<li><i class="k dash" style:--c="var(--ink-3)"></i>Model tunggal terbaik hari itu</li>
					</ul>
				{:else}
					<p class="none">Belum cukup hari untuk menggambar tren.</p>
				{/if}
			{/if}
		</Panel>

		<div class="wide">
			<Panel title="Hujan harian: prakiraan dibanding kejadian" id="hujan" {status} onretry={app.history.retry} skeleton="120px" emptyText={EMPTY}>
				{#if h}
					{#if judged > 0}
						<p class="sub tnum">
							{judged} hari dinilai: {counts.hit} hujan terprakirakan, {counts.correct_negative} kering terprakirakan, {counts.miss} hujan terlewat, {counts.false_alarm} alarm palsu.
						</p>
						<ol class="strip" aria-label="Hasil per hari, urut dari yang terlama">
							{#each days as x (x.d.date)}
								<li class={x.d.outcome ?? 'na'} title="{fmtIsoDate(x.d.date)}: {x.d.outcome ? OUTCOME[x.d.outcome].text : 'belum dinilai'}{x.d.rain_prob !== null ? `, peluang ${pct(x.d.rain_prob)}` : ''}">
									<span aria-hidden="true">{x.d.outcome ? OUTCOME[x.d.outcome].mark : ''}</span>
									<span class="sr-only">{fmtIsoDate(x.d.date)}: {x.d.outcome ? OUTCOME[x.d.outcome].text : 'belum dinilai'}</span>
								</li>
							{/each}
						</ol>
						<ul class="legend">
							{#each Object.entries(OUTCOME) as [k, o] (k)}
								<li><i class="cellkey {k}" aria-hidden="true">{o.mark}</i>{o.text}</li>
							{/each}
						</ul>
						<details class="daytable">
							<summary>Lihat per hari sebagai tabel</summary>
							<div class="scroll">
								<table class="tnum">
									<thead>
										<tr><th scope="col">Tanggal</th><th scope="col">Peluang hujan</th><th scope="col">Kejadian</th><th scope="col">Hasil</th><th scope="col">Keyakinan</th><th scope="col">MAE suhu</th></tr>
									</thead>
									<tbody>
										{#each [...days].reverse() as x (x.d.date)}
											<tr>
												<th scope="row">{fmtIsoDate(x.d.date)}</th>
												<td>{pct(x.d.rain_prob)}</td>
												<td>{x.d.rain_obs === 1 ? 'hujan' : x.d.rain_obs === 0 ? 'kering' : '–'}</td>
												<td>{x.d.outcome ? OUTCOME[x.d.outcome].text : '–'}</td>
												<td>{x.d.confidence_label ?? '–'}</td>
												<td>{num(x.d.t_blend_mae, 2)}</td>
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
						</details>
					{:else}
						<p class="none">Belum ada hari yang bisa dinilai.</p>
					{/if}
				{/if}
			</Panel>
		</div>

		<div class="wide">
			<Panel title="Catatan prakiraan" id="catatan" status={insightStatus} onretry={app.insights.retry} skeleton="120px" emptyText="Belum ada catatan tersimpan untuk lokasi ini.">
				<ul class="insights">
					{#each app.insights.data?.insights ?? [] as it (it.id)}
						<li>
							<p class="i-meta tnum">{fmtStamp(it.created_at, offsetS)} · periode {it.period} · {it.model_ai ? `ditulis oleh ${it.model_ai}` : 'ringkasan otomatis, tanpa AI'}</p>
							<p>{it.summary}</p>
						</li>
					{/each}
				</ul>
			</Panel>
		</div>
	</div>
</div>

<style>
	.page {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 16px;
	}
	.head,
	.grid {
		max-width: 1180px;
		margin-inline: auto;
	}
	.head {
		margin-bottom: 12px;
	}
	h1 {
		font-size: 24px;
		font-stretch: 112%;
		letter-spacing: -0.01em;
	}
	.head p {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--ink-2);
	}
	.head .note {
		margin-top: 4px;
		font-size: 13px;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
	}
	.wide {
		grid-column: 1 / -1;
	}
	.grid :global(.panel) {
		height: 100%;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
	}
	@media (max-width: 860px) {
		.grid {
			grid-template-columns: minmax(0, 1fr);
		}
		.page {
			padding: 8px;
		}
	}
	.sub {
		font-size: 13px;
		color: var(--ink-2);
		margin-bottom: 8px;
	}
	.x {
		font-weight: 650;
		color: var(--ink);
	}
	.none {
		font-size: 13px;
		color: var(--ink-2);
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 13px;
	}
	th,
	td {
		padding: 6px 8px;
		text-align: right;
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
	tbody th small {
		display: block;
		font-weight: 400;
		font-size: 11.5px;
		color: var(--ink-2);
	}
	.totals td:nth-child(2) {
		font-weight: 750;
		font-size: 15px;
	}
	.meter {
		display: inline-block;
		width: 64px;
		height: 6px;
		margin-right: 8px;
		border-radius: 3px;
		background: linear-gradient(90deg, var(--ink) calc(var(--p) * 100%), var(--line) 0);
		vertical-align: 1px;
	}
	.legend {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: 4px 14px;
		margin: 8px 0 0;
		padding: 0;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.legend li {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	.k.line {
		width: 16px;
		height: 3px;
		background: var(--c);
	}
	.k.dash {
		width: 16px;
		height: 0;
		border-top: 2px dashed var(--c);
	}
	.k.ring {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		border: 2px solid var(--c);
	}
	.strip {
		list-style: none;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(18px, 1fr));
		gap: 2px;
		margin: 0;
		padding: 0;
	}
	.strip li,
	.cellkey {
		display: grid;
		place-items: center;
		height: 22px;
		border-radius: 2px;
		font-size: 11px;
		font-style: normal;
		font-weight: 800;
		line-height: 1;
		background: var(--surface-2);
		color: var(--ink-2);
	}
	.cellkey {
		width: 18px;
		height: 18px;
	}
	.hit {
		background: var(--r4) !important;
		color: var(--ramp-ink-hi) !important;
	}
	.correct_negative {
		background: var(--r1) !important;
		color: var(--ramp-ink-lo) !important;
	}
	.miss {
		background: var(--crit) !important;
		color: #fff !important;
	}
	.false_alarm {
		background: var(--warn) !important;
		color: #0b0b0b !important;
	}
	.daytable {
		margin-top: 10px;
		font-size: 12.5px;
	}
	.daytable summary {
		cursor: pointer;
		color: var(--nila);
		font-weight: 550;
		width: fit-content;
	}
	.scroll {
		max-height: 320px;
		overflow: auto;
		margin-top: 8px;
	}
	.scroll td,
	.scroll th {
		white-space: nowrap;
	}
	.insights {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 12px;
	}
	.insights li {
		padding-left: 10px;
		border-left: 3px solid var(--line-strong);
		font-size: 14px;
	}
	.i-meta {
		font-size: 12px;
		color: var(--ink-2);
	}
</style>
