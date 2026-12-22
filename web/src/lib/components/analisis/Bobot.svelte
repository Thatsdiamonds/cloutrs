<!-- Bagian 10 dan 11: parameter gabungan dan skor lengkap untuk jarak prakiraan terpilih. -->
<script lang="ts">
	import type { CalibrationBin, Contingency, N, ScoreDetail, ScoreRow } from '../../api/types';
	import { app } from '../../state/app.svelte';
	import { blockLabel, divergingStep, extent, LEAD_LABEL, niceTicks, rates, slotLabel } from '../../util/analysis';
	import { num, pct, signed } from '../../util/format';
	import { seriesRank } from '../../util/series';
	import { fmtIsoDate } from '../../util/time';
	import Bagian from './Bagian.svelte';
	import { sourceLook, type Col } from './cols';
	import { d, retry, st } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Jarak from './Jarak.svelte';
	import Kunci from './Kunci.svelte';
	import Perlu from './Perlu.svelte';
	import Skala from './Skala.svelte';
	import { view } from './view.svelte';
	import XYChart from './XYChart.svelte';

	const a = $derived(d.a);
	const v = $derived(a?.verification ?? null);
	const l = $derived(v?.leads.find((x) => x.lead === view.lead) ?? null);
	const w = $derived(d.f?.weights ?? null);
	const win = $derived(l ? `${fmtIsoDate(l.window_from)} – ${fmtIsoDate(l.window_to)}, n = ${l.n_days} hari` : null);
	const where = $derived(v ? `${v.measured_at.station_name} (${v.measured_at.icao})` : '');

	/* ---------- bobot ---------- */
	interface Wt {
		id: string;
		k: number;
	}
	const voters = $derived<Wt[]>((l?.voter_ids ?? []).map((id, k) => ({ id, k })));
	const G = $derived(`Disetel untuk ${LEAD_LABEL[view.lead].toLowerCase()}`);
	const WT = $derived<Array<Col<Wt>>>([
		{ id: 'm', head: 'Sumber', value: (r) => d.name(r.id) },
		{ id: 't', head: 'suhu', group: G, digits: 3, value: (r) => l?.weights.t[r.k] ?? null },
		{ id: 'b', head: 'hujan 3 jam', group: G, digits: 3, value: (r) => l?.weights.rain_block[r.k] ?? null },
		{ id: 'd', head: 'hujan harian', group: G, digits: 3, value: (r) => l?.weights.rain_daily[r.k] ?? null },
		{ id: 'f', head: 'MAE sesudah koreksi', unit: '°C', group: G, digits: 2, title: 'Dasar bobot suhu, di dalam jendela latih', value: (r) => l?.t_mae_fit[r.k] ?? null },
		{ id: 'ut', head: 'suhu', group: 'Dipakai prakiraan sekarang', digits: 3, value: (r) => w?.t[r.id] ?? null },
		{ id: 'ur', head: 'hujan', group: 'Dipakai prakiraan sekarang', digits: 3, value: (r) => w?.rain[r.id] ?? null }
	]);

	/* ---------- bias ---------- */
	const biasLimit = $derived.by(() => {
		const e = extent(l?.bias ?? []);
		return e ? (niceTicks(0, Math.max(Math.abs(e[0]), Math.abs(e[1])), 4).at(-1) ?? 1) : 1;
	});
	const tone = (x: N, limit: number): string | undefined => {
		const s = divergingStep(x, limit);
		return s ? `d${s < 0 ? 'm' : 'p'}${Math.abs(s)}` : undefined;
	};
	const slots = Array.from({ length: 24 }, (_, k) => k);
	const BIAS = $derived<Array<Col<number>>>([
		{ id: 'h', head: 'Jam WIB', value: slotLabel },
		...(a?.model_ids ?? []).map((id, k): Col<number> => {
			const look = sourceLook(id, d.name(id));
			return { id, head: look.short, title: d.name(id), color: look.color, group: 'Bias, °C (prakiraan − stasiun)', value: (h) => l?.bias[k]?.[h] ?? null, text: (h) => signed(l?.bias[k]?.[h] ?? null, 2), tone: (h) => tone(l?.bias[k]?.[h] ?? null, biasLimit) };
		}),
		...(a?.model_ids ?? []).map((id, k): Col<number> => ({ id: `n${id}`, head: sourceLook(id, d.name(id)).short, title: d.name(id), group: 'n hari per jam', digits: 0, value: (h) => l?.bias_n[k]?.[h] ?? null, tone: () => 'dim' }))
	]);

	/* ---------- kalibrasi ---------- */
	const span = (b: CalibrationBin): string => `${Math.round(b.lo * 100)}–${Math.round(b.hi * 100)}%`;
	const curves = $derived(l?.calibration ? [{ id: 'block', name: 'Hujan 3 jam', unit: 'blok', bins: l.calibration.block, fit: l.blend_fit.brier_block }, { id: 'daily', name: 'Hujan harian', unit: 'hari', bins: l.calibration.daily, fit: l.blend_fit.brier_daily }] : []);

	/* ---------- skor ---------- */
	interface Row {
		id: string;
		label: string;
		s: ScoreRow | null;
		x: ScoreDetail | null;
	}
	const bucket = $derived(d.s?.buckets.find((b) => b.lead === view.lead) ?? null);
	const place = (r: { id: string }): number => (r.id === 'blend' ? -3 : r.id === 'ens_mean' ? -2 : r.id === 'climatology' ? -1 : seriesRank(r.id));
	const rows = $derived<Row[]>(
		[...new Set([...(l?.scores.map((x) => x.id) ?? []), ...(bucket?.rows.map((x) => x.id) ?? [])])]
			.map((id) => ({ id, label: bucket?.rows.find((x) => x.id === id)?.label ?? d.name(id), s: bucket?.rows.find((x) => x.id === id) ?? null, x: l?.scores.find((x) => x.id === id) ?? null }))
			.sort((p, q) => place(p) - place(q))
	);
	const NAME: Col<Row> = { id: 'm', head: 'Sumber', value: (r) => r.label };
	const q = (i: number) => (r: Row): N => r.x?.t_err_q?.[i] ?? null;
	const GE = 'Persentil galat, °C';
	const TEMP: Array<Col<Row>> = [
		NAME,
		{ id: 'in', head: 'ikut gabungan', value: (r) => (r.s && r.s.role === 'model' ? (r.s.in_blend ? 'ya' : 'tidak') : null) },
		{ id: 'n', head: 'n jam', digits: 0, value: (r) => r.s?.n_hours ?? r.x?.n_hours ?? null },
		{ id: 'mae', head: 'MAE', unit: '°C', digits: 2, value: (r) => r.s?.t_mae ?? null, tone: () => 'strong' },
		{ id: 'bias', head: 'bias', unit: '°C', value: (r) => r.s?.t_bias ?? null, text: (r) => signed(r.s?.t_bias ?? null, 2) },
		{ id: 'deb', head: 'MAE tanpa bias', unit: '°C', digits: 2, value: (r) => r.s?.t_mae_debiased ?? null },
		{ id: 'rmse', head: 'RMSE', unit: '°C', digits: 2, value: (r) => r.x?.t_rmse ?? null },
		...['5', '25', '50', '75', '95'].map((p, i): Col<Row> => ({ id: `p${p}`, head: p, group: GE, value: q(i), text: (r) => signed(q(i)(r), 1) })),
		{ id: 'w', head: 'bobot suhu', digits: 3, value: (r) => (r.s?.role === 'model' ? r.s.weight_t : null) },
		{ id: 'wr', head: 'bobot hujan', digits: 3, value: (r) => (r.s?.role === 'model' ? r.s.weight_rain : null) }
	];
	function rain(pick: (x: ScoreDetail) => Contingency, brier: (s: ScoreRow) => N, bss: (x: ScoreDetail) => N, unit: string): Array<Col<Row>> {
		const c = (r: Row): Contingency | null => (r.x ? pick(r.x) : null);
		const share = (k: keyof ReturnType<typeof rates>) => (r: Row): N => {
			const t = c(r);
			return t ? rates(t)[k] : null;
		};
		const pc = (id: 'pod' | 'far' | 'csi' | 'accuracy', head: string, title: string): Col<Row> => ({ id, head, title, group: 'Dari tabel kontingensi', value: share(id), text: (r) => pct(share(id)(r)) });
		return [
			NAME,
			{ id: 'n', head: `n ${unit}`, digits: 0, value: (r) => c(r)?.n ?? null },
			{ id: 'h', head: 'kena', group: 'Jumlah kasus', digits: 0, value: (r) => c(r)?.hits ?? null },
			{ id: 'x', head: 'terlewat', group: 'Jumlah kasus', digits: 0, value: (r) => c(r)?.misses ?? null },
			{ id: 'f', head: 'alarm palsu', group: 'Jumlah kasus', digits: 0, value: (r) => c(r)?.false_alarms ?? null },
			{ id: 'z', head: 'kering benar', group: 'Jumlah kasus', digits: 0, value: (r) => c(r)?.correct_negatives ?? null },
			pc('pod', 'POD', 'Porsi hujan yang terprakirakan'),
			pc('far', 'FAR', 'Porsi prakiraan hujan yang ternyata kering'),
			pc('csi', 'CSI', 'Kena dibagi semua kasus yang melibatkan hujan'),
			pc('accuracy', 'akurasi', 'Kena dan kering benar dibagi semua kasus'),
			{ id: 'fb', head: 'bias frekuensi', title: '1 = memprakirakan hujan sesering kejadiannya', digits: 2, value: (r) => c(r)?.freq_bias ?? null },
			{ id: 'ets', head: 'ETS', title: 'Skor ancaman adil; 0 = setara tebakan acak', digits: 2, value: (r) => c(r)?.ets ?? null },
			{ id: 'br', head: 'Brier', title: 'Makin kecil makin baik', digits: 3, value: (r) => (r.s ? brier(r.s) : null), tone: () => 'strong' },
			{ id: 'bss', head: 'BSS', title: '1 − Brier / Brier klimatologi; di bawah 0 = lebih buruk daripada klimatologi', digits: 2, value: (r) => (r.x ? bss(r.x) : null) }
		];
	}
	const DAY = rain((x) => x.daily, (s) => s.rain_brier_daily, (x) => x.bss_daily, 'hari');
	const BLK = rain((x) => x.block, (s) => s.rain_brier_3h, (x) => x.bss_block, 'blok');

	/* ---------- kotak garis ---------- */
	const boxes = $derived(rows.filter((r) => r.x?.t_err_q));
	const bticks = $derived.by(() => {
		const e = extent(boxes.map((r) => r.x?.t_err_q ?? []));
		return e ? niceTicks(Math.min(0, e[0]), Math.max(0, e[1]), 6) : [0, 1];
	});
	const bx = (x: number): number => ((x - bticks[0]) / (bticks[bticks.length - 1] - bticks[0])) * 100;
