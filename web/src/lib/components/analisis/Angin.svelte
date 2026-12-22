<!-- Bagian 8 dan 9: vektor dan mawar angin, lalu perubahan prakiraan menurut jaraknya. -->
<script lang="ts">
	import type { Lead, N } from '../../api/types';
	import { app } from '../../state/app.svelte';
	import { LEAD_LABEL } from '../../util/analysis';
	import { num, pct } from '../../util/format';
	import { compass, fmtIsoDate, fmtStamp } from '../../util/time';
	import type { ChartSeries } from '../LineChart.svelte';
	import Bagian from './Bagian.svelte';
	import { sourceCols, sourceLook, type Col } from './cols';
	import { align, d, retry, st, timeCol } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Legenda from './Legenda.svelte';
	import Mawar from './Mawar.svelte';
	import SyncChart from './SyncChart.svelte';
	import { view } from './view.svelte';

	const a = $derived(d.a);
	const w = $derived(a?.hourly.wind ?? null);
	const off = $derived(app.offsetS);
	const span = (from: number, to: number): string => `${fmtStamp(from, off)} – ${fmtStamp(to, off)}`;
	const readT = $derived(view.hoverT ?? app.cursorT);

	interface W {
		t: number;
		i: number;
	}
	const WIND: Array<Col<W>> = [
		timeCol((r) => r.t),
		{ id: 'u', head: 'u (ke timur)', unit: 'km/jam', value: (r) => w?.u[r.i] ?? null },
		{ id: 'v', head: 'v (ke utara)', unit: 'km/jam', value: (r) => w?.v[r.i] ?? null },
		{ id: 's', head: 'laju vektor', unit: 'km/jam', value: (r) => w?.speed[r.i] ?? null },
		{ id: 'd', head: 'dari', unit: '°', value: (r) => w?.dir[r.i] ?? null, text: (r) => (w?.dir[r.i] == null ? '–' : `${num(w.dir[r.i], 0)} ${compass(w.dir[r.i])}`) },
		{ id: 'a', head: 'kesepakatan arah', unit: '0–1', digits: 2, value: (r) => w?.dir_agreement[r.i] ?? null },
		{ id: 'm', head: 'rata-rata laju model', unit: 'km/jam', value: (r) => a?.hourly.stats.ws.mean[r.i] ?? null },
		{ id: 'n', head: 'n model', digits: 0, value: (r) => a?.hourly.stats.ws.n[r.i] ?? null }
	];

	/* ---------- perubahan prakiraan ---------- */
	const SHORT: Record<Lead, string> = { d0: 'Hari sama', d1: '1 hari sblm', d2: '2 hari sblm' };
	const LOOK: Record<Lead, { color: string; dash?: number[]; width: number }> = { d0: { color: '--ink', width: 2 }, d1: { color: '--s1', width: 1.75 }, d2: { color: '--s2', dash: [5, 3], width: 1.75 } };
	const pub = $derived(a?.published ?? null);
	const obs = $derived(d.c?.series.find((s) => s.role === 'observation') ?? null);
	function published(key: 't' | 'precip' | 'rain_prob', obsKey: 't' | null): ChartSeries[] {
		if (!pub || !a) return [];
		const k = key === 'rain_prob' ? 100 : 1;
		const out: ChartSeries[] = pub.leads.map((l, i) => ({ id: l, label: SHORT[l], ...LOOK[l], values: (pub.hourly[key][i] ?? []).map((v) => (v === null ? null : v * k)), stepped: key !== 't' }));
		if (obsKey && obs && d.c) out.push({ id: 'obs', label: 'Stasiun', color: '--ink', values: align(d.c.times, obs[obsKey], a.hourly.times), mark: 'points', hollow: true });
		return out;
	}
	const obsRain = $derived(obs && d.c && a ? align(d.c.times, obs.rain, a.hourly.times) : null);
	const probSeries = $derived.by(() => {
		const s = published('rain_prob', null);
		if (obsRain) s.push({ id: 'obs', label: 'Tercatat', color: '--ink', values: obsRain.map((v) => (v === null ? null : v * 100)), mark: 'points', hollow: true });
		return s;
	});

	interface Ch {
		id: string;
		k: number;
	}
	const changes = $derived(a?.archive.change ?? []);
	const change = (from: Lead) => changes.find((c) => c.from === from) ?? null;
	const G2 = '2 hari → 1 hari sebelumnya';
	const G1 = '1 hari → hari yang sama';
	const chCols = (from: Lead, group: string): Array<Col<Ch>> => [
		{ id: `${from}t`, head: 'rata2 |ΔT|', unit: '°C', group, digits: 2, value: (r) => change(from)?.t_abs[r.k] ?? null },
		{ id: `${from}n`, head: 'n jam', group, digits: 0, value: (r) => change(from)?.n_hours[r.k] ?? null },
		{ id: `${from}f`, head: 'tebakan hujan berbalik', group, digits: 0, value: (r) => change(from)?.rain_flips[r.k] ?? null },
		{ id: `${from}d`, head: 'dari n hari', group, digits: 0, value: (r) => change(from)?.n_days[r.k] ?? null }
	];
	const CHANGE = $derived<Array<Col<Ch>>>([{ id: 'm', head: 'Model', value: (r) => d.name(r.id) }, ...chCols('d2', G2), ...chCols('d1', G1)]);

	let lead = $state<Lead>('d1');
	let what = $state<'t_min' | 't_max' | 'precip'>('t_max');
	const WHAT = { t_min: 'Suhu terendah, °C', t_max: 'Suhu tertinggi, °C', precip: 'Hujan, mm' } as const;
	const arch = $derived(a?.archive.leads.find((l) => l.lead === lead) ?? null);
	interface A {
		date: string;
		i: number;
	}
	const days = $derived<A[]>([...(a?.archive.dates ?? [])].map((date, i) => ({ date, i })).reverse());
	const stn = $derived(a?.station?.days ?? null);
	const stnAt = (date: string): number => stn?.dates.indexOf(date) ?? -1;
	const ARCH = $derived<Array<Col<A>>>([
		{ id: 'd', head: 'Hari', left: true, value: (r) => r.date, text: (r) => fmtIsoDate(r.date) },
		...sourceCols<A>(a?.model_ids ?? [], d.name, (k, r): N => arch?.[what][k]?.[r.i] ?? null),
		...(stn
			? [
					what === 'precip'
						? { id: 'obs', head: 'Stasiun', unit: 'laporan hujan', digits: 0 as const, title: 'Banyaknya laporan dengan hujan; takarannya tidak dilaporkan', value: (r: A) => stn.rain_reports[stnAt(r.date)] ?? null, tone: () => 'strong' }
						: { id: 'obs', head: 'Stasiun', digits: 0 as const, value: (r: A) => stn[what as 't_min' | 't_max'][stnAt(r.date)] ?? null, tone: () => 'strong' }
				]
			: [])
	]);
