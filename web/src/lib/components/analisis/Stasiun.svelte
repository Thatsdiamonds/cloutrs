<!-- Bagian 16 dan 17: pola harian stasiun dan riwayat harian. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { AnalysisExtra, AnalysisStation, HistoryDay, N } from '../../api/types';
	import { app } from '../../state/app.svelte';
	import { clockLabel, LEAD_LABEL, metarText, skyMeaning, visText } from '../../util/analysis';
	import { num, pct } from '../../util/format';
	import { compass, fmtIsoDate, fmtStamp } from '../../util/time';
	import { mergeSearch } from '../../util/urlstate';
	import LineChart from '../LineChart.svelte';
	import Bagian from './Bagian.svelte';
	import { sourceLook, type Col } from './cols';
	import { d, NO_EXTRA, retry, st, timeCol } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Harian from './Harian.svelte';
	import Kunci from './Kunci.svelte';
	import Legenda from './Legenda.svelte';
	import XYChart from './XYChart.svelte';

	const a = $derived(d.a);
	const s = $derived(a?.station ?? null);
	const off = $derived(app.offsetS);
	const donor = $derived(a?.verification && a.verification.measured_at.location_id !== a.location_id ? a.verification.measured_at : null);
	const query = $derived(mergeSearch('', app.urlParams));
	/** pindah lokasi tanpa memuat ulang halaman; buka di tab baru tetap berjalan */
	function openDonor(e: MouseEvent, id: string) {
		if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
		e.preventDefault();
		app.setLocation(id);
	}
	const hours = Array.from({ length: 24 }, (_, h) => h);
	const labels = hours.map(clockLabel);
	const NOT_REPORTED = 'Jumlah hujan (mm) tidak dilaporkan stasiun ini.';

	type HourKey = Exclude<keyof AnalysisStation['by_hour'], never>;
	const at = (k: HourKey) => (h: number): N => s?.by_hour[k][h] ?? null;
	const part = (k: 'rain_days' | 'thunder_days') => (h: number): N => {
		const n = s?.by_hour.n_days[h] ?? 0;
		return s && n > 0 ? s.by_hour[k][h] / n : null;
	};
	const x = $derived(a?.extra?.station ?? null);
	const cap = $derived(a?.extra?.vis_cap_m ?? 10_000);
	/** porsi laporan yang jarak pandangnya di bawah batas METAR */
	const hazy = (h: number): N => (x && x.by_hour.vis_n[h] > 0 ? x.by_hour.vis_below[h] / x.by_hour.vis_n[h] : null);
	const toKm = (m: N): N => (m === null ? null : m / 1000);
	const HOUR = $derived<Array<Col<number>>>([
		{ id: 'h', head: 'Jam WIB', title: 'Laporan dari jam itu sampai menit 59', value: clockLabel },
		{ id: 'nr', head: 'n laporan', digits: 0, value: at('n_reports') },
		{ id: 'nd', head: 'n hari', digits: 0, value: at('n_days') },
		{ id: 't', head: 'rata2', group: 'Suhu, °C', value: at('t_mean') },
		{ id: 'lo', head: 'min', group: 'Suhu, °C', digits: 0, value: at('t_min') },
		{ id: 'hi', head: 'maks', group: 'Suhu, °C', digits: 0, value: at('t_max') },
		{ id: 'rh', head: 'RH', unit: '%', digits: 0, value: at('rh_mean') },
		{ id: 'ws', head: 'angin', unit: 'km/jam', value: at('ws_mean') },
		{ id: 'r', head: 'hujan', group: 'Hari dengan laporan', digits: 0, value: at('rain_days') },
		{ id: 'rp', head: 'porsi', group: 'Hari dengan laporan', value: part('rain_days'), text: (h) => pct(part('rain_days')(h)) },
		{ id: 'g', head: 'guntur', group: 'Hari dengan laporan', digits: 0, value: at('thunder_days') },
		{ id: 'gp', head: 'porsi ', group: 'Hari dengan laporan', value: part('thunder_days'), text: (h) => pct(part('thunder_days')(h)) },
		...(x
			? ([
					{ id: 'q', head: 'tekanan', unit: 'hPa', title: 'Rata-rata QNH', value: (h) => x.by_hour.qnh_mean[h] },
					{ id: 'v', head: 'jarak pandang < 10 km', title: 'Porsi laporan', value: hazy, text: (h) => pct(hazy(h)) }
				] satisfies Array<Col<number>>)
			: [])
	]);
	const month = (x: string): string => fmtIsoDate(`${x}-01`, true).replace(/^.*?\d+ /, '');
	type Day = number;
	const dayRows = $derived(s ? s.days.dates.map((_, i) => i).reverse() : []);
	const DAY = $derived<Array<Col<Day>>>(
		s
			? [
					{ id: 'd', head: 'Hari', left: true, value: (i) => s.days.dates[i], text: (i) => fmtIsoDate(s.days.dates[i]) },
					{ id: 'n', head: 'n laporan', digits: 0, value: (i) => s.days.n_reports[i] },
					{ id: 'lo', head: 'min', unit: '°C', digits: 0, value: (i) => s.days.t_min[i] },
					{ id: 'hi', head: 'maks', unit: '°C', digits: 0, value: (i) => s.days.t_max[i] },
					{ id: 'rh', head: 'RH', unit: '%', digits: 0, value: (i) => s.days.rh_mean[i] },
					{ id: 'ws', head: 'angin maks', unit: 'km/jam', value: (i) => s.days.ws_max[i] },
					{ id: 'r', head: 'laporan hujan', digits: 0, value: (i) => s.days.rain_reports[i] },
					{ id: 'g', head: 'laporan guntur', digits: 0, value: (i) => s.days.thunder_reports[i] },
					...(x
						? ([
								{ id: 'q', head: 'tekanan', unit: 'hPa', title: 'Rata-rata QNH', value: (i) => x.days.qnh_mean[i] },
								{ id: 'v', head: 'jarak pandang min', unit: 'km', value: (i) => toKm(x.days.vis_min[i]), text: (i) => visText(x.days.vis_min[i], cap) }
							] satisfies Array<Col<Day>>)
						: [])
				]
			: []
	);
	const recent = $derived(s ? s.recent.times.map((_, i) => i).reverse() : []);
	const RECENT = $derived<Array<Col<number>>>(
		s
			? [
					timeCol((i) => s.recent.times[i], 'Laporan'),
					{ id: 't', head: 'suhu', unit: '°C', digits: 0, value: (i) => s.recent.t[i] },
					{ id: 'rh', head: 'RH', unit: '%', digits: 0, value: (i) => s.recent.rh[i] },
					{ id: 'dw', head: 'titik embun', unit: '°C', value: (i) => s.recent.dew[i] },
					{ id: 'ht', head: 'indeks panas', unit: '°C', value: (i) => s.recent.heat[i] },
					{ id: 'ws', head: 'angin', unit: 'km/jam', value: (i) => s.recent.ws[i] },
					{ id: 'wd', head: 'dari', unit: '°', value: (i) => s.recent.wd[i], text: (i) => (s.recent.wd[i] === null ? '–' : `${num(s.recent.wd[i], 0)} ${compass(s.recent.wd[i])}`) },
					{ id: 'wx', head: 'kode', left: true, value: (i) => s.recent.wx[i] },
					{ id: 'wa', head: 'arti', left: true, value: (i) => (s.recent.wx[i] ? metarText(s.recent.wx[i] as string) : null) },
					{ id: 'r', head: 'hujan', value: (i) => s.recent.rain[i], text: (i) => ['tidak', 'ya'][s.recent.rain[i] ?? -1] ?? '–' },
					...(x
						? ([
								{ id: 'q', head: 'tekanan', unit: 'hPa', digits: 0, value: (i) => x.recent.qnh[i] },
								{ id: 'gu', head: 'hembusan', unit: 'km/jam', title: 'Kosong = tidak dilaporkan, bukan nol', value: (i) => x.recent.gust[i] },
								{ id: 'v', head: 'jarak pandang', unit: 'km', value: (i) => toKm(x.recent.vis[i]), text: (i) => visText(x.recent.vis[i], cap) },
								{ id: 'sk', head: 'awan', left: true, value: (i) => x.recent.sky[i] },
								{ id: 'sm', head: 'arti awan', left: true, value: (i) => (x.recent.sky[i] ? skyMeaning(x.recent.sky[i] as string) : null) },
								{ id: 'cb', head: 'dasar awan terendah', unit: 'm', digits: 0, value: (i) => x.recent.base_m[i] }
							] satisfies Array<Col<number>>)
						: [])
				]
			: []
	);

	/* ---------- galat mentah ---------- */
	const check = $derived(a?.extra?.check ?? null);
	type Check = NonNullable<AnalysisExtra['check']>['rows'][number];
	const lead: Col<Check> = { id: 'l', head: 'jarak', left: true, value: (r) => r.lead, text: (r) => LEAD_LABEL[r.lead] };
	const who: Col<Check> = { id: 's', head: 'Model', left: true, value: (r) => sourceLook(r.id, d.name(r.id)).short };
	const nn: Array<Col<Check>> = [
		{ id: 'nh', head: 'n jam', digits: 0, value: (r) => r.n_hours },
		{ id: 'nd', head: 'n hari', digits: 0, value: (r) => r.n_days }
	];
	const P_CHECK: Array<Col<Check>> = [lead, who, { id: 'b', head: 'bias', unit: 'hPa', digits: 2, title: 'Model dikurangi stasiun', value: (r) => r.bias }, { id: 'm', head: 'MAE', unit: 'hPa', digits: 2, value: (r) => r.mae }, ...nn];
	const V_CHECK: Array<Col<Check>> = [
		lead,
		who,
		{ id: 'b', head: 'bias', unit: 'km', digits: 2, title: 'Model dikurangi stasiun, sesudah model dipotong di 10 km', value: (r) => toKm(r.bias) },
		{ id: 'm', head: 'MAE', unit: 'km', digits: 2, value: (r) => toKm(r.mae) },
		{ id: 'c', head: 'MAE tebakan "selalu ≥ 10 km"', unit: 'km', digits: 2, value: (r) => toKm(r.mae_cap) },
		{ id: 'nb', head: 'n jam < 10 km', digits: 0, value: (r) => r.n_below },
		...nn
	];
	const rowsOf = (name: Check['var']): Check[] => check?.rows.filter((r) => r.var === name) ?? [];

	/* ---------- riwayat ---------- */
	const h = $derived(d.h);
	const OUT = { hit: 'kena', miss: 'terlewat', false_alarm: 'alarm palsu', correct_negative: 'kering benar' } as const;
	const hist = $derived(h ? [...h.days].sort((x, y) => (x.date < y.date ? 1 : -1)) : []);
	const HIST: Array<Col<HistoryDay>> = [
		{ id: 'd', head: 'Hari', left: true, value: (r) => r.date, text: (r) => fmtIsoDate(r.date) },
		{ id: 'lo', head: 'min', group: 'Stasiun, °C', digits: 0, value: (r) => r.t_obs_min },
		{ id: 'hi', head: 'maks', group: 'Stasiun, °C', digits: 0, value: (r) => r.t_obs_max },
		{ id: 'b', head: 'Gabungan', group: 'MAE suhu, °C', digits: 2, value: (r) => r.t_blend_mae },
		{ id: 's', head: 'model terbaik', group: 'MAE suhu, °C', digits: 2, value: (r) => r.t_best_single_mae },
		{ id: 'r', head: 'tercatat', group: 'Hujan', value: (r) => r.rain_obs, text: (r) => ['kering', 'hujan'][r.rain_obs ?? -1] ?? '–' },
		{ id: 'p', head: 'peluang', group: 'Hujan', value: (r) => r.rain_prob, text: (r) => pct(r.rain_prob) },
		{ id: 'o', head: 'hasil', group: 'Hujan', left: true, value: (r) => r.outcome, text: (r) => (r.outcome ? OUT[r.outcome] : '–') },
		{ id: 'c', head: 'label keyakinan', unit: 'eksperimental', left: true, value: (r) => r.confidence_label }
	];
