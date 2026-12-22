<!-- Bagian 6 dan 7: hujan per blok 3 jam, dan angka harian per model. -->
<script lang="ts">
	import type { AnalysisExtra, N } from '../../api/types';
	import { rainProb } from '../../copy';
	import { app } from '../../state/app.svelte';
	import { byTime, VERDICT_LABEL } from '../../util/analysis';
	import { AXIS_L, AXIS_R } from '../../util/axis';
	import { num, pct } from '../../util/format';
	import { rainVotes, seriesRank } from '../../util/series';
	import { fmtClock, fmtDayClock, fmtIsoDate } from '../../util/time';
	import RainGrid from '../RainGrid.svelte';
	import Bagian from './Bagian.svelte';
	import { sourceLook, type Col } from './cols';
	import { CAPE_NOTE, d, NO_EXTRA, retry, st, timeCol, verifiedWord } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Legenda from './Legenda.svelte';
	import Perlu from './Perlu.svelte';
	import SyncChart from './SyncChart.svelte';
	import { view } from './view.svelte';

	const f = $derived(d.f);
	const a = $derived(d.a);
	const c = $derived(d.c);
	const b = $derived(a?.blocks_3h ?? null);
	const words = $derived(rainProb(app.rainBasis));

	interface Block {
		t: number;
		a: number;
		f: number;
	}
	const blocks = $derived.by<Block[]>(() => {
		const ax = byTime(b?.times ?? []);
		const fx = byTime(f?.blocks_3h.times ?? []);
		return (f?.blocks_3h.times ?? b?.times ?? []).map((t) => ({ t, a: ax(t), f: fx(t) }));
	});
	const probOf = (r: Block): N => f?.blocks_3h.rain_prob[r.f] ?? b?.rain_prob[r.a] ?? null;
	const COLS = $derived<Array<Col<Block>>>([
		{ ...timeCol<Block>((r) => r.t, 'Blok'), text: (r) => `${fmtDayClock(r.t, app.offsetS)}–${fmtClock(r.t + 10800, app.offsetS)}` },
		{ id: 'yes', head: 'model hujan', group: 'Suara model', digits: 0, value: (r) => b?.votes_yes[r.a] ?? null },
		{ id: 'of', head: 'dari', group: 'Suara model', digits: 0, value: (r) => b?.votes_n[r.a] ?? null },
		{ id: 'raw', head: 'porsi berbobot', group: 'Suara model', value: (r) => b?.raw[r.a] ?? null, text: (r) => pct(b?.raw[r.a] ?? null) },
		{ id: 'p', head: app.rainBasis === 'equal' ? 'porsi model' : 'peluang', group: 'Gabungan Clout', value: probOf, text: (r) => pct(probOf(r)), tone: () => 'strong' },
		{ id: 'clim', head: 'klimatologi', group: 'Gabungan Clout', title: 'Porsi hujan stasiun pada jam blok itu dalam jendela latih', value: (r) => b?.climatology?.[r.a] ?? null, text: (r) => pct(b?.climatology?.[r.a] ?? null) },
		{ id: 'mm', head: 'jumlah', unit: 'mm', group: 'Gabungan Clout', digits: 2, title: 'Belum diverifikasi: stasiun tidak melaporkan takaran', value: (r) => f?.blocks_3h.precip[r.f] ?? null },
		{ id: 'conf', head: 'keyakinan', unit: 'eksperimental', group: 'Gabungan Clout', digits: 2, value: (r) => f?.blocks_3h.confidence[r.f] ?? null },
		{ id: 'pl', head: 'parameter', group: 'Gabungan Clout', value: (r) => (b?.param_lead[r.a] ? `d${b.param_lead[r.a]}` : null) },
		{ id: 'bm', head: 'hujan', group: 'BMKG', value: (r) => f?.blocks_3h.bmkg_rain[r.f] ?? null, text: (r) => ['tidak', 'ya'][f?.blocks_3h.bmkg_rain[r.f] ?? -1] ?? '–' },
		{ id: 'bd', head: 'cuaca', group: 'BMKG', left: true, value: (r) => f?.blocks_3h.bmkg_desc[r.f] ?? null }
	]);
	const pc = (v: N): N => (v === null ? null : v * 100);
	const dots = $derived([
		...(b?.climatology ? [{ id: 'clim', label: 'Klimatologi', color: '--ink-3', values: blocks.map((r) => pc(b.climatology?.[r.a] ?? null)), width: 1.5, dash: [2, 3] }] : []),
		...(b ? [{ id: 'raw', label: 'Suara mentah', color: '--ink-2', values: blocks.map((r) => pc(b.raw[r.a] ?? null)), mark: 'points' as const, hollow: true }] : []),
		{ id: 'p', label: words.head, color: '--r4', values: blocks.map((r) => pc(probOf(r))), mark: 'points' as const }
	]);

	/* ---------- kisi model ---------- */
	let gridW = $state(600);
	const strip = $derived(c?.rain_strip ?? null);
	const frame = $derived.by(() => {
		const t = strip?.times ?? [];
		const min = t[0] ?? 0;
		const max = (t[t.length - 1] ?? 0) + 10800;
		return { min, max, span: Math.max(1, max - min) };
	});
	const order = (id: string, role: string): number => (role === 'blend' ? -2 : role === 'observation' ? -1 : role === 'official' ? 0 : seriesRank(id));
	const rows = $derived([...(strip?.rows ?? [])].sort((x, y) => order(x.id, x.role) - order(y.id, y.role)));
	const modelRows = $derived(rows.filter((r) => r.role === 'model'));
	const votes = $derived(strip ? rainVotes(modelRows, strip.times.length, strip.threshold_mm) : null);
	const readBlock = $derived(strip && view.hoverT !== null ? strip.times.findIndex((t) => (view.hoverT as number) > t && (view.hoverT as number) <= t + 10800) : -1);
	const cell = (r: (typeof rows)[number], j: number): string => (r.precip[j] !== null && r.precip[j] !== undefined ? num(r.precip[j]) : r.rain[j] === 1 ? 'hujan' : r.rain[j] === 0 ? 'kering' : '–');

	const verdicts = $derived((a?.verification?.evaluation ?? []).flatMap((e) => e.tests.filter((t) => t.metric === 'rain_brier_3h' && t.against === 'climatology').map((t) => ({ lead: e.lead, t }))));

	/* ---------- harian ---------- */
	const day = $derived(a?.daily ?? null);
	interface DayRow {
		i: number;
		/** −1 = Gabungan Clout */
		m: number;
	}
	const dayRows = $derived<DayRow[]>(day ? day.dates.flatMap((_, i) => [-1, ...(a?.model_ids.map((_, m) => m) ?? [])].map((m) => ({ i, m }))) : []);
	const dv = (k: 't_min' | 't_max' | 'precip' | 'ws_mean' | 'ws_max' | 'rh_mean' | 'tcc_mean' | 'dew_mean' | 'heat_max') => (r: DayRow): N => (r.m >= 0 ? (day?.[k][r.m][r.i] ?? null) : k === 't_min' || k === 't_max' || k === 'precip' ? (day?.blend[k][r.i] ?? null) : null);
	const xv = (k: keyof AnalysisExtra['daily'], scale = 1) => (r: DayRow): N => {
		const v = r.m >= 0 ? (a?.extra?.daily[k][r.m]?.[r.i] ?? null) : null;
		return v === null ? null : v / scale;
	};
	const XB = 'Belum diverifikasi';
	const XN = 'Per model, belum diverifikasi';
	const TG = $derived(`Suhu [${verifiedWord()}]`);
	const DAILY = $derived<Array<Col<DayRow>>>([
		{ id: 'date', head: 'Hari', left: true, value: (r) => day?.dates[r.i] ?? '', text: (r) => fmtIsoDate(day?.dates[r.i] ?? '') },
		{ id: 'src', head: 'Sumber', left: true, value: (r) => (r.m < 0 ? 'Gabungan Clout' : d.name(a?.model_ids[r.m] ?? '')), tone: (r) => (r.m < 0 ? 'strong' : undefined) },
		{ id: 'h', head: 'jam terisi', title: 'Jam yang punya suhu, dari 24', value: (r) => (r.m < 0 ? null : (day?.hours[r.m][r.i] ?? null)), text: (r) => (r.m < 0 ? '' : (day?.hours[r.m][r.i] ?? 0) < 24 ? `${day?.hours[r.m][r.i]} jam` : '24'), tone: (r) => (r.m >= 0 && (day?.hours[r.m][r.i] ?? 0) < 24 ? 'strong' : 'dim') },
		{ id: 'tmin', head: 'min', unit: '°C', group: TG, value: dv('t_min') },
		{ id: 'tmax', head: 'maks', unit: '°C', group: TG, value: dv('t_max') },
		{ id: 'mm', head: 'hujan', unit: 'mm', group: XB, value: dv('precip') },
		{ id: 'wsm', head: 'angin rata2', unit: 'km/jam', group: XB, value: dv('ws_mean') },
		{ id: 'wsx', head: 'angin maks', unit: 'km/jam', group: XB, value: dv('ws_max') },
		{ id: 'rh', head: 'RH', unit: '%', group: XB, digits: 0, value: dv('rh_mean') },
		{ id: 'tcc', head: 'awan', unit: '%', group: XB, digits: 0, value: dv('tcc_mean') },
		{ id: 'dew', head: 'titik embun', unit: '°C', group: XB, value: dv('dew_mean') },
		{ id: 'heat', head: 'indeks panas maks', unit: '°C', group: XB, value: dv('heat_max') },
		...(a?.extra
			? ([
					{ id: 'pm', head: 'tekanan', unit: 'hPa', group: XN, title: 'Rata-rata sehari, permukaan laut', value: xv('pmsl_mean') },
					{ id: 'gx', head: 'hembusan maks', unit: 'km/jam', group: XN, value: xv('gust_max') },
					{ id: 'vn', head: 'jarak pandang min', unit: 'km', group: XN, value: xv('vis_min', 1000) },
					{ id: 'cx', head: 'CAPE maks', unit: 'J/kg', group: XN, digits: 0, title: 'Jangan dibandingkan antarmodel', value: xv('cape_max') },
					{ id: 'lc', head: 'awan rendah', unit: '%', group: XN, digits: 0, value: xv('lcc_mean') },
					{ id: 'mc', head: 'menengah', unit: '%', group: XN, digits: 0, value: xv('mcc_mean') },
					{ id: 'hc', head: 'tinggi', unit: '%', group: XN, digits: 0, value: xv('hcc_mean') }
				] satisfies Array<Col<DayRow>>)
			: [])
	]);
	interface Full {
		date: string;
		i: number;
		f: number;
	}
	const full = $derived<Full[]>([...new Set([...(day?.dates ?? []), ...(f?.daily.map((x) => x.date) ?? [])])].sort().map((date) => ({ date, i: day?.dates.indexOf(date) ?? -1, f: f?.daily.findIndex((x) => x.date === date) ?? -1 })));
	const bl = (k: 't_min' | 't_max' | 'precip' | 'rain_prob' | 'confidence' | 'votes_yes' | 'votes_n') => (r: Full): N => day?.blend[k][r.i] ?? null;
	const fd = (k: 't_min' | 't_max' | 'precip' | 'rain_prob' | 'confidence') => (r: Full): N => f?.daily[r.f]?.[k] ?? null;
	const A1 = 'Sehari penuh (00–24)';
	const A2 = 'Bagian hari yang belum lewat';
	const FULL: Array<Col<Full>> = [
		{ id: 'date', head: 'Hari', left: true, value: (r) => r.date, text: (r) => fmtIsoDate(r.date) },
		{ id: 'a1', head: 'min', unit: '°C', group: A1, value: bl('t_min') },
		{ id: 'a2', head: 'maks', unit: '°C', group: A1, value: bl('t_max') },
		{ id: 'a3', head: 'hujan', unit: 'mm', group: A1, value: bl('precip') },
		{ id: 'a4', head: 'peluang', group: A1, value: bl('rain_prob'), text: (r) => pct(bl('rain_prob')(r)), tone: () => 'strong' },
		{ id: 'a5', head: 'suara', group: A1, value: (r) => (r.i < 0 ? null : `${bl('votes_yes')(r)}/${bl('votes_n')(r)}`) },
		{ id: 'a6', head: 'keyakinan', unit: 'eksp.', group: A1, digits: 2, value: bl('confidence') },
		{ id: 'b0', head: 'mulai', group: A2, value: (r) => (f?.daily[r.f] ? fmtClock(f.daily[r.f].from, app.offsetS) : null) },
		{ id: 'b1', head: 'min', unit: '°C', group: A2, value: fd('t_min') },
		{ id: 'b2', head: 'maks', unit: '°C', group: A2, value: fd('t_max') },
		{ id: 'b3', head: 'hujan', unit: 'mm', group: A2, value: fd('precip') },
		{ id: 'b4', head: 'peluang', group: A2, value: fd('rain_prob'), text: (r) => pct(fd('rain_prob')(r)), tone: () => 'strong' },
		{ id: 'b5', head: 'label', unit: 'eksp.', group: A2, left: true, value: (r) => f?.daily[r.f]?.confidence_label ?? null },
		{ id: 'b6', head: 'kalimat', group: A2, left: true, value: (r) => f?.daily[r.f]?.text ?? null }
	];
