<!-- Bagian 1–3: kepala dan status, peringatan dini, keadaan sekarang. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { AnalysisAlertLog, HourlyStat } from '../../api/types';
	import { alertsUnchecked, COVERAGE, EXPERIMENTAL_NOTE, rainProb } from '../../copy';
	import { app } from '../../state/app.svelte';
	import { bearing, capCertainty, skyMeaning, visText } from '../../util/analysis';
	import { alertsAt, capLabels, compassLong } from '../../util/card';
	import { num, pct, signed } from '../../util/format';
	import { compass, fmtAgo, fmtStamp } from '../../util/time';
	import { mergeSearch } from '../../util/urlstate';
	import Bagian from './Bagian.svelte';
	import type { Col } from './cols';
	import { d, extraBadge, NO_EXTRA, retry, st, timeCol, verifiedWord } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Kunci from './Kunci.svelte';
	import Perlu from './Perlu.svelte';

	const off = $derived(app.offsetS);
	const loc = $derived(app.location);
	const f = $derived(d.f);
	const fe = $derived(app.forecast.env);
	const ae = $derived(app.analysis.env);
	const query = $derived(mergeSearch('', app.urlParams));
	const HEALTH = { ok: 'lancar', degraded: 'sebagian sumber bermasalah', stale: 'tertinggal', empty: 'belum ada data' } as const;

	const near = $derived(loc?.nearest_station ?? null);
	const nearDir = $derived.by(() => {
		const s = app.stations.find((x) => x.icao === near?.icao);
		return loc && s ? bearing(loc.lat, loc.lon, s.lat, s.lon) : null;
	});

	/* ---------- peringatan ---------- */
	const here = $derived(loc && app.alerts.data ? alertsAt(app.alerts.data.alerts, loc.lat, loc.lon, app.now) : null);
	const log = $derived(d.a?.alert_log ?? null);
	type LogRow = AnalysisAlertLog['items'][number];
	const LOG: Array<Col<LogRow>> = [
		timeCol((r) => r.sent, 'Terbit', true),
		timeCol((r) => r.onset, 'Mulai', true),
		timeCol((r) => r.expires, 'Berakhir', true),
		{ id: 'event', head: 'Kejadian', left: true, value: (r) => r.event },
		{ id: 'headline', head: 'Judul', left: true, value: (r) => r.headline },
		{ id: 'sev', head: 'Keparahan', left: true, value: (r) => r.severity, text: (r) => capLabels(r).severity ?? '–' },
		{ id: 'urg', head: 'Urgensi', left: true, value: (r) => r.urgency, text: (r) => capLabels(r).urgency ?? '–' },
		{ id: 'cer', head: 'Kepastian', left: true, value: (r) => r.certainty, text: (r) => capCertainty(r.certainty) ?? '–' },
		{ id: 'act', head: 'Keadaan', left: true, value: (r) => (r.active && (r.expires === null || r.expires > app.now) ? 'masih berlaku' : 'berakhir') }
	];

	/* ---------- sekarang ---------- */
	const obs = $derived(app.observedNow);
	const recent = $derived.by(() => {
		const r = d.a?.station?.recent;
		const i = r ? r.times.length - 1 : -1;
		return r && i >= 0 ? { t: r.times[i], dew: r.dew[i], heat: r.heat[i], wx: r.wx[i] } : null;
	});
	/** jam gabungan yang dibandingkan: jam data terdekat dengan laporan, bukan jam membuka halaman */
	const at = $derived.by(() => {
		if (!f || !f.hourly.times.length) return null;
		const t0 = obs?.at ?? app.now;
		let i = 0;
		f.hourly.times.forEach((t, k) => {
			if (Math.abs(t - t0) < Math.abs(f.hourly.times[i] - t0)) i = k;
		});
		const h = f.hourly;
		return { time: h.times[i], t: h.t[i], rh: h.rh[i], ws: h.ws[i], wd: h.wd[i], p: h.rain_prob[i], mm: h.precip[i], tcc: h.tcc[i] };
	});
	/** laporan yang sama dengan `obs`; kosong bila laporan terakhir payload analisis bukan laporan itu */
	const more = $derived.by(() => {
		const r = d.a?.station?.recent;
		const x = d.a?.extra?.station?.recent;
		const i = r && obs ? r.times.lastIndexOf(obs.at) : -1;
		return x && i >= 0 ? { qnh: x.qnh[i], gust: x.gust[i], vis: x.vis[i], sky: x.sky[i], base: x.base_m[i] } : null;
	});
	const cap = $derived(d.a?.extra?.vis_cap_m ?? 10_000);
	/** terendah–tertinggi antarmodel pada jam gabungan yang dibandingkan */
	function range(s: HourlyStat | undefined, digits: 0 | 1, scale = 1): string {
		const i = d.a && at ? d.a.hourly.times.indexOf(at.time) : -1;
		const lo = s?.min[i] ?? null;
		const hi = s?.max[i] ?? null;
		return lo === null || hi === null ? '–' : `${num(lo / scale, digits)}–${num(hi / scale, digits)}`;
	}
	const checked = (k: 'pmsl' | 'vis'): string => (extraBadge(k) === 'G' ? 'galat mentah di bagian 16' : 'belum diverifikasi');
	interface NowRow {
		name: string;
		unit: string;
		obs: string;
		range: string;
		blend: string;
		diff: string;
		status: string;
	}
	const nowRows = $derived<NowRow[]>([
		{ name: 'Suhu', unit: '°C', obs: num(obs?.t ?? null, 0), range: range(d.a?.hourly.stats.t, 1), blend: num(at?.t ?? null), diff: obs?.t != null && at?.t != null ? signed(at.t - obs.t) : '–', status: verifiedWord() },
		{ name: 'Kelembapan', unit: '%', obs: num(obs?.rh ?? null, 0), range: range(d.a?.hourly.stats.rh, 0), blend: num(at?.rh ?? null, 0), diff: obs?.rh != null && at?.rh != null ? signed(at.rh - obs.rh) : '–', status: 'belum diverifikasi' },
		{ name: 'Kecepatan angin', unit: 'km/jam', obs: num(obs?.ws ?? null), range: range(d.a?.hourly.stats.ws, 1), blend: num(at?.ws ?? null), diff: obs?.ws != null && at?.ws != null ? signed(at.ws - obs.ws) : '–', status: 'belum diverifikasi' },
		{ name: 'Arah asal angin', unit: '°', obs: obs?.wd != null ? `${num(obs.wd, 0)} ${compass(obs.wd)}` : '–', range: '–', blend: at?.wd != null ? `${num(at.wd, 0)} ${compass(at.wd)}` : '–', diff: '–', status: 'belum diverifikasi' },
		{ name: 'Hujan', unit: '', obs: obs?.rain === 1 ? 'tercatat' : obs?.rain === 0 ? 'tidak tercatat' : '–', range: '–', blend: `${rainProb(app.rainBasis).name} ${pct(at?.p ?? null)}`, diff: '–', status: verifiedWord() },
		{ name: 'Titik embun', unit: '°C', obs: num(recent?.dew ?? null), range: range(d.a?.hourly.stats.dew, 1), blend: '–', diff: '–', status: 'belum diverifikasi' },
		{ name: 'Indeks panas', unit: '°C', obs: num(recent?.heat ?? null), range: range(d.a?.hourly.stats.heat, 1), blend: '–', diff: '–', status: 'belum diverifikasi' },
		...(d.a?.extra
			? [
					{ name: 'Tekanan udara (permukaan laut)', unit: 'hPa', obs: num(more?.qnh ?? null, 0), range: range(d.a.extra.hourly.stats.pmsl, 1), blend: '–', diff: '–', status: checked('pmsl') },
					{ name: 'Hembusan angin', unit: 'km/jam', obs: more ? (more.gust === null ? 'tidak dilaporkan' : num(more.gust)) : '–', range: range(d.a.extra.hourly.stats.gust, 1), blend: '–', diff: '–', status: 'belum diverifikasi' },
					{ name: 'Jarak pandang', unit: 'km', obs: visText(more?.vis ?? null, cap), range: range(d.a.extra.hourly.stats.vis, 1, 1000), blend: '–', diff: '–', status: checked('vis') },
					{ name: 'Awan', unit: '', obs: more?.sky ? skyMeaning(more.sky) : '–', range: `${range(d.a.extra.hourly.stats.lcc, 0)}% rendah, ${range(d.a.extra.hourly.stats.mcc, 0)}% menengah, ${range(d.a.extra.hourly.stats.hcc, 0)}% tinggi`, blend: at?.tcc != null ? `${num(at.tcc, 0)}% tutupan total` : '–', diff: '–', status: 'belum diverifikasi' },
					{ name: 'Dasar awan terendah', unit: 'm', obs: num(more?.base ?? null, 0), range: '–', blend: '–', diff: '–', status: 'tidak diprakirakan' }
				]
			: [])
	]);
