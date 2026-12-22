<!-- Bagian 4 dan 5: grafik bertumpuk per variabel dan tabel jam per jam. -->
<script lang="ts">
	import type { CompareSeries, ExtraVar, HourlyStat, HourlyStatKey, N } from '../../api/types';
	import { rainProb, VALIDATION } from '../../copy';
	import { app } from '../../state/app.svelte';
	import { leadBoundary } from '../../util/analysis';
	import { AXIS_L, AXIS_R } from '../../util/axis';
	import { num, pct } from '../../util/format';
	import { windOffsets } from '../../util/series';
	import { compass, fmtDayClock } from '../../util/time';
	import type { ChartSeries } from '../LineChart.svelte';
	import WindStrip from '../WindStrip.svelte';
	import Bagian from './Bagian.svelte';
	import { sourceLook, type Col } from './cols';
	import { align, CAPE_NOTE, d, extraBadge, NO_EXTRA, retry, st, timeCol, verifiedWord } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Legenda from './Legenda.svelte';
	import Perlu from './Perlu.svelte';
	import SyncChart from './SyncChart.svelte';
	import { view } from './view.svelte';

	type Field = 't' | 'rh' | 'precip' | 'ws' | 'wd' | 'tcc';
	const c = $derived(d.c);
	const a = $derived(d.a);
	const f = $derived(d.f);
	const times = $derived(c?.times ?? []);
	const words = $derived(rainProb(app.rainBasis));
	const models = $derived(c?.series.filter((s) => s.role === 'model') ?? []);
	const blend = $derived(c?.series.find((s) => s.role === 'blend') ?? null);
	const bmkg = $derived(c?.series.find((s) => s.role === 'official') ?? null);
	const obs = $derived(c?.series.find((s) => s.role === 'observation') ?? null);
	const boundary = $derived(a ? leadBoundary(a.hourly.times, a.hourly.param_lead) : null);

	let hidden = $state<string[]>([]);
	let tMode = $state<'raw' | 'corrected' | 'spread'>('raw');
	const on = (id: string): boolean => !hidden.includes(id);
	const toggle = (id: string) => (hidden = on(id) ? [...hidden, id] : hidden.filter((x) => x !== id));

	const line = (s: CompareSeries, values: N[], width = 1.25): ChartSeries => {
		const k = sourceLook(s.id, s.label);
		return { id: s.id, label: k.short, color: k.color, values, width };
	};
	function series(field: Exclude<Field, 'wd'>, opts: { raw?: N[][] | null } = {}): ChartSeries[] {
		const out: ChartSeries[] = models.filter((m) => on(m.id)).map((m) => {
			const k = a?.model_ids.indexOf(m.id) ?? -1;
			return line(m, opts.raw && a ? (k >= 0 ? align(a.hourly.times, opts.raw[k], times) : times.map(() => null)) : m[field]);
		});
		if (blend && on('blend')) out.push({ id: 'blend', label: 'Gabungan', color: '--ink', values: blend[field], width: 2.5, mark: field === 'precip' ? 'bars' : 'line', alpha: field === 'precip' ? 0.45 : 1 });
		if (bmkg && on(bmkg.id) && bmkg[field].some((v) => v !== null)) out.push({ id: bmkg.id, label: 'BMKG', color: '--s7', values: bmkg[field], mark: 'points' });
		if (obs && on('obs') && obs[field].some((v) => v !== null)) out.push({ id: 'obs', label: 'Stasiun', color: '--ink', values: obs[field], mark: 'points', hollow: true });
		return field === 'precip' ? out.sort((x, y) => (x.mark === 'bars' ? -1 : y.mark === 'bars' ? 1 : 0)) : out;
	}
	function band(key: HourlyStatKey) {
		const s = a?.hourly.stats[key];
		return s && a ? { lo: align(a.hourly.times, s.min, times), hi: align(a.hourly.times, s.max, times) } : null;
	}
	const derivedSeries = (m: N[][]): ChartSeries[] => (a ? a.model_ids.filter(on).map((id) => {
		const k = sourceLook(id, d.name(id));
		return { id, label: k.short, color: k.color, values: align(a.hourly.times, m[a.model_ids.indexOf(id)], times), width: 1.25 };
	}) : []);
	/* ---------- variabel tambahan: tanpa gabungan, jadi hanya model dan stasiun ---------- */
	const x = $derived(a?.extra ?? null);
	const km = (v: N[]): N[] => v.map((m) => (m === null ? null : m / 1000));
	const same = (v: N[]): N[] => v;
	function extraSeries(key: ExtraVar, own?: 'qnh' | 'gust' | 'vis'): ChartSeries[] {
		if (!x) return [];
		const conv = key === 'vis' ? km : same;
		const out = derivedSeries(x.hourly[key].map(conv)).filter((s) => s.values.some((v) => v !== null));
		const stn = own && on('obs') && a?.station && x.station ? align(a.station.recent.times, conv(x.station.recent[own]), times) : [];
		if (stn.some((v) => v !== null)) out.push({ id: 'obs', label: 'Stasiun', color: '--ink', values: stn, mark: 'points', hollow: true });
		return out;
	}
	function extraBand(key: Exclude<ExtraVar, 'cape'>) {
		const s = x?.hourly.stats[key];
		const conv = key === 'vis' ? km : same;
		return s && a ? { lo: align(a.hourly.times, conv(s.min), times), hi: align(a.hourly.times, conv(s.max), times) } : null;
	}
	const gustSeen = $derived(x?.station?.recent.gust.some((v) => v !== null) ?? false);
	const without = (key: ExtraVar): string => (x && a ? a.model_ids.filter((_, k) => x.hourly[key][k].every((v) => v === null)).map((id) => sourceLook(id, d.name(id)).short).join(', ') : '');
	const lacking = (key: ExtraVar): string => (without(key) ? `Tidak disediakan ${without(key)}. ` : '');

	/** gabungan ± sebaran berbobot sesudah koreksi bias; hanya ada untuk jam yang belum lewat */
	const spreadBand = $derived.by(() => {
		if (!f) return null;
		const h = f.hourly;
		const lo = h.t.map((v, i) => (v === null || h.t_spread[i] === null ? null : v - (h.t_spread[i] as number)));
		const hi = h.t.map((v, i) => (v === null || h.t_spread[i] === null ? null : v + (h.t_spread[i] as number)));
		return { lo: align(h.times, lo, times), hi: align(h.times, hi, times) };
	});
	const tSeries = $derived.by(() => {
		const s = series('t', { raw: tMode === 'corrected' ? (a?.hourly.t_corrected ?? null) : null });
		if (a && tMode === 'raw') s.unshift({ id: 'median', label: 'Median model', color: '--ink-3', values: align(a.hourly.times, a.hourly.stats.t.median, times), width: 1.5, dash: [4, 3] });
		return s;
	});
	const fSeries = (id: string, label: string, v: N[] | undefined): ChartSeries[] => (f && v ? [{ id, label, color: '--ink', values: align(f.hourly.times, v, times), width: 2 }] : []);
	const probSeries = $derived(f ? [{ id: 'p', label: words.head, color: '--r4', values: align(f.hourly.times, f.hourly.rain_prob, times).map((v) => (v === null ? null : v * 100)), width: 2, stepped: true }] : []);

	const legend = $derived([
		...models.map((m) => ({ id: m.id, label: sourceLook(m.id, m.label).short, color: sourceLook(m.id, m.label).color, title: m.label })),
		...(blend ? [{ id: 'blend', label: 'Gabungan Clout', color: '--ink', title: blend.label }] : []),
		...(bmkg ? [{ id: bmkg.id, label: 'BMKG', color: '--s7', title: bmkg.label }] : []),
		...(obs ? [{ id: 'obs', label: 'Stasiun', color: '--ink', title: obs.label }] : [])
	]);

	/* ---------- arah angin ---------- */
	const frame = $derived({ min: times[0] ?? 0, max: times[times.length - 1] ?? 1, span: Math.max(1, (times[times.length - 1] ?? 1) - (times[0] ?? 0)) });
	const marks = $derived({ frame, nowAt: times.length ? times[app.nowIndexOn(times)] : null, hoverT: view.hoverT, lockT: app.cursorT, thin: [] });
	const windRows = $derived(
		(c?.series ?? []).filter((s) => on(s.id)).map((s) => ({
			id: s.id,
			role: s.role,
			short: sourceLook(s.id, s.label).short === 'Gabungan' ? 'Gabungan' : s.role === 'observation' ? 'Stasiun' : sourceLook(s.id, s.label).short,
			label: s.label,
			marks: times.flatMap((_, i) => {
				if (i % 3 !== 0) return [];
				const k = windOffsets(s.role, 3).map((o) => i + o).find((j) => (s.wd[j] ?? null) !== null);
				return k === undefined ? [] : [{ t: times[k], d: s.wd[k] as number, v: s.ws[k] }];
			})
		}))
	);

	/* ---------- tabel ---------- */
	let past = $state(false);
	interface Hour {
		t: number;
		/** indeks pada sumbu perbandingan, analisis, dan prakiraan */
		c: number;
		a: number;
		f: number;
	}
	const now = $derived(times.length ? times[app.nowIndexOn(times)] : 0);
	const allHours = $derived.by<Hour[]>(() => {
		const ax = new Map((a?.hourly.times ?? []).map((t, i) => [t, i]));
		const fx = new Map((f?.hourly.times ?? []).map((t, i) => [t, i]));
		return times.map((t, i) => ({ t, c: i, a: ax.get(t) ?? -1, f: fx.get(t) ?? -1 }));
	});
	const hours = $derived(past ? allHours : allHours.filter((h) => h.t >= now));
	const readT = $derived(view.hoverT ?? app.cursorT ?? now);
	const stat = (k: HourlyStatKey, m: 'min' | 'max' | 'median' | 'mean' | 'sd' | 'n') => (h: Hour): N => a?.hourly.stats[k][m][h.a] ?? null;
	const fv = (k: 't' | 'rh' | 'precip' | 'ws' | 'wd' | 'tcc') => (h: Hour): N => f?.hourly[k][h.f] ?? blend?.[k][h.c] ?? null;
	const T = $derived(`Suhu, °C [${verifiedWord()}]`);
	const R = $derived(`Hujan [ada/tidaknya ${verifiedWord()}]`);
	const X = 'Kelembapan, angin, awan, turunan [belum diverifikasi]';
	const XG = 'Tekanan, hembusan, jarak pandang, awan per lapisan [belum diverifikasi]';
	const XM = 'Rata-rata antarmodel, nilai mentah';
	const xs = (k: Exclude<ExtraVar, 'cape'>, m: keyof HourlyStat = 'mean') => (h: Hour): N => x?.hourly.stats[k][m][h.a] ?? null;
	const EXTRA_COLS = $derived<Array<Col<Hour>>>(
		x
			? [
					{ id: 'pmsl', head: 'tekanan', unit: 'hPa', group: XG, title: `${XM}, permukaan laut`, value: xs('pmsl') },
					{ id: 'gust', head: 'hembusan', unit: 'km/jam', group: XG, title: `${XM}; tertinggi selama jam itu`, value: xs('gust') },
					{ id: 'vis', head: 'jarak pandang', unit: 'km', group: XG, title: `${XM}, dari sebagian model saja`, value: (h) => (xs('vis')(h) === null ? null : (xs('vis')(h) as number) / 1000) },
					{ id: 'lcc', head: 'awan rendah', unit: '%', group: XG, title: `${XM}; sampai 3 km`, value: xs('lcc'), digits: 0 },
					{ id: 'mcc', head: 'menengah', unit: '%', group: XG, title: `${XM}; 3–8 km`, value: xs('mcc'), digits: 0 },
					{ id: 'hcc', head: 'tinggi', unit: '%', group: XG, title: `${XM}; di atas 8 km`, value: xs('hcc'), digits: 0 }
				]
			: []
	);
	const HOURLY = $derived<Array<Col<Hour>>>([
		timeCol((h) => h.t),
		{ id: 't', head: 'Gabungan', group: T, value: fv('t'), tone: () => 'strong' },
		{ id: 'sp', head: '± sebaran', group: T, title: 'Sebaran antarmodel berbobot sesudah koreksi bias', value: (h) => f?.hourly.t_spread[h.f] ?? null, digits: 2 },
		{ id: 'tmin', head: 'min', group: T, value: stat('t', 'min') },
		{ id: 'tmed', head: 'median', group: T, value: stat('t', 'median') },
		{ id: 'tmax', head: 'maks', group: T, value: stat('t', 'max') },
		{ id: 'tmean', head: 'rata2', group: T, value: stat('t', 'mean') },
		{ id: 'tsd', head: 'SD', group: T, value: stat('t', 'sd'), digits: 2 },
		{ id: 'n', head: 'n model', group: T, value: (h) => a?.hourly.stats.t.n[h.a] ?? f?.hourly.n_models[h.f] ?? null, digits: 0 },
		{ id: 'mm', head: 'mm', group: R, value: fv('precip'), digits: 2 },
		{ id: 'p', head: app.rainBasis === 'equal' ? 'porsi model' : 'peluang', group: R, value: (h) => f?.hourly.rain_prob[h.f] ?? null, text: (h) => pct(f?.hourly.rain_prob[h.f] ?? null), tone: () => 'strong' },
		{ id: 'dew', head: 'titik embun', unit: '°C', group: X, title: 'Rata-rata antarmodel', value: stat('dew', 'mean') },
		{ id: 'heat', head: 'indeks panas', unit: '°C', group: X, title: 'Rata-rata antarmodel', value: stat('heat', 'mean') },
		{ id: 'rh', head: 'RH', unit: '%', group: X, value: fv('rh'), digits: 0 },
		{ id: 'ws', head: 'angin', unit: 'km/jam', group: X, value: fv('ws') },
		{ id: 'wd', head: 'dari', unit: '°', group: X, value: fv('wd'), text: (h) => (fv('wd')(h) === null ? '–' : `${num(fv('wd')(h), 0)} ${compass(fv('wd')(h))}`) },
		{ id: 'agr', head: 'sepakat arah', unit: '0–1', group: X, value: (h) => a?.hourly.wind.dir_agreement[h.a] ?? null, digits: 2 },
		{ id: 'tcc', head: 'awan', unit: '%', group: X, value: fv('tcc'), digits: 0 },
		...EXTRA_COLS,
		{ id: 'conf', head: 'keyakinan', group: 'Eksperimental', value: (h) => f?.hourly.confidence[h.f] ?? null, digits: 2 },
		{ id: 'pl', head: 'parameter', group: 'Eksperimental', title: 'Parameter gabungan yang dipakai jam itu', value: (h) => (a?.hourly.param_lead[h.a] ? `d${a.hourly.param_lead[h.a]}` : null) }
	]);

	type Pick = Field | 't_corrected' | 'dew' | 'heat' | ExtraVar;
	const PICKS: Array<{ id: Pick; label: string; unit: string; digits: 0 | 1 | 2; ok: boolean }> = [
		{ id: 't', label: 'Suhu', unit: '°C', digits: 1, ok: true },
		{ id: 't_corrected', label: 'Suhu sesudah koreksi bias', unit: '°C', digits: 1, ok: true },
		{ id: 'precip', label: 'Hujan', unit: 'mm', digits: 1, ok: false },
		{ id: 'rh', label: 'Kelembapan', unit: '%', digits: 0, ok: false },
		{ id: 'dew', label: 'Titik embun', unit: '°C', digits: 1, ok: false },
		{ id: 'heat', label: 'Indeks panas', unit: '°C', digits: 1, ok: false },
		{ id: 'ws', label: 'Kecepatan angin', unit: 'km/jam', digits: 1, ok: false },
		{ id: 'wd', label: 'Arah asal angin', unit: '°', digits: 0, ok: false },
		{ id: 'tcc', label: 'Tutupan awan', unit: '%', digits: 0, ok: false },
		{ id: 'pmsl', label: 'Tekanan permukaan laut', unit: 'hPa', digits: 1, ok: false },
		{ id: 'gust', label: 'Hembusan angin', unit: 'km/jam', digits: 1, ok: false },
		{ id: 'vis', label: 'Jarak pandang', unit: 'km', digits: 1, ok: false },
		{ id: 'cape', label: 'CAPE', unit: 'J/kg', digits: 0, ok: false },
		{ id: 'lcc', label: 'Awan rendah', unit: '%', digits: 0, ok: false },
		{ id: 'mcc', label: 'Awan menengah', unit: '%', digits: 0, ok: false },
		{ id: 'hcc', label: 'Awan tinggi', unit: '%', digits: 0, ok: false }
	];
	const EXTRA_IDS: readonly string[] = ['pmsl', 'gust', 'vis', 'cape', 'lcc', 'mcc', 'hcc'];
	const isExtra = (id: Pick): id is ExtraVar => EXTRA_IDS.includes(id);
	let pickId = $state<Pick>('t');
	const pick = $derived(PICKS.find((p) => p.id === pickId) ?? PICKS[0]);
	const PER_MODEL = $derived.by<Array<Col<Hour>>>(() => {
		const id = pick.id;
		const col = (s: CompareSeries, value: (h: Hour) => N): Col<Hour> => ({ id: s.id, head: s.role === 'observation' ? 'Stasiun' : sourceLook(s.id, s.label).short, title: s.label, color: s.role === 'model' || s.role === 'official' ? sourceLook(s.id, s.label).color : undefined, digits: pick.digits, value, tone: s.role === 'blend' ? () => 'strong' : undefined });
		if (id === 't_corrected' || id === 'dew' || id === 'heat') {
			const m = a?.hourly[id] ?? null;
			return [timeCol((h) => h.t), ...models.map((s) => col(s, (h) => m?.[a?.model_ids.indexOf(s.id) ?? -1]?.[h.a] ?? null))];
		}
		if (isExtra(id)) {
			const scale = id === 'vis' ? 1000 : 1;
			const m = x?.hourly[id];
			const own = id === 'pmsl' ? 'qnh' : id === 'gust' || id === 'vis' ? id : null;
			const stn = own && a?.station && x?.station ? align(a.station.recent.times, x.station.recent[own], times) : null;
			const div = (v: N | undefined): N => (v === null || v === undefined ? null : v / scale);
			return [
				timeCol((h) => h.t),
				...models.map((s) => col(s, (h) => div(m?.[a?.model_ids.indexOf(s.id) ?? -1]?.[h.a]))),
				...(stn && obs ? [col(obs, (h) => div(stn[h.c]))] : [])
			];
		}
		return [timeCol((h) => h.t), ...(c?.series ?? []).map((s) => col(s, (h) => s[id][h.c]))];
	});