</script>

<Bagian id="blok" no={6} title="Hujan per blok 3 jam" badge={app.rainBasis === 'equal' ? 'BV' : 'V'} status={st('forecast')} onretry={retry('forecast')} meta={[app.rainBasis === 'equal' ? 'Porsi model yang memprakirakan hujan' : 'Peluang hujan tercatat di stasiun', a && `suara "hujan" = ≥ ${num(a.method.rain_block_mm)} mm per blok`, `${blocks.length} blok`]} skeleton="380px">
	{#if blocks.length > 1}
		<div>
			<SyncChart title="Dari suara model ke {words.name}" unit="%" times={blocks.map((r) => r.t)} series={dots} digits={0} yRange={[0, 100]} height={170} xLabels note="Tiap titik berada di awal bloknya." />
			<Legenda items={[{ id: 'raw', label: 'Suara model berbobot, sebelum kalibrasi', color: '--ink-2', mark: 'ring' }, { id: 'p', label: `${words.head} yang tampil di halaman prakiraan`, color: '--r4', mark: 'dot' }, ...(b?.climatology ? [{ id: 'c', label: 'Klimatologi jam itu', color: '--ink-3', mark: 'dash' as const }] : [])]} />
		</div>
	{/if}
	{#if !b}<Perlu status={st('analysis')} what="Suara model dan klimatologi" onretry={retry('analysis')} />{/if}
	{#if app.rainBasis !== 'equal'}
		<p class="teks">
			{#if verdicts.length === 0}Peluang 3 jam belum bisa diuji terhadap klimatologi per jam: hari ujinya belum cukup.{:else}{verdicts.some((v) => v.t.verdict !== 'better') ? 'Peluang 3 jam belum terbukti lebih baik daripada klimatologi per jam di semua jarak prakiraan' : 'Hasil uji peluang 3 jam terhadap klimatologi per jam'}: {#each verdicts as v, i (v.lead)}{i ? '; ' : ''}{v.lead === 'd1' ? 'sehari' : 'dua hari'} sebelumnya {VERDICT_LABEL[v.t.verdict]} ({v.t.n_days} hari uji{a?.verification?.basis === 'borrowed' ? `, stasiun ${a.verification.measured_at.station_name}` : ''}){/each}.{/if}
			Rinciannya di <a href="#uji">bagian 12</a>.
		</p>
	{/if}
	<DataTable title="Suara, kalibrasi, dan BMKG per blok" file="hujan-3-jam" cols={COLS} rows={blocks} max={360} />
	{#if strip && strip.times.length}
		<div style:--ax-l="{AXIS_L}px" style:--ax-r="{AXIS_R}px" bind:clientWidth={gridW}>
			<h3>Hujan menurut tiap sumber <small>{fmtDayClock(frame.min, app.offsetS)} – {fmtDayClock(frame.max, app.offsetS)} WIB</small></h3>
			<RainGrid {strip} {rows} prob={null} basis={app.rainBasis} {votes} marks={{ frame, nowAt: app.now, hoverT: view.hoverT, lockT: app.cursorT, thin: [] }} trackPx={gridW - AXIS_L - AXIS_R} {readBlock} focusId={null} primary />
		</div>
		<DataTable
			title="Takaran per sumber per blok, mm (belum diverifikasi)"
			file="hujan-3-jam-per-sumber"
			fold
			rows={strip.times.map((t, j) => ({ t, j }))}
			cols={[timeCol<{ t: number; j: number }>((r) => r.t, 'Awal blok'), ...rows.map((r) => ({ id: r.id, head: r.role === 'observation' ? 'Stasiun' : sourceLook(r.id, r.label).short, title: r.label, color: r.role === 'model' || r.role === 'official' ? sourceLook(r.id, r.label).color : undefined, value: (x: { j: number }) => r.precip[x.j] ?? (r.rain[x.j] === null ? null : r.rain[x.j] ? 'hujan' : 'kering'), text: (x: { j: number }) => cell(r, x.j) }))]}
		/>
	{:else}
		<Perlu status={st('compare')} what="Kisi hujan per model" onretry={retry('compare')} />
	{/if}
</Bagian>

<Bagian id="harian" no={7} title="Angka harian per model" status={st('analysis')} onretry={retry('analysis')} meta={['Hari 00.00–24.00 WIB', a && `butuh ≥ ${a.method.min_hours_day} jam per hari`, `Suhu dan ada/tidaknya hujan: ${verifiedWord()}; lainnya belum diverifikasi`]} skeleton="380px">
	{#if day}
		<DataTable title="Gabungan Clout: sehari penuh dan sisa hari" file="harian-gabungan" cols={FULL} rows={full} note="Dua cakupan yang berbeda: angka sehari penuh memuat jam yang sudah lewat, sedangkan sisa hari hanya jam yang belum. Untuk hari ini keduanya memang tidak sama." />
		<DataTable title="Tiap model per hari" file="harian-per-model" cols={DAILY} rows={dayRows} max={460} note="Gabungan Clout hanya punya suhu dan hujan pada tabel ini. Hari dengan jam yang tidak lengkap ditandai dengan jumlah jamnya. {a?.extra ? CAPE_NOTE : NO_EXTRA}" />
	{/if}
</Bagian>