</script>

<Bagian
	id="stasiun"
	no={16}
	title="Pola harian stasiun"
	badge={s ? 'STN' : null}
	status={st('analysis')}
	onretry={retry('analysis')}
	meta={s ? [`${s.name} (${s.icao})`, `${fmtStamp(s.from, off)} – ${fmtStamp(s.to, off)}`, `${num(s.n_reports, 0)} laporan dalam ${s.n_days} hari`, 'Bukan normal iklim'] : []}
	skeleton="700px"
>
	{#if a && !s}
		<p class="teks">{a.notes.station}</p>
		{#if donor}<p class="teks"><a href="{resolve('/analisis')}?loc={donor.location_id}#stasiun" onclick={(e) => openDonor(e, donor.location_id)}>Pola stasiun {donor.station_name} ({donor.icao})</a>, {num(donor.distance_km, 0)} km dari {d.here}.</p>{/if}
	{:else if s}
		<div class="empat">
			<div>
				<h3>Suhu per jam <small>°C, rata-rata dan terendah–tertinggi</small></h3>
				<XYChart title="Suhu stasiun per jam" unit="°C" {labels} series={[{ id: 'hi', label: 'tertinggi', color: '--ink-3', dash: '3 3', values: s.by_hour.t_max }, { id: 'm', label: 'rata-rata', color: '--ink', width: 2.5, values: s.by_hour.t_mean }, { id: 'lo', label: 'terendah', color: '--ink-3', dash: '3 3', values: s.by_hour.t_min }]} extra={(i) => `n = ${s.by_hour.n_days[i]} hari`} />
			</div>
			<div>
				<h3>Porsi hari dengan hujan dan guntur <small>per jam</small></h3>
				<XYChart title="Porsi hari dengan laporan hujan dan guntur per jam" percent {labels} series={[{ id: 'r', label: 'hujan', color: '--s1', mark: 'bars', values: hours.map(part('rain_days')) }, { id: 'g', label: 'guntur', color: '--s2', mark: 'bars', values: hours.map(part('thunder_days')) }]} extra={(i) => `n = ${s.by_hour.n_days[i]} hari`} />
				<Legenda items={[{ id: 'r', label: 'Hujan (RA/DZ)', color: '--s1', mark: 'bar' }, { id: 'g', label: 'Guntur', color: '--s2', mark: 'bar' }]} />
			</div>
			<div>
				<h3>Kelembapan per jam <small>%</small></h3>
				<XYChart title="Kelembapan stasiun per jam" unit="%" digits={0} height={140} {labels} series={[{ id: 'rh', label: 'RH', color: '--ink', width: 2, values: s.by_hour.rh_mean }]} />
			</div>
			<div>
				<h3>Kecepatan angin per jam <small>km/jam</small></h3>
				<XYChart title="Kecepatan angin stasiun per jam" unit="km/jam" height={140} zeroBased {labels} series={[{ id: 'ws', label: 'angin', color: '--ink', width: 2, values: s.by_hour.ws_mean }]} />
			</div>
			{#if x}
				<div>
					<h3>Tekanan per jam <small>hPa, rata-rata QNH</small></h3>
					<XYChart title="Tekanan stasiun per jam" unit="hPa" height={140} {labels} series={[{ id: 'q', label: 'QNH', color: '--ink', width: 2, values: x.by_hour.qnh_mean }]} />
				</div>
				<div>
					<h3>Jarak pandang di bawah 10 km <small>porsi laporan per jam</small></h3>
					<XYChart title="Porsi laporan dengan jarak pandang di bawah 10 km per jam" percent height={140} {labels} series={[{ id: 'v', label: '< 10 km', color: '--s1', mark: 'bars', values: hours.map(hazy) }]} extra={(i) => `n = ${x.by_hour.vis_n[i]} laporan`} />
				</div>
			{/if}
		</div>
		<DataTable title="Pola per jam" file="stasiun-per-jam" cols={HOUR} rows={hours} max={300} />
		<div class="dua">
			<DataTable
				title="Per bulan"
				file="stasiun-per-bulan"
				rows={s.by_month}
				cols={[
					{ id: 'm', head: 'Bulan', value: (r) => r.month, text: (r) => month(r.month) },
					{ id: 'n', head: 'n hari', digits: 0, value: (r) => r.n_days },
					{ id: 'r', head: 'hari hujan', digits: 0, value: (r) => r.rain_days },
					{ id: 'g', head: 'hari guntur', digits: 0, value: (r) => r.thunder_days },
					{ id: 't', head: 'suhu rata2', unit: '°C', value: (r) => r.t_mean },
					{ id: 'lo', head: 'min', unit: '°C', digits: 0, value: (r) => r.t_min },
					{ id: 'hi', head: 'maks', unit: '°C', digits: 0, value: (r) => r.t_max }
				]}
				note="Bulan pertama dan terakhir bisa tidak penuh; lihat n hari."
			/>
			<DataTable
				title="Kode cuaca METAR"
				file="stasiun-kode-cuaca"
				rows={s.codes}
				max={220}
				cols={[
					{ id: 'c', head: 'Kode', value: (r) => r.code },
					{ id: 'a', head: 'Arti', left: true, value: (r) => metarText(r.code) },
					{ id: 'n', head: 'n laporan', digits: 0, value: (r) => r.n },
					{ id: 'r', head: 'dihitung hujan', value: (r) => (r.rain ? 'ya' : 'tidak') }
				]}
				note="Laporan tanpa kode cuaca tidak termasuk."
			/>
		</div>
		<Harian title="Suhu terendah dan tertinggi per hari" sub="°C" dates={s.days.dates} unit="°C" digits={0} series={[{ id: 'hi', label: 'Tertinggi', color: '--s2', values: s.days.t_max, width: 2 }, { id: 'lo', label: 'Terendah', color: '--s1', values: s.days.t_min, width: 2 }]} />
		<DataTable title="Tiap hari, paling banyak 90 hari terakhir" file="stasiun-per-hari" cols={DAY} rows={dayRows} max={300} note="– = laporan hari itu kurang dari {a?.method.min_reports_day ?? 20}." />
		<DataTable title="Laporan 48 jam terakhir" file="stasiun-laporan" cols={RECENT} rows={recent} max={300} note="Suhu dibulatkan ke 1 °C oleh pelapornya.{x ? ' Jarak pandang ≥ 10 = 10 km atau lebih. Hembusan hanya ditulis bila dilaporkan. Dasar awan dihitung dari permukaan lapangan terbang.' : ''}" />
		{#if check}
			<div>
				<h3>Galat mentah model terhadap stasiun: tekanan dan jarak pandang <small>{fmtStamp(check.from, off)} – {fmtStamp(check.to, off)}, laporan pada jam bulat</small></h3>
				<p class="teks">Prakiraan dibandingkan apa adanya, tanpa koreksi yang disetel dari data ini. Angka ini tidak dipakai untuk bobot, gabungan, atau keyakinan. Galat tampil sesudah ada {check.min_days} hari.</p>
			</div>
			<div class="dua">
				<DataTable title="Tekanan permukaan laut" file="galat-tekanan" badge="G" cols={P_CHECK} rows={rowsOf('pmsl')} max={420} note="Stasiun melaporkan QNH, bukan tepat tekanan permukaan laut; pada ketinggian {check.elevation_m === null ? 'yang belum diketahui, selisihnya tidak bisa disebut' : `${num(check.elevation_m, 0)} m (daftar stasiun IEM) selisihnya kecil, kira-kira kurang dari 0,2 hPa`}. QNH dibulatkan ke bawah ke 1 hPa, jadi bias sekitar +0,5 hPa bisa berasal dari pembulatan itu saja." />
				<DataTable title="Jarak pandang" file="galat-jarak-pandang" badge="G" cols={V_CHECK} rows={rowsOf('vis')} max={420} note="Nilai model dipotong di 10 km karena METAR berhenti di sana. Model baru menambah informasi bila MAE-nya lebih kecil daripada tebakan &quot;selalu ≥ 10 km&quot;." />
			</div>
			<p class="catatan">Hembusan tidak bisa diverifikasi: stasiun hanya menyebutnya sesekali, dan laporan tanpa hembusan bukan berarti nol. CAPE tidak diukur stasiun. Awan per lapisan belum dibandingkan.</p>
		{:else if !a?.extra}
			<p class="catatan">{NO_EXTRA}</p>
		{/if}
		<p class="catatan">{NOT_REPORTED} Pola di atas hanya mencakup periode yang disebut di kepala bagian.</p>
	{/if}
</Bagian>

<Bagian id="riwayat" no={17} title="Riwayat harian" badge="V" status={st('history')} onretry={retry('history')} meta={h ? [`n = ${h.totals.n_days} hari`, 'Prakiraan sehari sebelumnya, di luar sampel'] : []} skeleton="400px">
	{#if h}
		{#if h.note}<p class="catatan">{h.note}</p>{/if}
		{#if h.days.length}
			<div class="dua">
				<Kunci
					items={[
						['MAE suhu Gabungan Clout', h.totals.t_mae_blend === null ? null : `${num(h.totals.t_mae_blend, 2)} °C`],
						['MAE suhu model terbaik', h.totals.t_mae_best_single === null ? null : `${num(h.totals.t_mae_best_single, 2)} °C (${h.totals.best_single_id ? d.name(h.totals.best_single_id) : '–'})`],
						['Jumlah hari', num(h.totals.n_days, 0)],
						['CSI Gabungan Clout', num(h.totals.csi_blend, 2)],
						['CSI model terbaik', num(h.totals.csi_best_single, 2)]
					]}
				/>
				<Kunci items={[['Brier Gabungan Clout', num(h.totals.brier_blend, 3)], ['Brier klimatologi', num(h.totals.brier_climatology, 3)], ['Brier model terbaik', num(h.totals.brier_best_single, 3)]]} />
			</div>
			{#if h.hourly.times.length > 1}
				<div>
					<h3>Suhu per jam, 7 hari terakhir <small>°C</small></h3>
					<LineChart times={h.hourly.times} offsetS={off} unit="°C" height={180} lazy series={[{ id: 'b', label: 'Gabungan Clout', color: '--ink', values: h.hourly.t_blend, width: 2 }, { id: 'o', label: 'Stasiun', color: '--ink', values: h.hourly.t_obs, mark: 'points', hollow: true }]} ariaLabel="Suhu per jam tujuh hari terakhir" />
					<DataTable title="Suhu per jam" file="riwayat-per-jam" fold rows={h.hourly.times.map((t, i) => ({ t, i }))} cols={[timeCol<{ t: number; i: number }>((r) => r.t), { id: 'b', head: 'Gabungan', unit: '°C', value: (r) => h.hourly.t_blend[r.i] }, { id: 'o', head: 'Stasiun', unit: '°C', value: (r) => h.hourly.t_obs[r.i] }]} />
				</div>
			{/if}
			<DataTable title="Tiap hari" file="riwayat-harian" cols={HIST} rows={hist} max={360} />
		{:else}
			<p class="teks">Tidak ada riwayat untuk {d.here}: tidak ada stasiun yang mencatat kejadian sebenarnya di sini.</p>
		{/if}
		<p class="catatan">Catatan otomatis dan perbandingan yang sudah dirangkum ada di <a href="{resolve('/riwayat')}{query}">halaman Riwayat</a>.</p>
	{/if}
</Bagian>