</script>

<Bagian id="status" no={1} title="Lokasi dan status data" status={st('forecast')} onretry={retry('forecast')}>
	<div class="tiga">
		<Kunci
			items={loc
				? [
						['Lokasi', loc.name],
						['Wilayah', loc.region],
						['Koordinat', `${num(loc.lat, 3)}°, ${num(loc.lon, 3)}°`],
						['Kode wilayah BMKG', loc.adm4],
						['Jangkauan', COVERAGE[loc.coverage].label],
						['Stasiun terdekat', near ? `${near.name} (${near.icao}), ${num(near.distance_km, 1)} km${nearDir !== null ? ` ke ${compassLong(nearDir)}` : ''}` : null],
						['Bobot model', loc.weights_from ? `dipinjam dari ${app.locationName(loc.weights_from)}` : loc.verified ? 'dari stasiun ini' : 'rata, tanpa verifikasi']
					]
				: []}
		/>
		<Kunci
			items={[
				['Prakiraan dibuat', fe && `${fmtStamp(fe.generated_at, off)} (${fmtAgo(app.now - fe.generated_at)})`],
				['Pembaruan berikutnya', fe && fmtStamp(fe.next_update_at, off)],
				['Rincian analisis dibuat', ae ? `${fmtStamp(ae.generated_at, off)} (${fmtAgo(app.now - ae.generated_at)})` : 'belum ada'],
				['Kesehatan data', fe && HEALTH[fe.health.state]],
				['Pesan server', fe?.health.message ?? 'tidak ada'],
				['Sumber data aktif', `${app.sources.filter((s) => s.state === 'ok').length} dari ${app.sources.filter((s) => s.state !== 'disabled').length}`]
			]}
		/>
		{#if f}
			<div class="simpul">
				<p class="teks">{f.summary.text}</p>
				<Kunci
					items={[
						['Periode kesimpulan', `${fmtStamp(f.summary.period_from, off)} – ${fmtStamp(f.summary.period_to, off)}`],
						['Keyakinan', f.summary.confidence_label ? `${f.summary.confidence_label} (${num(f.summary.confidence, 2)}), eksperimental` : 'tidak dihitung'],
						['BMKG', f.summary.bmkg_text],
						['Model yang dipakai', f.summary.sources.map(d.name).join(', ')]
					]}
				/>
			</div>
		{/if}
	</div>
	<p class="catatan">
		{EXPERIMENTAL_NOTE} Tampilan ringkas ada di <a href="{resolve('/')}{query}">halaman prakiraan</a>, dan ketepatan hari demi hari di <a href="{resolve('/riwayat')}{query}">Riwayat</a>.
	</p>
</Bagian>

<Bagian id="peringatan" no={2} title="Peringatan dini BMKG" badge="BMKG" status={st('alerts')} onretry={retry('alerts')} meta={['Sumber: BMKG', 'Tingkat dan istilah milik BMKG', log?.since ? `tercatat sejak ${fmtStamp(log.since, off)}` : null]} skeleton="120px">
	{#if !app.alertFeed.checked}<p class="teks">{alertsUnchecked(app.alertFeed.since === null ? null : fmtStamp(app.alertFeed.since, off))}. Daftar di bawah bisa tidak lengkap.</p>{/if}
	{#if here}
		{#each here.covering as p (p.id)}
			{const cap = $derived(capLabels(p))}
			<article class="aktif">
				<h3>{p.event}: {p.headline}</h3>
				{#if p.description}<p class="teks">{p.description}</p>{/if}
				<Kunci
					items={[
						['Berlaku', `${p.onset === null ? '–' : fmtStamp(p.onset, off)} – ${p.expires === null ? '–' : fmtStamp(p.expires, off)}`],
						['Keparahan', cap.severity],
						['Urgensi', cap.urgency],
						['Wilayah', p.areas.join(', ')]
					]}
				/>
				{#if p.source_url}<a href={p.source_url} rel="noreferrer" target="_blank">Halaman peringatan BMKG</a>{/if}
			</article>
		{:else}
			{#if app.alertFeed.checked}<p class="teks">Tidak ada peringatan aktif yang wilayahnya memuat {d.here}. {here.elsewhere} peringatan aktif di wilayah lain{here.unmapped.length ? `, ${here.unmapped.length} tanpa peta wilayah` : ''}.</p>{/if}
		{/each}
	{/if}
	{#if log}
		<DataTable
			title="Catatan peringatan 30 hari terakhir untuk lokasi ini"
			file="peringatan"
			cols={LOG}
			rows={log.items}
			max={260}
			empty={log.since === null ? 'Belum ada peringatan yang tersimpan.' : `Tidak ada peringatan tercatat untuk lokasi ini sejak ${fmtStamp(log.since, off)}.`}
			note={log.unmapped > 0 ? `${log.unmapped} peringatan pada periode ini tidak membawa peta wilayah, jadi tidak bisa dicocokkan dengan lokasi.` : undefined}
		/>
	{:else}
		<Perlu status={st('analysis')} what="Catatan peringatan" onretry={retry('analysis')} />
	{/if}
</Bagian>

<Bagian
	id="sekarang"
	no={3}
	title="Keadaan sekarang"
	status={st('forecast')}
	onretry={retry('forecast')}
	meta={[obs ? `Laporan ${obs.station} ${fmtStamp(obs.at, off)} (${fmtAgo(app.now - obs.at)})` : 'Tidak ada laporan stasiun yang cukup baru', at && `Gabungan untuk jam ${fmtStamp(at.time, off)}`]}
	skeleton="180px"
>
	{#if !obs}<p class="teks">{loc?.coverage === 'observed' ? 'Laporan stasiun terakhir lebih dari 3 jam yang lalu, jadi tidak disebut sebagai keadaan sekarang.' : (d.a?.notes.station ?? 'Tidak ada stasiun yang mewakili lokasi ini.')}</p>{/if}
	<DataTable
		title="Stasiun dan Gabungan Clout pada jam yang sama"
		file="sekarang"
		rows={nowRows}
		cols={[
			{ id: 'n', head: 'Variabel', value: (r) => r.name },
			{ id: 'o', head: 'Stasiun', value: (r) => r.obs },
			{ id: 'r', head: 'Model', title: 'Terendah–tertinggi antarmodel yang ikut gabungan, nilai mentah', value: (r) => r.range },
			{ id: 'b', head: 'Gabungan', value: (r) => r.blend },
			{ id: 'd', head: 'Selisih', value: (r) => r.diff, title: 'Gabungan dikurangi stasiun' },
			{ id: 'u', head: 'Satuan', left: true, value: (r) => r.unit },
			{ id: 's', head: 'Status prakiraan', left: true, value: (r) => r.status, tone: () => 'dim' }
		]}
		note="Stasiun membulatkan suhu ke 1 °C, jadi selisih di bawah 0,5 °C tidak berarti. Titik embun dan indeks panas dihitung dari suhu dan kelembapan laporan terakhir. {d.a?.extra ? 'Tekanan stasiun (QNH) dibulatkan ke bawah ke 1 hPa. Tidak ada laporan hembusan bukan berarti hembusannya nol.' : d.a ? NO_EXTRA : ''}"
	/>
</Bagian>

<style>
	.simpul {
		display: grid;
		gap: 8px;
	}
	.aktif {
		display: grid;
		gap: 6px;
		padding: 10px 12px;
		border-left: 4px solid var(--alert);
		background: var(--surface-2);
		font-size: 13px;
	}
</style>
