<!-- Bagian 12–15: uji keunggulan, keandalan peluang, pola galat, dan keyakinan. -->
<script lang="ts">
	import type { Evaluation, Lead, N, Reliability } from '../../api/types';
	import { AGAINST_LABEL, blockLabel, extent, LEAD_LABEL, METRIC_LABEL, neutralStep, niceTicks, pValue, slotLabel, testCount, VERDICT_LABEL } from '../../util/analysis';
	import { num, pct } from '../../util/format';
	import { confidenceVerdict, MIN_CHECK_DAYS } from '../../util/scores';
	import { fmtIsoDate } from '../../util/time';
	import type { ChartSeries } from '../LineChart.svelte';
	import Bagian from './Bagian.svelte';
	import { sourceLook, type Col } from './cols';
	import { d, retry, st } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Harian from './Harian.svelte';
	import Jarak from './Jarak.svelte';
	import Kunci from './Kunci.svelte';
	import Legenda from './Legenda.svelte';
	import Perlu from './Perlu.svelte';
	import Skala from './Skala.svelte';
	import { view } from './view.svelte';
	import XYChart, { type XYSeries } from './XYChart.svelte';

	const a = $derived(d.a);
	const v = $derived(a?.verification ?? null);
	const m = $derived(a?.method ?? null);
	const evs = $derived(v?.evaluation ?? []);
	/** uji hanya ada untuk 'd1' dan 'd2' */
	const e = $derived(evs.find((x) => x.lead === view.lead) ?? evs[0] ?? null);
	const evLeads = $derived<Lead[]>(evs.map((x) => x.lead));
	const shifted = $derived(!!e && e.lead !== view.lead);
	const span = (x: { from: string; to: string }): string => `${fmtIsoDate(x.from)} – ${fmtIsoDate(x.to)}`;
	const where = $derived(v ? `${v.measured_at.station_name} (${v.measured_at.icao})` : '');
	const TOO_FEW = 'Hari uji belum cukup untuk bagian ini.';

	/* ---------- uji ---------- */
	type Test = Evaluation['tests'][number];
	const against = (t: Test): string => (t.against === 'single' ? `${AGAINST_LABEL.single}: ${d.name(t.id)}` : AGAINST_LABEL[t.against]);
	const TESTS: Array<Col<Test>> = [
		{ id: 'm', head: 'Ukuran', value: (t) => t.metric, text: (t) => METRIC_LABEL[t.metric] },
		{ id: 'a', head: 'Dibanding', left: true, value: against },
		{ id: 'd', head: 'selisih', digits: 3, value: (t) => t.diff, text: (t) => sig3(t.diff) },
		{ id: 'lo', head: 'bawah', group: 'Selang 95%', digits: 3, value: (t) => t.lo, text: (t) => sig3(t.lo) },
		{ id: 'hi', head: 'atas', group: 'Selang 95%', digits: 3, value: (t) => t.hi, text: (t) => sig3(t.hi) },
		{ id: 'p', head: 'p', value: (t) => t.p, text: (t) => pValue(t.p) },
		{ id: 'n', head: 'n hari', digits: 0, value: (t) => t.n_days },
		{ id: 'v', head: 'Putusan', left: true, value: (t) => VERDICT_LABEL[t.verdict], tone: (t) => (t.verdict === 'better' || t.verdict === 'worse' ? 'strong' : 'dim') }
	];
	const sig3 = (x: N): string => (x === null ? '–' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${num(Math.abs(x), 3)}`);
	const forest = $derived(
		(['t_mae', 'rain_brier_3h', 'rain_brier_daily'] as const).map((metric) => {
			const tests = e?.tests.filter((t) => t.metric === metric) ?? [];
			const x = extent([tests.flatMap((t) => [t.lo, t.hi, t.diff])]) ?? [0, 1];
			const ticks = niceTicks(Math.min(0, x[0]), Math.max(0, x[1]), 4);
			return { metric, tests, ticks, at: (y: number) => ((y - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * 100 };
		})
	);
	const leftOut = $derived(e ? Object.entries(e.left_out).filter(([, ids]) => ids.length) : []);

	/* ---------- keandalan ---------- */
	const rels = $derived(v?.reliability ?? []);
	const relTitle = (r: Reliability): string => `${r.kind === 'daily' ? 'Harian' : 'Blok 3 jam'}, ${r.scope === 'here' ? `stasiun ${v?.measured_at.icao}` : `${r.n_stations} stasiun digabung`}`;
	const relN = (r: Reliability): number => r.bins.reduce((s, b) => s + b.n, 0);
	const REL: Array<Col<Reliability['bins'][number]>> = [
		{ id: 'g', head: 'Peluang', unit: '%', value: (b) => `${b.lo}–${b.hi}` },
		{ id: 'n', head: 'n', digits: 0, value: (b) => b.n },
		{ id: 'p', head: 'rata-rata peluang', value: (b) => b.mean_prob, text: (b) => pct(b.mean_prob) },
		{ id: 'o', head: 'hujan tercatat', value: (b) => b.observed, text: (b) => pct(b.observed), tone: () => 'strong' },
		{ id: 'c', head: 'selang 95%', value: (b) => (b.ci_lo === null || b.ci_hi === null ? null : `${Math.round(b.ci_lo * 100)}–${Math.round(b.ci_hi * 100)}%`), text: (b) => (b.n === 0 ? '–' : b.ci_lo === null || b.ci_hi === null ? 'kasus kurang untuk selang' : `${Math.round(b.ci_lo * 100)}–${Math.round(b.ci_hi * 100)}%`) }
	];

	/* ---------- pola galat ---------- */
	const xy = (matrix: N[][]): XYSeries[] =>
		(e?.ids ?? []).map((id, k) => {
			const l = sourceLook(id, d.name(id));
			return { id, label: l.short, color: l.color, values: matrix[k] ?? [], width: l.width, dash: l.dash?.join(' ') };
		});
	const lines = (matrix: N[][]): ChartSeries[] =>
		(e?.ids ?? []).flatMap((id, k) => {
			const l = sourceLook(id, d.name(id));
			return matrix[k]?.some((x) => x !== null) ? [{ id, label: l.short, color: l.color, values: matrix[k], width: l.width, dash: l.dash }] : [];
		});
	const legend = $derived((e?.ids ?? []).map((id) => {
		const l = sourceLook(id, d.name(id));
		return { id, label: id === 'blend' ? 'Gabungan Clout' : id === 'ens_mean' ? 'Rata-rata model' : l.short, color: l.color, mark: l.dash ? ('dash' as const) : ('line' as const), thick: id === 'blend' };
	}));
	function matrixCols(matrix: N[][], group: string, digits: 1 | 2 | 3, tone?: (x: N) => string | undefined, ids: readonly string[] = e?.ids ?? []): Array<Col<number>> {
		return ids.map((id, k) => {
			const l = sourceLook(id, d.name(id));
			return { id: `${group}${id}`, head: l.short, title: d.name(id), color: l.color, group, digits, value: (i: number) => matrix[k]?.[i] ?? null, tone: tone ? (i: number) => tone(matrix[k]?.[i] ?? null) : undefined };
		});
	}
	const ix = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
	const BLOCK = $derived<Array<Col<number>>>(
		e
			? [
					{ id: 'b', head: 'Blok WIB', value: blockLabel },
					{ id: 'n', head: 'n', digits: 0, value: (b) => e.by_block.n[b] },
					{ id: 'o', head: 'hujan tercatat', value: (b) => e.by_block.observed[b], text: (b) => pct(e.by_block.observed[b]) },
					{ id: 'p', head: 'peluang rata-rata', value: (b) => e.by_block.mean_prob[b], text: (b) => pct(e.by_block.mean_prob[b]) },
					{ id: 'b1', head: 'Gabungan', group: 'Brier', digits: 3, value: (b) => e.by_block.brier.blend[b], tone: () => 'strong' },
					{ id: 'b2', head: 'Rata-rata', group: 'Brier', digits: 3, value: (b) => e.by_block.brier.ens_mean[b] },
					{ id: 'b3', head: 'Klimatologi', group: 'Brier', digits: 3, value: (b) => e.by_block.brier.climatology[b] }
				]
			: []
	);
	const dayExtent = $derived(e ? (extent(e.by_day.t_mae) ?? [0, 1]) : [0, 1]);
	const dayOrder = $derived(e ? ix(e.by_day.dates.length).reverse() : []);
	const DAYS = $derived<Array<Col<number>>>(
		e
			? [
					{ id: 'd', head: 'Hari', left: true, value: (i) => e.by_day.dates[i], text: (i) => fmtIsoDate(e.by_day.dates[i]) },
					{ id: 'n', head: 'n jam', digits: 0, value: (i) => e.by_day.n_hours[i] },
					...matrixCols(e.by_day.t_mae, 'MAE suhu, °C', 2, (x) => (neutralStep(x, dayExtent[0], dayExtent[1]) > 0 ? `n${neutralStep(x, dayExtent[0], dayExtent[1])}` : undefined))
				]
			: []
	);
	const yn = (x: 0 | 1 | null | undefined): string => (x === 1 ? 'hujan' : x === 0 ? 'kering' : '–');
	const RAIN = $derived<Array<Col<number>>>(
		e
			? [
					{ id: 'd', head: 'Hari', left: true, value: (i) => e.by_day.dates[i], text: (i) => fmtIsoDate(e.by_day.dates[i]) },
					{ id: 'o', head: 'Stasiun', value: (i) => e.by_day.rain_obs[i], text: (i) => yn(e.by_day.rain_obs[i]), tone: () => 'strong' },
					...(['blend', 'ens_mean', 'climatology'] as const).map((id): Col<number> => ({ id, head: sourceLook(id, '').short, group: 'Peluang', value: (i) => e.by_day.rain_prob[id][i], text: (i) => pct(e.by_day.rain_prob[id][i]) })),
					...(a?.model_ids ?? []).map((id, k): Col<number> => ({ id, head: sourceLook(id, d.name(id)).short, title: d.name(id), color: sourceLook(id, d.name(id)).color, group: `Tebakan model (≥ ${num(m?.rain_day_mm ?? 1, 0)} mm)`, value: (i) => e.by_day.rain_model[k]?.[i] ?? null, text: (i) => yn(e.by_day.rain_model[k]?.[i]) }))
				]
			: []
	);
	const probDaily = $derived<ChartSeries[]>(
		e
			? [
					{ id: 'c', label: 'Klimatologi', color: '--ink-3', dash: [2, 3], width: 1.5, values: e.by_day.rain_prob.climatology.map((x) => (x === null ? null : x * 100)) },
					{ id: 'p', label: 'Gabungan Clout', color: '--r4', width: 2, values: e.by_day.rain_prob.blend.map((x) => (x === null ? null : x * 100)) },
					{ id: 'o', label: 'Hujan tercatat (100 = ya)', color: '--ink', mark: 'points', hollow: true, values: e.by_day.rain_obs.map((x) => (x === null ? null : x * 100)) }
				]
			: []
	);
	const ROLL = $derived<Array<Col<number>>>(
		e
			? [
					{ id: 'd', head: 'Sampai', left: true, value: (i) => e.rolling.dates[i], text: (i) => fmtIsoDate(e.rolling.dates[i]) },
					{ id: 'n', head: 'n hari', digits: 0, value: (i) => e.rolling.n_days[i] },
					...matrixCols(e.rolling.t_mae, 'MAE suhu, °C', 2),
					...matrixCols(e.rolling.brier_daily, 'Brier harian', 3),
					...matrixCols(e.rolling.brier_3h, 'Brier 3 jam', 3)
				]
			: []
	);
	/** Brier jauh di bawah 1, jadi sumbunya mengikuti rentang data dan bukan batas bawaan */
	function rollRange(matrix: N[][]): [number, number] | null {
		const x = extent(matrix);
		if (!x) return null;
		const t = niceTicks(x[0], x[1], 4);
		return [t[0], t[t.length - 1]];
	}
	const corr = $derived(v?.error_corr ?? null);
	const CORR = $derived<Array<Col<number>>>([
		{ id: 'm', head: 'Model', value: (k) => d.name(a?.model_ids[k] ?? '') },
		...(corr && a ? matrixCols(corr.r[0]?.map((_, col) => corr.r.map((row) => row[col])) ?? [], '', 2, (x) => (neutralStep(x, 0, 1) > 0 ? `n${neutralStep(x, 0, 1)}` : undefined), a.model_ids) : [])
	]);

	/* ---------- keyakinan ---------- */
	const check = $derived(d.h ? confidenceVerdict(d.h.confidence_check) : null);
	const fit = $derived(v?.leads.filter((x) => x.in_use) ?? []);
</script>

<Bagian id="uji" no={12} title="Uji keunggulan di luar sampel" badge="V" status={st('analysis')} onretry={retry('analysis')} lent={v} meta={e ? [LEAD_LABEL[e.lead], `${e.n_test} hari uji`, span(e), `hujan pada ${e.rain_days} dari ${e.obs_days} hari teramati`, where] : []} skeleton="520px">
	{#if a && v && m}
		{#if e}
			<Jarak leads={evLeads} />
			{#if shifted}<p class="catatan">Uji tidak dibuat untuk jarak hari yang sama; yang tampil {LEAD_LABEL[e.lead].toLowerCase()}.</p>{/if}
			<p class="teks">Selisih = Gabungan Clout − pembanding. Negatif berarti Gabungan Clout lebih baik. Selang yang melewati nol berarti belum terbukti.</p>
			<div class="tiga">
				{#each forest as f (f.metric)}
					<div>
						<h3>{METRIC_LABEL[f.metric]}</h3>
						<div class="hutan tnum" role="img" aria-label="Selang 95% selisih {METRIC_LABEL[f.metric]}; angkanya di tabel">
							{#each f.tests as t (t.against)}
								<span class="nm">{AGAINST_LABEL[t.against]}</span>
								<span class="tr" title="{against(t)}: {sig3(t.diff)} ({sig3(t.lo)} … {sig3(t.hi)}), {VERDICT_LABEL[t.verdict]}">
									{#each f.ticks as k (k)}<i class={['tk', { nol: k === 0 }]} style:left="{f.at(k)}%"></i>{/each}
									{#if t.lo !== null && t.hi !== null}<i class="ci" style:left="{f.at(t.lo)}%" style:width="{f.at(t.hi) - f.at(t.lo)}%"></i>{/if}
									{#if t.diff !== null}<i class={['pt', { tegas: t.verdict === 'better' || t.verdict === 'worse' }]} style:left="{f.at(t.diff)}%"></i>{/if}
								</span>
							{/each}
							<span></span><span class="ax">{#each f.ticks as k (k)}<b style:left="{f.at(k)}%">{num(k, 2)}</b>{/each}</span>
						</div>
					</div>
				{/each}
			</div>
			<p class="catatan">Titik penuh = putusan "lebih baik" atau "lebih buruk"; titik berongga = belum terbukti atau data kurang.</p>
			<DataTable title="Semua uji, {LEAD_LABEL[e.lead].toLowerCase()}" file="uji-{e.lead}" cols={TESTS} rows={e.tests} />
			{#each leftOut as [metric, ids] (metric)}<p class="catatan">Tidak ikut dibandingkan pada {METRIC_LABEL[metric as keyof typeof METRIC_LABEL]} karena datanya terlalu bolong: {ids.map(d.name).join(', ')}.</p>{/each}
			<p class="catatan">
				{testCount(evs)} uji ({evs.length} jarak) tanpa koreksi uji berganda: satu "lebih baik" yang berdiri sendiri bukan bukti kuat. "Model tunggal terbaik" dipilih setelah melihat hasilnya, jadi pembanding ini lebih berat daripada yang bisa dipilih di muka.
				Putusan "lebih baik" butuh dua cara yang sepakat pada batas {num(m.alpha, 2)}: bootstrap blok {m.bootstrap_block_days} hari ({num(m.bootstrap_n, 0)} ulangan) dan uji Diebold-Mariano.
			</p>
		{:else}
			<p class="teks">{TOO_FEW}</p>
		{/if}
	{/if}
</Bagian>

<Bagian id="keandalan" no={13} title="Keandalan peluang hujan" badge="V" status={st('analysis')} onretry={retry('analysis')} lent={v} meta={rels.length ? ['Hujan = tercatat di stasiun', span(rels[0]), `${rels[0].leads.map((l) => LEAD_LABEL[l].toLowerCase()).join(' dan ')} digabung`] : []} skeleton="520px">
	{#if a && v}
		{#if rels.length}
			<div class="empat">
				{#each rels as r (`${r.scope}${r.kind}`)}
					{const top = $derived(Math.max(1, ...r.bins.map((b) => b.n)))}
					{const shown = $derived(r.bins.filter((b) => b.mean_prob !== null))}
					<div>
						<h3>{relTitle(r)} <small>n = {num(relN(r), 0)} {r.kind === 'daily' ? 'hari' : 'blok'} · {span(r)}</small></h3>
						<XYChart
							title="Keandalan {relTitle(r)}"
							labels={shown.map((b) => `Peluang ${b.lo}–${b.hi}%`)}
							xs={shown.map((b) => b.mean_prob ?? 0)}
							yRange={[0, 1]}
							percent
							diagonal
							height={230}
							xTitle="Peluang yang diprakirakan"
							series={[{ id: 'o', label: 'hujan tercatat', color: '--s1', values: shown.map((b) => b.observed), lo: shown.map((b) => b.ci_lo), hi: shown.map((b) => b.ci_hi), mark: 'dots', radii: shown.map((b) => 4 + 6 * Math.sqrt(b.n / top)) }]}
							extra={(i) => `n = ${shown[i].n}`}
						/>
						<div class="hist tnum" role="img" aria-label="Jumlah kasus per kelompok peluang; angkanya di tabel">{#each r.bins as b (b.lo)}<span><b>{b.n}</b><i style:height="{(b.n / top) * 34}px"></i>{b.lo}–{b.hi}</span>{/each}</div>
						<DataTable title="Kelompok peluang" file="keandalan-{r.kind}-{r.scope === 'here' ? 'stasiun' : 'gabungan'}" fold cols={REL} rows={r.bins} />
					</div>
				{/each}
			</div>
			<p class="catatan">Garis putus-putus = peluang tepat sama dengan kejadiannya. Luas titik mengikuti jumlah kasus; batang = jumlah kasus tiap kelompok. Garis tegak = selang 95%, hanya bila kasusnya cukup. Karena dua jarak prakiraan digabung, satu hari bisa terhitung dua kali.</p>
		{:else}
			<p class="teks">{TOO_FEW}</p>
		{/if}
	{/if}
</Bagian>

<Bagian id="galat" no={14} title="Pola galat" badge="V" status={st('analysis')} onretry={retry('analysis')} lent={v} meta={e ? [LEAD_LABEL[e.lead], `${e.n_test} hari uji`, span(e), where] : []} skeleton="900px">
	{#if a && v && m}
		{#if e}
			<Jarak leads={evLeads} />
			<Legenda items={legend} />
			<div class="dua">
				<div>
					<h3>MAE suhu per jam <small>°C</small></h3>
					<XYChart title="MAE suhu per jam" unit="°C" labels={ix(24).map(slotLabel)} series={xy(e.by_hour.mae)} digits={2} zeroBased extra={(h) => `n = ${Math.max(0, ...e.by_hour.n.map((r) => r[h] ?? 0))} hari`} />
				</div>
				<div>
					<h3>Bias suhu per jam <small>°C, prakiraan − stasiun</small></h3>
					<XYChart title="Bias suhu per jam" unit="°C" labels={ix(24).map(slotLabel)} series={xy(e.by_hour.bias)} digits={2} zeroBased />
				</div>
			</div>
			<DataTable title="Galat suhu per jam" file="galat-per-jam-{e.lead}" fold rows={ix(24)} cols={[{ id: 'h', head: 'Jam WIB', value: slotLabel }, ...matrixCols(e.by_hour.mae, 'MAE, °C', 2), ...matrixCols(e.by_hour.bias, 'Bias, °C', 2), ...matrixCols(e.by_hour.n, 'n hari', 1).map((c) => ({ ...c, digits: 0 as const }))]} />
			<div class="dua">
				<div>
					<h3>Brier hujan per blok 3 jam <small>makin kecil makin baik</small></h3>
					<XYChart title="Brier hujan per blok 3 jam" labels={ix(8).map(blockLabel)} digits={3} zeroBased series={[{ id: 'b', label: 'Gabungan Clout', color: '--ink', width: 2.5, values: e.by_block.brier.blend }, { id: 'e', label: 'Rata-rata model', color: '--ink-3', dash: '6 3', values: e.by_block.brier.ens_mean }, { id: 'c', label: 'Klimatologi', color: '--ink-3', dash: '2 3', values: e.by_block.brier.climatology }]} extra={(b) => `n = ${e.by_block.n[b]}`} />
				</div>
				<div>
					<h3>Peluang rata-rata dan hujan tercatat <small>per blok 3 jam</small></h3>
					<XYChart title="Peluang rata-rata dan hujan tercatat per blok" labels={ix(8).map(blockLabel)} percent zeroBased series={[{ id: 'p', label: 'peluang rata-rata', color: '--s1', width: 2, values: e.by_block.mean_prob }, { id: 'o', label: 'hujan tercatat', color: '--ink', mark: 'dots', hollow: true, values: e.by_block.observed }]} extra={(b) => `n = ${e.by_block.n[b]}`} />
				</div>
			</div>
			<DataTable title="Hujan per blok" file="galat-per-blok-{e.lead}" cols={BLOCK} rows={ix(8)} />
			<div>
				<Skala kind="netral" lo={dayExtent[0]} hi={dayExtent[1]} unit="°C" />
				<DataTable title="MAE suhu tiap hari uji" file="galat-per-hari-{e.lead}" cols={DAYS} rows={dayOrder} max={300} note="Makin kontras dengan latar = galat makin besar. Paling banyak 90 hari uji terakhir, terbaru di atas." />
			</div>
			<Harian title="Peluang hujan harian dan hujan yang tercatat" sub="%, titik di 100 = hujan tercatat, di 0 = tidak" dates={e.by_day.dates} series={probDaily} unit="%" digits={0} yRange={[0, 105]} />
			<DataTable title="Hujan tiap hari uji" file="hujan-per-hari-{e.lead}" fold cols={RAIN} rows={dayOrder} />
			<div class="tiga">
				<Harian title="MAE suhu bergulir" sub="°C" dates={e.rolling.dates} series={lines(e.rolling.t_mae)} unit="°C" digits={2} />
				<Harian title="Brier harian bergulir" dates={e.rolling.dates} series={lines(e.rolling.brier_daily)} digits={3} yRange={rollRange(e.rolling.brier_daily)} />
				<Harian title="Brier 3 jam bergulir" dates={e.rolling.dates} series={lines(e.rolling.brier_3h)} digits={3} yRange={rollRange(e.rolling.brier_3h)} />
			</div>
			<DataTable title="Skor bergulir {m.window_days} hari" file="skor-bergulir-{e.lead}" fold cols={ROLL} rows={ix(e.rolling.dates.length).reverse()} />
			<p class="catatan">Tiap titik memakai {m.window_days} hari yang berakhir pada tanggal itu. Titik bertetangga berbagi {m.window_days - 1} hari, jadi naik-turunnya bukan tren yang berdiri sendiri.</p>
		{:else}
			<p class="teks">{TOO_FEW}</p>
		{/if}
		{#if corr}
			<div>
				<Skala kind="netral" lo={0} hi={1} />
				<DataTable title="Korelasi galat suhu antarmodel" file="korelasi-galat" cols={CORR} rows={ix(a.model_ids.length)} note="Sehari sebelumnya, n = {num(corr.n_hours, 0)} jam, setelah galat rata-rata tiap jam dibuang. Dekat 1 = salah bersamaan, jadi tidak saling menambal. Nilai di bawah 0 tidak diwarnai." />
			</div>
		{/if}
	{/if}
</Bagian>

<Bagian id="keyakinan" no={15} title="Keyakinan" badge="E" status={st('analysis')} onretry={retry('analysis')} lent={v} meta={['Angka 0–1, tanpa satuan']} skeleton="260px">
	{#if a && v && m}
		<p class="teks">Label ini belum terbukti membedakan prakiraan yang tepat dan tidak. Rumusnya: {num(m.confidence.agreement_weight, 1)} × kesepakatan model + {num(m.confidence.history_weight, 1)} × rekam jejak.</p>
		<div class="dua">
			<Kunci
				items={[
					['Kesepakatan suhu', `turun dari 1 ke 0 saat sebaran mencapai ${num(m.confidence.spread_zero_c, 1)} °C (kolom "± sebaran" di bagian 5)`],
					['Kesepakatan hujan', 'makin jauh peluang dari 50%, makin tinggi'],
					['Rekam jejak suhu', `turun dari 1 ke 0 saat MAE mencapai ${num(m.confidence.mae_zero_c, 1)} °C`],
					['Rekam jejak hujan', `turun dari 1 ke 0 saat Brier mencapai ${num(m.confidence.brier_zero, 2)}`],
					['Batas label', `tinggi ≥ ${num(m.confidence.high, 2)}, sedang ≥ ${num(m.confidence.mid, 2)}, di bawahnya rendah`],
					['Parameter pinjaman', v.basis === 'borrowed' ? `rekam jejak dikali ${num(m.confidence.borrowed_factor, 1)} (dipakai di ${d.here})` : `rekam jejak dikali ${num(m.confidence.borrowed_factor, 1)}; tidak berlaku di ${d.here}`]
				]}
			/>
			<DataTable
				title="Masukan rekam jejak"
				file="keyakinan-masukan"
				rows={fit}
				cols={[
					{ id: 'l', head: 'Parameter', value: (r) => LEAD_LABEL[r.lead] },
					{ id: 'n', head: 'n hari', digits: 0, value: (r) => r.n_days },
					{ id: 't', head: 'MAE suhu', unit: '°C', digits: 2, value: (r) => r.blend_fit.t_mae },
					{ id: 'b', head: 'Brier 3 jam', digits: 3, value: (r) => r.blend_fit.brier_block },
					{ id: 'd', head: 'Brier harian', digits: 3, value: (r) => r.blend_fit.brier_daily }
				]}
			/>
		</div>
		{#if check?.rows.length}
			<DataTable
				title="Ketepatan tebakan hujan harian menurut label, di luar sampel"
				file="keyakinan-validasi"
				rows={check.rows}
				cols={[
					{ id: 'l', head: 'Label', value: (r) => r.label },
					{ id: 'n', head: 'n hari', digits: 0, value: (r) => r.n },
					{ id: 'a', head: 'tepat', value: (r) => r.accuracy, text: (r) => pct(r.accuracy) },
					{ id: 'c', head: 'selang 95%', value: (r) => (r.lo === null || r.hi === null ? null : `${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%`) },
					{ id: 'u', head: 'ikut dibandingkan', value: (r) => (r.usable ? 'ya' : `tidak (< ${MIN_CHECK_DAYS} hari)`) }
				]}
				note={check.verdict.kind === 'insufficient' ? 'Belum cukup hari untuk membandingkan label.' : check.verdict.kind === 'fail' ? `Label "${check.verdict.higher.label}" tidak lebih sering tepat daripada "${check.verdict.lower.label}".` : check.verdict.kind === 'overlap' ? 'Urutannya sesuai, tetapi selangnya masih tumpang-tindih.' : 'Di lokasi ini urutan dan selangnya terpisah; labelnya tetap eksperimental sampai semua jarak lolos dan bertahan saat data bertambah.'}
			/>
		{:else if d.h}
			<p class="catatan">Tabel ketepatan per label tidak ada untuk {d.here}: hanya dihitung di lokasi yang punya stasiun.</p>
		{:else}
			<Perlu status={st('history')} what="Ketepatan per label" onretry={retry('history')} />
		{/if}
	{/if}
</Bagian>

<style>
	.hutan {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: 4px 10px;
		align-items: center;
		font-size: 12px;
		padding-right: 14px;
	}
	.tr {
		position: relative;
		height: 18px;
	}
	.tr i {
		position: absolute;
	}
	.tk {
		top: -2px;
		bottom: -2px;
		border-left: 1px solid var(--line);
	}
	.tk.nol {
		border-color: var(--ink);
	}
	.ci {
		top: 8px;
		height: 2px;
		background: var(--ink-2);
	}
	.pt {
		top: 4px;
		width: 10px;
		height: 10px;
		margin-left: -5px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--surface);
	}
	.pt.tegas {
		background: var(--ink);
	}
	.ax {
		position: relative;
		height: 16px;
		color: var(--ink-2);
		font-size: 11px;
	}
	.ax b {
		position: absolute;
		transform: translateX(-50%);
		font-weight: 400;
	}
	.hist {
		display: flex;
		align-items: flex-end;
		gap: 2px;
		margin: 4px 18px 6px 42px;
		font-size: 10.5px;
		color: var(--ink-2);
		text-align: center;
	}
	.hist span {
		flex: 1;
	}
	.hist b {
		display: block;
		font-weight: 550;
		color: var(--ink);
	}
	.hist i {
		display: block;
		border-radius: 3px 3px 0 0;
		background: color-mix(in srgb, var(--ink-2) 45%, var(--surface));
	}
</style>