</script>

<Bagian id="bobot" no={10} title="Bobot, bias, dan kalibrasi" badge="V" status={st('analysis')} onretry={retry('analysis')} lent={v} meta={[LEAD_LABEL[view.lead], win, where]} skeleton="700px">
	{#if a && v && l}
		<Jarak />
		{#if !l.in_use}<p class="teks">Jarak ini dihitung untuk perbandingan, tidak dipakai prakiraan mana pun. Prakiraan 24 jam ke depan memakai parameter sehari sebelumnya.</p>{/if}
		{#if !l.tuned}<p class="teks">Hari latih belum mencapai {a.method.min_train_days}, jadi semua bobot masih rata dan tanpa kalibrasi.</p>{/if}
		<div class="dua">
			<DataTable title="Bobot tiap sumber" file="bobot-{view.lead}" cols={WT} rows={voters} note="Bobot 0 atau – berarti sumbernya tidak ikut gabungan. Bobot suhu sebanding dengan 1/MAE, bobot hujan dengan keunggulan Brier." />
			<div>
				<h3>Dasar hujan dan rekam jejak <small>{win}</small></h3>
				<Kunci
					items={[
						['Hari dengan hujan tercatat', pct(l.rain_rate.daily)],
						['Blok 3 jam dengan hujan', pct(l.rain_rate.block)],
						['MAE suhu gabungan', l.blend_fit.t_mae === null ? null : `${num(l.blend_fit.t_mae, 2)} °C`],
						['Brier 3 jam gabungan', num(l.blend_fit.brier_block, 3)],
						['Brier harian gabungan', num(l.blend_fit.brier_daily, 3)]
					]}
				/>
				<p class="catatan">Ketiga angka terakhir diukur di dalam jendela latihnya sendiri, jadi lebih baik daripada hasil uji di bagian 12.</p>
			</div>
		</div>
		<div class="tiga">
			<div>
				<h3>Hujan tercatat per blok jam <small>porsi hari</small></h3>
				<XYChart title="Porsi hari dengan hujan tercatat per blok 3 jam" labels={l.rain_rate.by_block.map((_, b) => blockLabel(b))} series={[{ id: 'r', label: 'hujan tercatat', color: '--r4', values: l.rain_rate.by_block, mark: 'bars' }]} percent />
				<DataTable title="Hujan per blok" file="dasar-hujan-{view.lead}" fold rows={l.rain_rate.by_block.map((p, b) => ({ p, b }))} cols={[{ id: 'b', head: 'Jam', value: (r) => blockLabel(r.b) }, { id: 'p', head: 'hujan tercatat', value: (r) => r.p, text: (r) => pct(r.p) }]} />
			</div>
			{#each curves as c (c.id)}
				<div>
					<h3>Kalibrasi {c.name.toLowerCase()} <small>porsi suara → peluang</small></h3>
					<XYChart
						title="Kurva kalibrasi {c.name}"
						labels={c.bins.map((b) => `Suara ${pct(b.x)}`)}
						xs={c.bins.map((b) => b.x)}
						yRange={[0, 1]}
						percent
						diagonal
						xTitle="Porsi suara model"
						series={[{ id: 'y', label: 'peluang yang dipakai', color: '--s1', values: c.bins.map((b) => b.y), width: 2 }, { id: 'o', label: 'hujan tercatat', color: '--ink', values: c.bins.map((b) => b.observed), mark: 'dots', hollow: true }]}
						extra={(i) => `n = ${c.bins[i].n} ${c.unit}`}
					/>
					<DataTable
						title="Kelompok kalibrasi {c.name.toLowerCase()}"
						file="kalibrasi-{c.id}-{view.lead}"
						fold
						rows={c.bins}
						cols={[
							{ id: 's', head: 'Porsi suara', value: span },
							{ id: 'n', head: `n ${c.unit}`, digits: 0, value: (b) => b.n },
							{ id: 'o', head: 'hujan tercatat', value: (b) => b.observed, text: (b) => pct(b.observed) },
							{ id: 'x', head: 'suara (x)', value: (b) => b.x, text: (b) => pct(b.x) },
							{ id: 'y', head: 'peluang (y)', value: (b) => b.y, text: (b) => pct(b.y) }
						]}
					/>
				</div>
			{:else}
				<p class="teks">Kalibrasi belum disetel untuk jarak ini.</p>
			{/each}
		</div>
		<p class="catatan">Garis putus-putus = peluang sama dengan porsi suara (tanpa pengaruh kalibrasi). Titik berongga = porsi kasus dengan hujan tercatat; kurva ditarik ke arah rata-rata bila kasusnya sedikit.</p>
		<div>
			<Skala kind="dua" lo={-biasLimit} hi={biasLimit} unit="°C" left="terlalu dingin" right="terlalu panas" />
			<DataTable title="Bias suhu per jam dan model" file="bias-{view.lead}" cols={BIAS} rows={slots} max={620} note={v.bias_applied ? `Disusutkan ke 0 seolah ada ${num(a.method.bias_shrink, 0)} hari tanpa bias. Jam = akhir selang satu jam.` : `Tidak dipakai di ${d.here}: bias bersifat lokal, jadi hanya bobot dan kalibrasi yang dipinjam.`} />
		</div>
	{/if}
</Bagian>

<Bagian id="skor" no={11} title="Skor lengkap {a?.method.window_days ?? 30} hari" badge="V" status={st('scores')} onretry={retry('scores')} lent={v} meta={[LEAD_LABEL[view.lead], win ?? (bucket && `n = ${bucket.n_days} hari`), where || (d.s?.station && `diukur di stasiun ${d.s.station}`), 'Suhu dalam °C, prakiraan − stasiun']} skeleton="700px">
	{#if rows.length}
		<Jarak />
		{#if !a}<Perlu status={st('analysis')} what="RMSE, persentil, dan tabel kontingensi" onretry={retry('analysis')} />{/if}
		<DataTable title="Suhu" file="skor-suhu-{view.lead}" cols={TEMP} rows={rows} />
		{#if boxes.length}
			<div>
				<h3>Sebaran galat suhu <small>garis = persentil 5–95, kotak = 25–75, tanda = median, °C</small></h3>
				<div class="kotak tnum" role="img" aria-label="Sebaran galat suhu tiap sumber; angkanya di tabel Suhu">
					{#each boxes as r (r.id)}
						{const e = $derived(r.x?.t_err_q ?? [0, 0, 0, 0, 0])}
						<span class="nm">{r.label}</span>
						<span class="tr" title="{r.label}: {e.map((n) => signed(n, 1)).join(' / ')} °C">
							{#each bticks as t (t)}<i class={['tk', { nol: t === 0 }]} style:left="{bx(t)}%"></i>{/each}
							<i class="wh" style:left="{bx(e[0])}%" style:width="{bx(e[4]) - bx(e[0])}%"></i>
							<i class="bo" style:left="{bx(e[1])}%" style:width="{bx(e[3]) - bx(e[1])}%" style:background="var({sourceLook(r.id, r.label).color})"></i>
							<i class="md" style:left="{bx(e[2])}%"></i>
						</span>
					{/each}
					<span></span><span class="ax">{#each bticks as t (t)}<b style:left="{bx(t)}%">{num(t, 0)}</b>{/each}</span>
				</div>
			</div>
		{/if}
		<DataTable title="Hujan harian (≥ {num(a?.method.rain_day_mm ?? 1, 0)} mm untuk model)" file="skor-hujan-harian-{view.lead}" cols={DAY} rows={rows} />
		<DataTable title="Hujan per blok 3 jam (≥ {num(a?.method.rain_block_mm ?? 0.5)} mm untuk model)" file="skor-hujan-3-jam-{view.lead}" cols={BLK} rows={rows} />
		<p class="catatan">
			Sumber berupa peluang dihitung "hujan" bila peluangnya ≥ 50%. BSS dibandingkan dengan klimatologi stasiun. Makin kecil n, makin mudah angkanya berubah. BMKG hanya punya skor hari yang sama, karena arsipnya baru dimulai saat aplikasi berjalan.
			"–" pada POD, FAR, atau CSI berarti tidak ada kasus untuk membaginya.
		</p>
		{#each d.s?.notes ?? [] as n (n)}<p class="catatan">{n}</p>{/each}
	{:else if d.s}
		<p class="teks">Belum ada skor untuk jarak {LEAD_LABEL[view.lead].toLowerCase()}.</p>
	{/if}
</Bagian>

<style>
	.kotak {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		gap: 2px 12px;
		align-items: center;
		max-width: 860px;
		font-size: 12px;
	}
	.tr {
		position: relative;
		height: 16px;
	}
	.tr i {
		position: absolute;
	}
	.tk {
		top: -1px;
		bottom: -1px;
		border-left: 1px solid var(--line);
	}
	.tk.nol {
		border-color: var(--ink-2);
	}
	.wh {
		top: 7px;
		height: 2px;
		background: var(--ink-3);
	}
	.bo {
		top: 3px;
		height: 10px;
		border-radius: 2px;
	}
	.md {
		top: 1px;
		width: 3px;
		height: 14px;
		margin-left: -1.5px;
		background: var(--surface);
		outline: 1px solid var(--ink);
	}
	.ax {
		position: relative;
		height: 16px;
		color: var(--ink-2);
	}
	.ax b {
		position: absolute;
		transform: translateX(-50%);
		font-weight: 400;
	}
</style>