</script>

<Bagian id="angin" no={8} title="Angin" badge="BV" status={st('analysis')} onretry={retry('analysis')} meta={['km/jam; arah = asal angin', 'Rata-rata antarmodel tanpa bobot', a && span(a.hourly.times[0], a.hourly.times[a.hourly.times.length - 1])]} skeleton="600px">
	{#if a && w}
		<div>
			<SyncChart title="Komponen angin" unit="km/jam" times={a.hourly.times} series={[{ id: 'u', label: 'u, positif ke timur', color: '--s1', values: w.u, width: 2 }, { id: 'v', label: 'v, positif ke utara', color: '--s2', values: w.v, width: 2 }]} />
			<SyncChart title="Laju vektor rata-rata" unit="km/jam" times={a.hourly.times} series={[{ id: 's', label: 'Laju vektor', color: '--ink', values: w.speed, width: 2 }, { id: 'm', label: 'Rata-rata laju', color: '--ink-3', values: a.hourly.stats.ws.mean, dash: [4, 3], width: 1.5 }]} zeroBased note="Laju vektor lebih kecil daripada rata-rata laju bila arah antarmodel tidak sama." />
			<SyncChart title="Kesepakatan arah antarmodel" unit="0–1" times={a.hourly.times} series={[{ id: 'a', label: 'Kesepakatan', color: '--s3', values: w.dir_agreement, width: 2 }]} digits={2} yRange={[0, 1]} xLabels note="1 = semua model searah, 0 = saling meniadakan. Sepakat bukan berarti tepat." />
		</div>
		<DataTable title="Vektor angin per jam" file="angin-vektor" fold cols={WIND} rows={a.hourly.times.map((t, i) => ({ t, i }))} rowTime={(r) => r.t} {readT} />
		<div class="dua">
			<Mawar rose={w.rose} title="Prakiraan" what="model × jam" period="{span(w.rose.from, w.rose.to)}, belum lewat" file="mawar-prakiraan" />
			{#if a.station}
				<Mawar rose={a.station.rose} title="Stasiun {a.station.name}" what="laporan rutin" period={span(a.station.rose.from, a.station.rose.to)} file="mawar-stasiun" />
			{:else}
				<p class="teks">{a.notes.station}</p>
			{/if}
		</div>
		<p class="catatan">{#if a.station}Kedua mawar memakai periode yang berbeda, jadi bukan perbandingan ketepatan.{' '}{/if}Panjang sektor = porsi dari semua kasus; tiap mawar punya skalanya sendiri.</p>
	{/if}
</Bagian>

<Bagian id="perubahan" no={9} title="Perubahan prakiraan" status={st('analysis')} onretry={retry('analysis')} meta={['Jarak prakiraan: hari yang sama, 1 hari, dan 2 hari sebelumnya', a && `perubahan model dihitung dari ${a.method.window_days} hari terakhir`]} skeleton="600px">
	{#if a && pub}
		<DataTable title="Seberapa jauh tiap model mengubah prakiraannya sendiri" file="perubahan-model" cols={CHANGE} rows={a.model_ids.map((id, k) => ({ id, k }))} note="Berubah bukan berarti salah: tabel ini membandingkan prakiraan dengan prakiraan, bukan dengan pengamatan. Yang disimpan hanya run terakhir per jarak, jadi ini bukan perubahan run demi run." />
		<div>
			<h3>Angka Gabungan Clout yang benar-benar terbit <small>menurut jarak prakiraannya</small></h3>
			<Legenda items={[...pub.leads.map((l) => ({ id: l, label: LEAD_LABEL[l], color: LOOK[l].color, mark: LOOK[l].dash ? ('dash' as const) : ('line' as const) })), ...(obs ? [{ id: 'obs', label: 'Stasiun', color: '--ink', mark: 'ring' as const }] : [])]} />
			<SyncChart title="Suhu" unit="°C" badge="V" times={a.hourly.times} series={published('t', 't')} height={150} />
			<SyncChart title="Hujan per jam" unit="mm" badge="BV" times={a.hourly.times} series={published('precip', null)} zeroBased />
			<SyncChart title={app.rainBasis === 'equal' ? 'Porsi model yang memprakirakan hujan' : 'Peluang hujan tercatat di stasiun'} unit="%" badge={app.rainBasis === 'equal' ? 'BV' : 'V'} times={a.hourly.times} series={probSeries} digits={0} yRange={[0, 100]} xLabels />
		</div>
		<DataTable
			title="Angka harian yang terbit"
			file="terbit-harian"
			rows={pub.daily}
			max={280}
			cols={[
				{ id: 'd', head: 'Hari', left: true, value: (r) => r.date, text: (r) => fmtIsoDate(r.date) },
				{ id: 'l', head: 'Terbit', left: true, value: (r) => r.lead, text: (r) => LEAD_LABEL[r.lead] },
				{ id: 'a', head: 'min', unit: '°C', value: (r) => r.t_min },
				{ id: 'b', head: 'maks', unit: '°C', value: (r) => r.t_max },
				{ id: 'c', head: 'hujan', unit: 'mm', value: (r) => r.precip },
				{ id: 'p', head: 'peluang hujan', value: (r) => r.rain_prob, text: (r) => pct(r.rain_prob) }
			]}
			note="Peluang yang terbit sebelum 23 Des 2026 ditulis –, karena saat itu guntur tanpa hujan masih dihitung hujan."
		/>
		<div>
			<div class="atur">
				<label>Jarak <select bind:value={lead}>{#each a.archive.leads as l (l.lead)}<option value={l.lead}>{LEAD_LABEL[l.lead]}</option>{/each}</select></label>
				<label>Angka <select bind:value={what}>{#each Object.entries(WHAT) as [k, t] (k)}<option value={k}>{t}</option>{/each}</select></label>
			</div>
			<DataTable title="Arsip prakiraan harian: {WHAT[what]}" file="arsip-{lead}-{what}" cols={ARCH} rows={days} max={360} note="{LEAD_LABEL[lead]}, terbaru di atas. Nilai mentah tiap model, tanpa koreksi bias.{stn ? ' Suhu stasiun dibulatkan ke 1 °C oleh pelapornya.' : ''}" />
		</div>
	{/if}
</Bagian>

<style>
	.atur {
		display: flex;
		gap: 14px;
		margin-bottom: 4px;
		font-size: 12.5px;
	}
	select {
		padding: 2px 6px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
	}
</style>