</script>

<Bagian
	id="meteogram"
	no={4}
	title="Meteogram per variabel"
	status={st('compare')}
	onretry={retry('compare')}
	meta={['24 jam lalu sampai 72 jam ke depan, tiap jam, WIB', `${models.length} model cuaca${a ? `, ${Math.max(0, ...a.hourly.stats.t.n)} ikut gabungan` : ''}`, 'Sumber: Open-Meteo, BMKG, METAR lewat IEM']}
	skeleton="900px"
>
	{#if c && times.length}
		<ul class="pilih" aria-label="Sumber yang digambar. Tekan untuk menyembunyikan atau menampilkan.">
			{#each legend as l (l.id)}<li><button class="lg" aria-pressed={on(l.id)} title={l.title} onclick={() => toggle(l.id)}><i style:background="var({l.color})" class={{ ring: l.id === 'obs', thick: l.id === 'blend', dot: l.id === 'bmkg' }}></i>{l.label}</button></li>{/each}
			<li class="pita"><i></i>Pita = terendah–tertinggi antarmodel</li>
		</ul>
		<div class="tumpuk">
			<SyncChart title="Suhu" unit="°C" badge="V" {times} series={tSeries} band={tMode === 'spread' ? spreadBand : tMode === 'raw' ? band('t') : null} height={190} {boundary} xLabels>
				{#snippet aside()}
					<span class="seg" role="group" aria-label="Cara menampilkan suhu">
						<button aria-pressed={tMode === 'raw'} onclick={() => (tMode = 'raw')}>nilai mentah</button>
						<button aria-pressed={tMode === 'corrected'} disabled={!a?.hourly.t_corrected} title={a && !a.hourly.t_corrected ? `Koreksi bias tidak dipakai di ${d.here}` : undefined} onclick={() => (tMode = 'corrected')}>sesudah koreksi bias</button>
						<button aria-pressed={tMode === 'spread'} disabled={!f} onclick={() => (tMode = 'spread')}>gabungan ± sebaran</button>
					</span>
				{/snippet}
			</SyncChart>
			{#if a}
				<SyncChart title="Titik embun" unit="°C" badge="BV" {times} series={derivedSeries(a.hourly.dew)} band={band('dew')} {boundary} />
				<SyncChart title="Indeks panas" unit="°C" badge="BV" {times} series={derivedSeries(a.hourly.heat)} band={band('heat')} {boundary} />
			{:else}
				<Perlu status={st('analysis')} what="Titik embun, indeks panas, dan pita antarmodel" onretry={retry('analysis')} />
			{/if}
			<SyncChart title="Kelembapan" unit="%" badge="BV" {times} series={series('rh')} band={band('rh')} digits={0} {boundary} />
			<SyncChart title="Hujan per jam" unit="mm" badge="BV" {times} series={series('precip')} band={band('precip')} zeroBased height={140} {boundary} note="Yang diverifikasi hanya ada atau tidaknya hujan; takarannya tidak pernah diukur stasiun. ECMWF AIFS memberi hujan per 6 jam yang diratakan ke tiap jam." />
			{#if f}
				<SyncChart title={words.head} unit="%" badge={app.rainBasis === 'equal' ? 'BV' : 'V'} {times} series={probSeries} digits={0} yRange={[0, 100]} {boundary} note="{app.rainBasis === 'equal' ? 'Porsi model yang memprakirakan hujan.' : 'Peluang hujan tercatat di stasiun.'} {app.rainBasis === 'equal' ? '' : VALIDATION.blocksHigh}" />
			{/if}
			<SyncChart title="Kecepatan angin" unit="km/jam" badge="BV" {times} series={series('ws')} band={band('ws')} zeroBased {boundary} />
			<div class="arah" style:--ax-l="{AXIS_L}px" style:--ax-r="{AXIS_R}px">
				<h3>Arah angin <small>panah ke arah tujuan, tiap 3 jam · belum diverifikasi</small></h3>
				<WindStrip rows={windRows} {marks} focusId={null} primary={false} />
			</div>
			<SyncChart title="Tutupan awan" unit="%" badge="BV" {times} series={series('tcc')} band={band('tcc')} digits={0} yRange={[0, 100]} {boundary} />
			{#if x}
				<SyncChart title="Awan rendah" unit="%" badge="BV" {times} series={extraSeries('lcc')} band={extraBand('lcc')} digits={0} yRange={[0, 100]} {boundary} note="Sampai 3 km di atas permukaan." />
				<SyncChart title="Awan menengah" unit="%" badge="BV" {times} series={extraSeries('mcc')} band={extraBand('mcc')} digits={0} yRange={[0, 100]} {boundary} note="Antara 3 dan 8 km." />
				<SyncChart title="Awan tinggi" unit="%" badge="BV" {times} series={extraSeries('hcc')} band={extraBand('hcc')} digits={0} yRange={[0, 100]} {boundary} note="Di atas 8 km." />
				<SyncChart title="Tekanan permukaan laut" unit="hPa" badge={extraBadge('pmsl')} {times} series={extraSeries('pmsl', 'qnh')} band={extraBand('pmsl')} {boundary} note={a?.station ? 'Titik stasiun = QNH, dibulatkan ke bawah ke 1 hPa.' : undefined} />
				<SyncChart title="Hembusan angin" unit="km/jam" badge="BV" {times} series={extraSeries('gust', 'gust')} band={extraBand('gust')} zeroBased {boundary} note="{lacking('gust')}Hembusan tertinggi selama jam itu.{a?.station ? ` ${gustSeen ? 'Titik = laporan stasiun yang menyebut hembusan' : 'Stasiun tidak melaporkan hembusan dalam 48 jam terakhir'}; tanpa laporan bukan berarti nol.` : ''}" />
				<SyncChart title="Jarak pandang" unit="km" badge={extraBadge('vis')} {times} series={extraSeries('vis', 'vis')} band={extraBand('vis')} zeroBased {boundary} note="{lacking('vis')}{a?.station ? `Titik stasiun di ${num(x.vis_cap_m / 1000, 0)} km berarti ${num(x.vis_cap_m / 1000, 0)} km atau lebih.` : ''}" />
				<SyncChart title="CAPE per model" unit="J/kg" badge="BV" {times} series={extraSeries('cape')} digits={0} zeroBased {boundary} note="{lacking('cape')}{CAPE_NOTE}" />
			{:else if a}
				<p class="catatan">{NO_EXTRA}</p>
			{/if}
			{#if f?.hourly.confidence.some((v) => v !== null)}
				<SyncChart title="Keyakinan" unit="0–1" badge="E" {times} series={fSeries('conf', 'Keyakinan', f.hourly.confidence)} digits={2} yRange={[0, 1]} levels={a ? [{ v: a.method.confidence.high, label: `tinggi ≥ ${num(a.method.confidence.high, 2)}` }, { v: a.method.confidence.mid, label: `sedang ≥ ${num(a.method.confidence.mid, 2)}` }] : []} {boundary} xLabels />
			{:else if f}
				<p class="catatan">Keyakinan: tidak dihitung di lokasi ini karena tidak ada verifikasi.</p>
			{/if}
		</div>
		<p class="catatan">
			Pita memakai nilai mentah tanpa bobot, jadi Gabungan Clout yang suhunya sudah dikoreksi boleh berada di luarnya.{#if boundary !== null}{' '}Garis titik-titik ({fmtDayClock(boundary, app.offsetS)} WIB): mulai jam itu parameter dua hari sebelumnya yang dipakai.{/if}
			Klik grafik untuk mengunci sebuah jam; angka tiap jam ada di bagian 5.
		</p>
	{/if}
</Bagian>

<Bagian id="jam" no={5} title="Tabel jam per jam" status={st('compare')} onretry={retry('compare')} meta={['Tiap jam, WIB', 'Suhu, hujan, angin, RH, dan awan "Gabungan" dari Gabungan Clout; min–SD dari nilai mentah tiap model']} skeleton="420px">
	{#if c}
		<label class="cek"><input type="checkbox" bind:checked={past} /> Termasuk 24 jam yang sudah lewat</label>
		<DataTable title="Gabungan dan statistik antarmodel" file="jam-per-jam" cols={HOURLY} rows={hours} rowTime={(h) => h.t} {readT} max={420} note={!a ? 'Statistik antarmodel menunggu rincian analisis.' : undefined} />
		<div>
			<label class="cek">Per model:
				<select bind:value={pickId}>{#each PICKS as p (p.id)}<option value={p.id} disabled={(p.id === 't_corrected' && !a?.hourly.t_corrected) || (isExtra(p.id) && !x)}>{p.label} ({p.unit})</option>{/each}</select>
			</label>
			<DataTable title="{pick.label} per sumber, {pick.unit}" file="per-model-{pick.id}" badge={pick.ok ? 'V' : pick.id === 'pmsl' || pick.id === 'vis' ? extraBadge(pick.id) : 'BV'} cols={PER_MODEL} rows={hours} rowTime={(h) => h.t} {readT} max={420} note={pick.id === 'cape' ? CAPE_NOTE : isExtra(pick.id) && lacking(pick.id) ? `${lacking(pick.id)}Tidak ada nilai gabungannya.` : undefined} />
		</div>
	{/if}
</Bagian>

<style>
	.tumpuk {
		display: grid;
		gap: 8px;
	}
	.pilih {
		position: sticky;
		top: 0;
		z-index: 4;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 4px;
		margin: 0;
		padding: 4px 0;
		list-style: none;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		font-size: 12px;
	}
	.lg {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		min-height: 24px;
		padding: 0 7px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
		cursor: pointer;
	}
	.lg[aria-pressed='false'] {
		color: var(--ink-2);
		text-decoration: line-through;
		border-style: dashed;
	}
	.lg i {
		width: 12px;
		height: 3px;
	}
	.lg i.thick {
		height: 5px;
	}
	.lg i.dot,
	.lg i.ring {
		width: 8px;
		height: 8px;
		border-radius: 50%;
	}
	.lg i.ring {
		border: 2px solid var(--ink);
		background: var(--surface) !important;
	}
	.pita {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		margin-left: 8px;
		color: var(--ink-2);
	}
	.pita i {
		width: 14px;
		height: 10px;
		background: var(--ink-2);
		opacity: 0.25;
	}
	.seg {
		display: inline-flex;
		margin-left: auto;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		overflow: hidden;
	}
	.seg button {
		padding: 1px 8px;
		border: 0;
		border-left: 1px solid var(--line-strong);
		background: var(--surface);
		font-size: 11.5px;
		cursor: pointer;
	}
	.seg button:first-child {
		border-left: 0;
	}
	.seg button[aria-pressed='true'] {
		background: var(--nila);
		color: var(--nila-ink);
	}
	.seg button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	/* lebar bacaan angka di kanan grafik dikosongkan, supaya sumbu waktunya sejajar */
	.arah {
		padding-right: 260px;
	}
	.cek {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12.5px;
	}
	select {
		padding: 2px 6px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
	}
</style>
