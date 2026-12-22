<!--
  Riwayat: seberapa tepat Gabungan Clout dibanding kejadian sebenarnya.
  Semua angka berasal dari payload `history` dan `insights`. Yang dihitung di sini hanya perbandingan
  antarangka itu dan rentang ketidakpastian dari jumlah harinya (lihat util/scores.ts).
-->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { HistoryDay, N, Outcome } from '../../lib/api/types';
	import LineChart, { type ChartSeries } from '../../lib/components/LineChart.svelte';
	import Panel from '../../lib/components/Panel.svelte';
	import { cap, COVERAGE, TERMS, VALIDATION } from '../../lib/copy';
	import { app } from '../../lib/state/app.svelte';
	import { panelStatus } from '../../lib/state/panel';
	import { AXIS_L, AXIS_R, framePos, timeSplits } from '../../lib/util/axis';
	import { num, pct } from '../../lib/util/format';
	import { confidenceVerdict, MIN_CHECK_DAYS, roundTo, standing, type Better, type CheckRow, type Standing } from '../../lib/util/scores';
	import { fmtDayMonth, fmtIsoDate, fmtStamp } from '../../lib/util/time';
	import { mergeSearch } from '../../lib/util/urlstate';

	onMount(() => {
		app.setHistoryActive(true);
		return () => app.setHistoryActive(false);
	});

	const status = $derived(panelStatus(app.history.view, app.now, (e) => e.data.days.length === 0 && e.data.hourly.times.length === 0));
	const insightStatus = $derived(panelStatus(app.insights.view, app.now, (e) => e.data.insights.length === 0));
	const h = $derived(app.history.data);
	const loc = $derived(app.location);
	const here = $derived(app.locationName(app.locationId));
	const offsetS = $derived(app.offsetS);

	/* ---------- lokasi tanpa stasiun ---------- */

	/** lokasi yang riwayatnya diukur di stasiun terdekat dari lokasi ini */
	const nearestWithHistory = $derived.by(() => {
		if (!loc) return null;
		const icao = loc.nearest_station?.icao;
		const observed = app.locationList.filter((l) => l.coverage === 'observed' && l.id !== loc.id);
		return observed.find((l) => l.id === loc.weights_from) ?? observed.find((l) => icao !== undefined && l.station?.icao === icao) ?? null;
	});
	const noStation = $derived(!!loc && loc.coverage !== 'observed');
	const noHistory = $derived(noStation || status.state === 'empty');

	function openLocation(e: MouseEvent, id: string) {
		if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return; // buka di tab baru tetap berjalan
		e.preventDefault();
		app.setLocation(id);
	}

	/* ---------- tautan ke validasi keyakinan ---------- */

	// Tautan `#keyakinan` datang sebelum panelnya punya isi; gulir sekali setelah tingginya pasti.
	let anchored = $state(false);
	$effect(() => {
		if (anchored || !/^#keyakinan(-h)?$/.test(page.url.hash) || noHistory || status.state === 'loading') return;
		anchored = true;
		void tick().then(() => {
			const el = document.getElementById('keyakinan');
			el?.scrollIntoView({ block: 'start' });
			el?.focus({ preventScroll: true });
		});
	});

	/* ---------- ringkasan ---------- */

	interface TotalRow {
		name: string;
		/** nama pendek di kalimat ringkas */
		short: string;
		better: Better;
		digits: 2 | 3;
		blend: N;
		single: N;
		climatology: N;
	}
	const bestLabel = $derived(h?.totals.best_single_id ? app.sourceLabel(h.totals.best_single_id) : null);
	const totals = $derived.by<TotalRow[]>(() => {
		const t = h?.totals;
		if (!t) return [];
		return [
			{ name: 'Galat suhu rata-rata (°C)', short: 'Galat suhu', better: 'low', digits: 2, blend: t.t_mae_blend, single: t.t_mae_best_single, climatology: null },
			{ name: 'Brier hujan harian', short: 'Brier', better: 'low', digits: 3, blend: t.brier_blend, single: t.brier_best_single, climatology: t.brier_climatology },
			{ name: 'CSI hujan harian', short: 'CSI', better: 'high', digits: 2, blend: t.csi_blend, single: t.csi_best_single, climatology: null }
		];
	});
	const against = (r: TotalRow): Standing | null => standing(r.blend, r.single, r.better, r.digits);

	/** nilai ini tidak dikalahkan kolom lain di barisnya, dan mengungguli setidaknya satu */
	function leads(r: TotalRow, v: N): boolean {
		const vs = [r.blend, r.single, r.climatology].map((o) => standing(v, o, r.better, r.digits));
		return vs.includes('better') && !vs.includes('worse');
	}
	const STANDING_TEXT: Record<Standing, string> = { better: 'lebih baik', worse: 'lebih buruk', equal: 'setara' };
	function diffText(r: TotalRow): string {
		const st = against(r);
		if (st === null || r.blend === null || r.single === null) return '–';
		if (st === 'equal') return STANDING_TEXT.equal;
		const d = roundTo(r.blend, r.digits) - roundTo(r.single, r.digits);
		return `${d > 0 ? '+' : '−'}${num(Math.abs(d), r.digits)} ${STANDING_TEXT[st]}`;
	}
	const pair = (r: TotalRow): string => `${r.short} ${num(r.blend, r.digits)} dan ${num(r.single, r.digits)}`;
	const summary = $derived.by<string[]>(() => {
		if (totals.length === 0) return [];
		const [temp, brier, csi] = totals;
		const out: string[] = [];
		const st = against(temp);
		if (st) {
			const verdict = st === 'better' ? `${TERMS.blend} lebih baik daripada` : st === 'worse' ? `${TERMS.blend} belum lebih baik daripada` : `${TERMS.blend} setara dengan`;
			out.push(`Suhu: ${verdict} ${bestLabel ?? 'model tunggal terbaik'} (${num(temp.blend, 2)} dan ${num(temp.single, 2)} °C).`);
		}
		const rain = [brier, csi].filter((r) => against(r) !== null);
		if (rain.length) {
			const all = rain.map(against);
			const verdict = all.every((x) => x === 'better')
				? `${TERMS.blend} lebih baik daripada model tunggal terbaik`
				: all.includes('better')
					? 'hasilnya terbagi antara Gabungan Clout dan model tunggal terbaik'
					: all.every((x) => x === 'equal')
						? `${TERMS.blend} setara dengan model tunggal terbaik`
						: `${TERMS.blend} belum lebih baik daripada model tunggal terbaik`;
			out.push(`Hujan harian: ${verdict} (${rain.map(pair).join('; ')}).`);
		}
		return out;
	});

	/* ---------- validasi label keyakinan ---------- */

	const check = $derived(confidenceVerdict(h?.confidence_check ?? []));
	const labelled = (r: CheckRow, first = false): string => `“${first ? cap(r.label) : r.label}” (${pct(r.accuracy)}, ${r.n} hari)`;
	const chain = (rows: CheckRow[]): string => rows.map((r) => `${r.label} ${pct(r.accuracy)}`).join(', ');
	const verdict = $derived.by<{ head: string; body: string }>(() => {
		const v = check.verdict;
		if (v.kind === 'insufficient') return { head: 'belum bisa disimpulkan', body: `Kurang dari dua label punya sedikitnya ${MIN_CHECK_DAYS} hari.` };
		if (v.kind === 'fail') {
			return { head: 'belum lolos', body: `${labelled(v.lower, true)} ${v.tie ? 'sama seringnya benar dengan' : 'lebih sering benar daripada'} ${labelled(v.higher)}, padahal seharusnya lebih jarang.` };
		}
		if (v.kind === 'overlap') {
			return { head: 'belum terbukti', body: `Urutannya sesuai (${chain(v.rows)}), tetapi rentang ketidakpastiannya masih tumpang-tindih, jadi perbedaannya bisa kebetulan.` };
		}
		return {
			head: v.complete ? 'urutannya sesuai' : 'sesuai untuk sebagian label',
			body: `${cap(chain(v.rows))}, dan rentangnya terpisah.${v.complete ? '' : ' Label lain belum punya cukup hari.'} Itu baru satu stasiun dan satu jarak prakiraan: label tetap ditandai eksperimental sampai terbukti untuk prakiraan sehari dan dua hari sebelumnya, dan bertahan saat datanya bertambah.`
		};
	});

	/* ---------- deret harian ---------- */

	// tengah hari lokal untuk tiap tanggal, supaya deret harian bisa digambar pada sumbu waktu
	function noon(date: string): number | null {
		const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
		return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], 12) / 1000 - offsetS : null;
	}
	const days = $derived((h?.days ?? []).map((d) => ({ d, t: noon(d.date) })).filter((x): x is { d: HistoryDay; t: number } => x.t !== null).sort((a, b) => a.t - b.t));
	const dayTimes = $derived(days.map((x) => x.t));
	const singleText = $derived(bestLabel ? `${bestLabel} (model tunggal terbaik untuk suhu)` : 'Model tunggal terbaik untuk suhu');
	const trend = $derived<ChartSeries[]>([
		{ id: 'single', label: bestLabel ?? 'Model tunggal terbaik', color: '--ink-3', values: days.map((x) => x.d.t_best_single_mae), width: 1.5, dash: [4, 3] },
		{ id: 'blend', label: TERMS.blend, color: '--ink', values: days.map((x) => x.d.t_blend_mae), width: 2.5 }
	]);
	/** label tanggal di bawah grafik harian, sejajar dengan garis bagi mingguannya */
	const dateTicks = $derived.by(() => {
		if (dayTimes.length < 2) return [];
		const min = dayTimes[0];
		const max = dayTimes[dayTimes.length - 1];
		return timeSplits(min, max, offsetS).map((t) => ({ t, left: framePos({ min, max, span: max - min }, t), label: fmtDayMonth(t, offsetS) }));
	});
	const hourly = $derived<ChartSeries[]>(
		h
			? [
					{ id: 'blend', label: TERMS.blend, color: '--ink', values: h.hourly.t_blend, width: 2.5 },
					{ id: 'obs', label: 'Stasiun', color: '--ink', values: h.hourly.t_obs, mark: 'points', hollow: true }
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

<svelte:head><title>Clout: riwayat {here}</title></svelte:head>

<div class="page">
	<header class="head">
		<h1>Riwayat ketepatan</h1>
		<p>
			{here}
			{#if loc}<span class="cov" data-tier={loc.coverage}>{COVERAGE[loc.coverage].label}</span>{/if}
		</p>
		{#if h?.note && !noHistory}<p class="note">{h.note}</p>{/if}
	</header>

	{#if noHistory}
		<section class="nohistory" aria-labelledby="nohistory-h">
			{#if noStation && loc}
				<h2 id="nohistory-h">{loc.name} tidak punya stasiun pembanding, jadi tidak ada riwayat ketepatan</h2>
				<p>
					{#if loc.coverage === 'derived'}
						Prakiraannya diturunkan dari {nearestWithHistory?.name ?? 'stasiun terdekat'}{loc.nearest_station ? `, yang stasiunnya berjarak ${num(loc.nearest_station.distance_km, 0)} km` : ''}. Ketepatan di {loc.name}
						sendiri belum pernah diukur.
					{:else}
						Verifikasi tidak tersedia di sini{loc.nearest_station ? `: stasiun terdekat (${loc.nearest_station.name}) berjarak ${num(loc.nearest_station.distance_km, 0)} km` : ''}. Prakiraannya adalah rata-rata
						sederhana model cuaca.
					{/if}
				</p>
				{#if nearestWithHistory}
					{const target = $derived(nearestWithHistory)}
					<a class="btn" href="{resolve('/riwayat')}{mergeSearch('', { loc: target.id })}" onclick={(e) => openLocation(e, target.id)}>Lihat riwayat {target.name}</a>
				{/if}
			{:else}
				<h2 id="nohistory-h">Belum ada riwayat untuk {here}</h2>
				<p>{status.message ?? 'Jumlah hari yang bisa dicocokkan dengan stasiun belum cukup. Halaman ini terisi sendiri begitu datanya ada.'}</p>
			{/if}
		</section>
	{/if}

	<div class="grid">
		{#if !noHistory}
			<Panel title="Ringkasan" id="ringkasan" {status} onretry={app.history.retry} skeleton="160px">
				{#if h}
					{#each summary as line (line)}<p class="verdict">{line}</p>{/each}
					<table class="totals tnum">
						<thead>
							<tr><th scope="col">Ukuran</th><th scope="col">{TERMS.blend}</th><th scope="col">Model tunggal terbaik*</th><th scope="col">Selisih</th><th scope="col">Klimatologi</th></tr>
						</thead>
						<tbody>
							{#each totals as r (r.short)}
								<tr>
									<th scope="row">{r.name}<small>makin {r.better === 'low' ? 'rendah' : 'tinggi'} makin baik</small></th>
									<td class={{ lead: leads(r, r.blend) }}>{num(r.blend, r.digits)}</td>
									<td class={{ lead: leads(r, r.single) }}>{num(r.single, r.digits)}</td>
									<td class="diff">{diffText(r)}</td>
									<td class={{ lead: leads(r, r.climatology) }}>{num(r.climatology, r.digits)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
					<p class="fine tnum">
						Tebal = terbaik di barisnya. {h.totals.n_days} hari dibandingkan dengan stasiun; selisih kecil bisa berasal dari kebetulan.
					</p>
					<p class="fine">
						* Dipilih per baris setelah melihat hasilnya, jadi pembanding ini sengaja yang paling berat.{#if bestLabel}{' '}Untuk suhu: {bestLabel}. Untuk hujan bisa model lain.{/if}
					</p>
					<p class="fine">{VALIDATION.daily}</p>
				{/if}
			</Panel>

			<div id="keyakinan" class="anchor" tabindex="-1">
				<Panel title="Validasi label keyakinan" id="keyakinan" {status} onretry={app.history.retry} skeleton="160px">
					{#if h}
						{#if h.confidence_check.length === 0}
							<p class="none">Belum ada hari berlabel keyakinan yang bisa diperiksa di lokasi ini.</p>
						{:else}
							<p class="verdict"><strong>Hasil di {here}: {verdict.head}.</strong> {verdict.body}</p>
							<table class="check tnum">
								<thead>
									<tr><th scope="col">Label</th><th scope="col">Hari</th><th scope="col">Tebakan hujan/tidak hujan yang benar</th></tr>
								</thead>
								<tbody>
									{#each check.rows as c (c.label)}
										<tr class={{ thin: !c.usable }}>
											<th scope="row">Keyakinan {c.label}</th>
											<td>{c.n}</td>
											<td>
												{#if c.accuracy === null || c.lo === null || c.hi === null}
													belum ada data
												{:else}
													<span class="range">
														<span class="track" aria-hidden="true">
															<i class="whisker" style:left="{c.lo * 100}%" style:width="{(c.hi - c.lo) * 100}%"></i>
															<i class="dot" style:left="{c.accuracy * 100}%"></i>
														</span>
														<span class="val">{pct(c.accuracy)}</span>
													</span>
													<small>rentang {pct(c.lo)}–{pct(c.hi)}{c.usable ? '' : '; terlalu sedikit hari untuk disimpulkan'}</small>
												{/if}
											</td>
										</tr>
									{/each}
								</tbody>
							</table>
							<p class="fine">
								Syarat lolos: “tinggi” lebih sering benar daripada “sedang”, dan “sedang” daripada “rendah”. Garis menunjukkan rentang ketidakpastian 95% pada skala 0–100%, dihitung di halaman ini dari jumlah harinya. Label
								dengan kurang dari {MIN_CHECK_DAYS} hari tidak ikut dibandingkan.
							</p>
						{/if}
						<p class="fine">Yang diuji hanya label untuk hari penuh, sehari sebelumnya; label untuk sisa hari ini belum pernah diuji. Selama belum lolos, setiap label keyakinan di Clout ditandai <span class="exp">({TERMS.experimental})</span>.</p>
					{/if}
				</Panel>
			</div>

			<Panel title="Suhu 7 hari terakhir: Gabungan Clout dan stasiun" id="aktual" {status} onretry={app.history.retry} skeleton="250px">
				{#if h}
					{#if h.hourly.times.length > 1}
						<LineChart times={h.hourly.times} series={hourly} {offsetS} unit="°C" height={240} ariaLabel="Suhu per jam: Gabungan Clout dibanding pengamatan stasiun, tujuh hari terakhir" />
						<ul class="legend">
							<li><i class="k line" style:--c="var(--ink)"></i>Gabungan Clout</li>
							<li><i class="k ring" style:--c="var(--ink)"></i>Pengamatan stasiun</li>
						</ul>
					{:else}
						<p class="none">Belum ada deret per jam untuk lokasi ini.</p>
					{/if}
				{/if}
			</Panel>

			<Panel title="Galat suhu per hari" id="tren" {status} onretry={app.history.retry} skeleton="250px">
				{#if h}
					{#if days.length > 1}
						<LineChart times={dayTimes} series={trend} {offsetS} unit="°C" height={240} zeroBased daily digits={2} xLabels={false} ariaLabel="Galat suhu rata-rata per hari: Gabungan Clout dibanding {singleText}" />
							<div class="dates tnum" style:margin-left="{AXIS_L}px" style:margin-right="{AXIS_R}px" aria-hidden="true">
								{#each dateTicks as k (k.t)}<span style:left="{k.left}%">{k.label}</span>{/each}
							</div>
						<ul class="legend">
							<li><i class="k line" style:--c="var(--ink)"></i>Gabungan Clout</li>
							<li><i class="k dash" style:--c="var(--ink-3)"></i>{singleText}</li>
						</ul>
					{:else}
						<p class="none">Belum cukup hari untuk menggambar tren.</p>
					{/if}
				{/if}
			</Panel>

			<div class="wide">
				<Panel title="Hujan harian: prakiraan dibanding kejadian" id="hujan" {status} onretry={app.history.retry} skeleton="120px">
					{#if h}
						{#if judged > 0}
							<p class="sub tnum">
								Hujan = stasiun mencatat hujan atau gerimis. {judged} hari dinilai: {counts.hit} hujan terprakirakan, {counts.correct_negative} kering terprakirakan, {counts.miss} hujan terlewat, {counts.false_alarm} alarm palsu.
							</p>
							<ol class="strip" style:--n={days.length} aria-label="Hasil per hari, urut dari yang terlama">
								{#each days as x (x.d.date)}
									<li class={x.d.outcome ?? 'na'} title="{fmtIsoDate(x.d.date)}: {x.d.outcome ? OUTCOME[x.d.outcome].text : 'belum dinilai'}{x.d.rain_prob !== null ? `, peluang ${pct(x.d.rain_prob)}` : ''}">
										<span aria-hidden="true">{x.d.outcome ? OUTCOME[x.d.outcome].mark : ''}</span>
										<span class="sr-only">{fmtIsoDate(x.d.date)}: {x.d.outcome ? OUTCOME[x.d.outcome].text : 'belum dinilai'}</span>
									</li>
								{/each}
							</ol>
							<div class="strip-dates tnum" style:--n={days.length} aria-hidden="true">
								{#each days as x, i (x.d.date)}{#if i % 7 === 0 && i + 3 < days.length}<span style:grid-column="{i + 1} / span 4">{fmtDayMonth(x.t, offsetS)}</span>{/if}{/each}
							</div>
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
											<tr><th scope="col">Tanggal</th><th scope="col">Peluang hujan</th><th scope="col">Kejadian</th><th scope="col">Hasil</th><th scope="col">Keyakinan (eksperimental)</th><th scope="col">Galat suhu (°C)</th></tr>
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
		{/if}

		<div class="wide">
			<Panel title="Catatan prakiraan" id="catatan" status={insightStatus} onretry={app.insights.retry} skeleton="120px" emptyText="Belum ada catatan tersimpan untuk lokasi ini.">
				<ul class="insights">
					{#each app.insights.data?.insights ?? [] as it (it.id)}
						<li>
							<p class="i-meta tnum">{fmtStamp(it.created_at, offsetS)} · periode {fmtIsoDate(it.period)} · {it.model_ai ? `ditulis oleh ${it.model_ai}` : 'ringkasan otomatis, tanpa AI'}</p>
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
	.totals td.lead {
		font-weight: 750;
	}
	.totals .diff {
		color: var(--ink-2);
	}
	.verdict {
		margin-bottom: 6px;
		font-size: 14px;
		text-wrap: pretty;
	}
	.fine {
		margin-top: 8px;
		font-size: 12.5px;
		color: var(--ink-2);
		text-wrap: pretty;
	}
	.anchor {
		min-width: 0;
		scroll-margin-top: 8px;
	}
	.anchor:focus {
		outline: none;
	}
	.nohistory {
		display: grid;
		justify-items: start;
		gap: 8px;
		max-width: 1180px;
		margin: 0 auto 8px;
		padding: 20px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
		font-size: 14px;
	}
	.nohistory h2 {
		font-size: 17px;
		text-wrap: balance;
	}
	.nohistory p {
		max-width: 60em;
		color: var(--ink-2);
	}
	.nohistory a {
		margin-top: 4px;
		text-decoration: none;
		color: var(--ink);
	}
	/* titik dan garis rentang pada satu skala 0-100% untuk semua label */
	.check td:last-child {
		width: 60%;
	}
	.check td small {
		display: block;
		font-size: 11.5px;
		color: var(--ink-2);
	}
	.check .thin {
		color: var(--ink-2);
	}
	.range {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.track {
		position: relative;
		flex: 1;
		height: 14px;
		margin-inline: 5px;
		background: linear-gradient(var(--line), var(--line)) 0 50% / 100% 1px no-repeat;
		border-inline: 1px solid var(--line-strong);
	}
	.whisker {
		position: absolute;
		top: 5px;
		height: 4px;
		border-radius: 2px;
		background: var(--ink-3);
	}
	.dot {
		position: absolute;
		top: 2px;
		width: 10px;
		height: 10px;
		margin-left: -5px;
		border-radius: 50%;
		background: var(--ink);
		border: 2px solid var(--surface);
	}
	.thin .dot {
		background: var(--surface);
		border-color: var(--ink-2);
	}
	.val {
		flex: none;
		min-width: 3em;
		font-weight: 650;
	}
	.dates {
		position: relative;
		height: 18px;
		font-size: 12px;
		color: var(--ink-2);
	}
	.dates span {
		position: absolute;
		transform: translateX(-50%);
		white-space: nowrap;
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
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		gap: 2px;
		margin: 0;
		padding: 0;
	}
	.strip-dates {
		display: grid;
		grid-template-columns: repeat(var(--n), minmax(0, 1fr));
		gap: 2px;
		height: 18px;
		margin-top: 2px;
		font-size: 12px;
		color: var(--ink-2);
		white-space: nowrap;
	}
	@media (max-width: 860px) {
		.strip {
			grid-template-columns: repeat(auto-fill, minmax(18px, 1fr));
		}
		.strip-dates {
			display: none; /* baris hari melipat, jadi tanggal tidak lagi sejajar */
		}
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
