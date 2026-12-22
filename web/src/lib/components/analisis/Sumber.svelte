<!-- Bagian 18–21: sumber dan run, isi basis data, semua lokasi, metode dan yang belum tersedia. -->
<script lang="ts">
	import type { AnalysisInventory, AnalysisRun, ExtraVar, MapPoint } from '../../api/types';
	import { safeUrl } from '../../api/guards';
	import { COVERAGE, SKILL } from '../../copy';
	import { app } from '../../state/app.svelte';
	import { LEAD_LABEL } from '../../util/analysis';
	import { num, pct } from '../../util/format';
	import { compass, fmtAgo, fmtStamp } from '../../util/time';
	import Bagian from './Bagian.svelte';
	import type { Col } from './cols';
	import { d, NO_EXTRA, retry, st, timeCol } from './data.svelte';
	import DataTable from './DataTable.svelte';
	import Kunci from './Kunci.svelte';
	import Perlu from './Perlu.svelte';
	import { view } from './view.svelte';

	const a = $derived(d.a);
	const off = $derived(app.offsetS);

	/* ---------- sumber ---------- */
	const STATE = { ok: 'lancar', stale: 'tertinggal', failed: 'gagal', disabled: 'dimatikan' } as Record<string, string>;
	const ROLE = { model: 'model', official: 'resmi', observation: 'pengamatan' } as Record<string, string>;
	const TIER = { core: 'inti', complement: 'pelengkap', none: '–' } as const;
	interface Src {
		id: string;
		label: string;
		role: string;
		h: (typeof app.sources)[number] | null;
		x: NonNullable<typeof a>['sources'][number] | null;
	}
	const sources = $derived<Src[]>(
		[...new Set([...(a?.sources.map((s) => s.id) ?? []), ...app.sources.map((s) => s.id)])].map((id) => {
			const x = a?.sources.find((s) => s.id === id) ?? null;
			const h = app.sources.find((s) => s.id === id) ?? null;
			return { id, label: x?.label ?? h?.label ?? id, role: x?.role ?? h?.role ?? '', h, x };
		})
	);
	const ago = (t: number | null | undefined): string => (t == null ? '–' : fmtAgo(app.now - t));
	const SOURCES: Array<Col<Src>> = [
		{ id: 'l', head: 'Sumber', value: (r) => r.label },
		{ id: 'r', head: 'peran', left: true, value: (r) => ROLE[r.role] ?? r.role },
		{ id: 'p', head: 'penyedia', left: true, value: (r) => r.x?.provider ?? null },
		{ id: 't', head: 'tingkat', left: true, value: (r) => (r.x ? TIER[r.x.tier] : null) },
		{ id: 'k', head: 'kisi', unit: 'km', digits: 0, value: (r) => r.x?.resolution_km ?? null, text: (r) => (r.x?.resolution_km == null ? '–' : num(r.x.resolution_km, Number.isInteger(r.x.resolution_km) ? 0 : 1)) },
		{ id: 'b', head: 'ikut gabungan', value: (r) => (r.x?.role === 'model' ? (r.x.in_blend ? 'ya' : 'tidak') : null) },
		{ id: 's', head: 'keadaan', left: true, value: (r) => (r.h ? (STATE[r.h.state] ?? r.h.state) : null), tone: (r) => (r.h && r.h.state !== 'ok' ? 'strong' : undefined) },
		{ id: 'd', head: 'sebab', left: true, value: (r) => r.h?.detail ?? null },
		{ ...timeCol<Src>((r) => r.h?.last_success_at ?? null, 'sukses terakhir'), text: (r) => ago(r.h?.last_success_at) },
		{ ...timeCol<Src>((r) => r.h?.last_attempt_at ?? null, 'coba terakhir'), text: (r) => ago(r.h?.last_attempt_at) },
		{ id: 'f', head: 'gagal beruntun', digits: 0, value: (r) => r.x?.consecutive_failures ?? null },
		{ id: 'st', head: 'basi', unit: 'jam', group: 'Batas umur run', digits: 0, value: (r) => r.x?.stale_after_h ?? null },
		{ id: 'dr', head: 'dibuang', unit: 'jam', group: 'Batas umur run', digits: 0, value: (r) => r.x?.drop_after_h ?? null }
	];
	const RUNS: Array<Col<AnalysisRun>> = [
		{ id: 's', head: 'Sumber', value: (r) => d.name(r.source) },
		timeCol((r) => r.issued_at, 'dijalankan', true),
		{ id: 'e', head: 'waktu', left: true, value: (r) => (r.issued_est ? 'perkiraan' : 'dilaporkan') },
		{ id: 'a', head: 'umur', value: (r) => Math.round((app.now - r.issued_at) / 360) / 10, text: (r) => ago(r.issued_at) },
		timeCol((r) => r.fetched_at, 'terakhir terlihat', true),
		{ id: 'n', head: 'n nilai', digits: 0, value: (r) => r.n_values }
	];

	const EXTRA: ReadonlyArray<readonly [ExtraVar, string]> = [['pmsl', 'tekanan'], ['gust', 'hembusan'], ['vis', 'jarak pandang'], ['cape', 'CAPE'], ['lcc', 'awan rendah'], ['mcc', 'awan menengah'], ['hcc', 'awan tinggi']];
	/** jam (dari sumbu per jam) yang terisi; 0 berarti model itu tidak menyediakannya */
	const HAS: Array<Col<number>> = [
		{ id: 's', head: 'Model', value: (k) => d.name(a?.model_ids[k] ?? '') },
		...EXTRA.map(([key, head]): Col<number> => ({ id: key, head, value: (k) => a?.extra?.hourly[key][k].filter((v) => v !== null).length ?? null, digits: 0, text: (k) => (a?.extra?.hourly[key][k].some((v) => v !== null) ? 'ada' : '–') }))
	];

	/* ---------- basis data ---------- */
	type Inv = AnalysisInventory['forecasts'][number];
	const VARS = [['t', 'suhu'], ['precip', 'hujan'], ['rain', 'hujan ya/tidak'], ['rh', 'RH'], ['ws', 'angin'], ['wd', 'arah'], ['tcc', 'awan'], ...EXTRA] as const;
	const share = (n: number | null, rows: number): number | null => (n === null || !rows ? null : n / rows);
	const INV: Array<Col<Inv>> = [
		{ id: 's', head: 'Sumber', value: (r) => d.name(r.source) },
		{ id: 'l', head: 'jarak', left: true, value: (r) => r.lead, text: (r) => LEAD_LABEL[r.lead] },
		{ id: 'o', head: 'asal', left: true, value: (r) => (r.origin === 'backfill' ? 'arsip penyedia' : 'diambil sendiri') },
		{ id: 'n', head: 'baris', digits: 0, value: (r) => r.rows },
		timeCol((r) => r.from, 'dari', true),
		timeCol((r) => r.to, 'sampai', true),
		...VARS.map(([k, head]): Col<Inv> => ({ id: k, head, group: 'Porsi baris yang terisi', value: (r) => share(r.filled[k], r.rows), text: (r) => pct(share(r.filled[k], r.rows)), tone: (r) => (r.filled[k] === 0 ? 'dim' : undefined) }))
	];

	/* ---------- semua lokasi ---------- */
	const map = $derived(app.map.data);
	const mapT = $derived.by(() => {
		if (!map?.times.length) return { i: -1, t: null as number | null };
		const want = view.hoverT ?? app.cursorT ?? app.now;
		let i = 0;
		map.times.forEach((t, k) => {
			if (Math.abs(t - want) < Math.abs(map.times[i] - want)) i = k;
		});
		return { i, t: map.times[i] };
	});
	const locOf = (p: MapPoint) => app.locationList.find((l) => l.id === p.location_id) ?? null;
	const POINTS = $derived<Array<Col<MapPoint>>>([
		{ id: 'n', head: 'Lokasi', value: (p) => p.name },
		{ id: 'c', head: 'jangkauan', left: true, value: (p) => COVERAGE[p.coverage].label },
		{ id: 's', head: 'stasiun terdekat', left: true, value: (p) => locOf(p)?.nearest_station?.name ?? null },
		{ id: 'km', head: 'jarak', unit: 'km', digits: 0, value: (p) => locOf(p)?.nearest_station?.distance_km ?? null },
		{ id: 't', head: 'suhu', unit: '°C', group: 'Jam terpilih', value: (p) => p.t[mapT.i] ?? null },
		{ id: 'p', head: 'peluang*', group: 'Jam terpilih', value: (p) => p.rain_prob[mapT.i] ?? null, text: (p) => pct(p.rain_prob[mapT.i] ?? null) },
		{ id: 'mm', head: 'hujan', unit: 'mm', group: 'Jam terpilih', value: (p) => p.precip[mapT.i] ?? null },
		{ id: 'ws', head: 'angin', unit: 'km/jam', group: 'Jam terpilih', value: (p) => p.ws[mapT.i] ?? null },
		{ id: 'wd', head: 'dari', unit: '°', group: 'Jam terpilih', value: (p) => p.wd[mapT.i] ?? null, text: (p) => (p.wd[mapT.i] == null ? '–' : `${num(p.wd[mapT.i], 0)} ${compass(p.wd[mapT.i])}`) },
		{ id: 'k', head: 'keyakinan', unit: 'eksp.', group: 'Jam terpilih', digits: 2, value: (p) => p.confidence[mapT.i] ?? null },
		{ id: 'mae', head: 'MAE suhu', unit: '°C', group: 'Rekam jejak di lokasi itu', digits: 2, value: (p) => p.skill.t_mae },
		{ id: 'bss', head: 'BSS hujan', group: 'Rekam jejak di lokasi itu', digits: 2, value: (p) => p.skill.rain_bss },
		{ id: 'lt', head: 'suhu', group: 'Rekam jejak di lokasi itu', left: true, value: (p) => p.skill.by_var?.t ?? null, text: (p) => (p.skill.by_var?.t ? SKILL[p.skill.by_var.t] : '–') },
		{ id: 'lr', head: 'hujan ', group: 'Rekam jejak di lokasi itu', left: true, value: (p) => p.skill.by_var?.rain ?? null, text: (p) => (p.skill.by_var?.rain ? SKILL[p.skill.by_var.rain] : '–') }
	]);

	/* ---------- metode ---------- */
	const m = $derived(a?.method ?? null);
	const SCHEMA: Array<[string, string]> = [
		['Tekanan di permukaan tanah', 'Open-Meteo'],
		['CIN dan indeks angkat', 'Open-Meteo, tidak semua model'],
		['Radiasi, lama penyinaran, evapotranspirasi', 'Open-Meteo'],
		['Kode cuaca model, hujan konvektif, uap air kolom, level beku, udara atas', 'Open-Meteo'],
		['Peluang dari anggota ensemble', 'Open-Meteo Ensemble API'],
		['Elevasi dan koordinat sel kisi model', 'jawaban Open-Meteo'],
		['Teks METAR mentah', 'IEM'],
		['Kode cuaca dan nama desa/kecamatan BMKG', 'BMKG'],
		['Riwayat run lengkap dan waktu tersedia pertama kali', 'semua sumber; run lama kini tertimpa']
	];
	const missing = [
		...SCHEMA.map(([what, src]) => ({ what, why: 'Belum disimpan: basis data belum punya kolomnya', src })),
		{ what: 'Jarak pandang BMKG', why: 'Kolomnya ada di jawaban BMKG, tetapi kosong di semua entri saat diperiksa 23 Des 2026', src: 'BMKG' },
		{ what: 'Ketepatan hembusan angin', why: 'Stasiun hampir tidak pernah melaporkan hembusan, dan laporan tanpa hembusan bukan berarti nol', src: '–' },
		{ what: 'Gabungan atau rata-rata CAPE', why: 'Nilai antarmodel tidak sebanding: penyedia tidak menjelaskan parsel udara yang dipakai', src: '–' },
		{ what: 'Awan per lapisan yang lampau', why: 'Tidak ada di arsip prakiraan penyedia; baru terkumpul sejak 23 Des 2026', src: '–' },
		{ what: 'Prakiraan tinggi dasar awan', why: 'Belum diambil dari model; yang tampil hanya laporan stasiun', src: '–' },
		{ what: 'Kelembapan, angin, dan awan lampau', why: 'Kolomnya ada, tetapi arsipnya belum diambil; tanpa ini keduanya belum bisa diverifikasi', src: 'Open-Meteo' },
		{ what: 'Riwayat lebih panjang untuk Pati, Juwana, dan Rembang', why: 'Pengumpulannya baru mulai 18 Des 2026', src: 'Open-Meteo' },
		{ what: 'Jumlah hujan (mm) di stasiun', why: 'Tidak dilaporkan sumber mana pun yang dipakai', src: '–' },
		{ what: 'Jam hujan per hari', why: 'Tidak ditampilkan: ECMWF AIFS meratakan hujan 6 jam ke tiap jam, jadi angkanya semu', src: '–' },
		{ what: 'Suhu bola basah', why: 'Belum dihitung: tekanan udara sudah ada, rumusnya belum dipasang dan diuji', src: '–' },
		{ what: 'Kelas bahaya panas', why: 'Ambangnya belum diuji untuk lokasi ini', src: '–' },
		{ what: 'Peluang hujan melampaui takaran tertentu', why: 'Tidak ada pengukuran mm untuk mengujinya', src: '–' },
		{ what: 'Suhu terendah dan tertinggi harian BMKG', why: 'BMKG hanya memberi 8 titik waktu per hari', src: 'BMKG' }
	];
</script>

<Bagian id="sumber" no={18} title="Sumber dan run" status={st('forecast')} onretry={retry('forecast')} meta={['Keadaan sumber dari pembaruan terakhir', a && 'paling banyak 8 run terbaru per sumber']} skeleton="420px">
	<DataTable title="Keadaan tiap sumber" file="sumber" cols={SOURCES} rows={sources} max={420} />
	{#if a?.extra}
		<DataTable title="Variabel tambahan yang disediakan tiap model" file="variabel-tambahan" cols={HAS} rows={a.model_ids.map((_, k) => k)} note="Dilihat dari prakiraan pada halaman ini. BMKG tidak memberi satu pun: kolom jarak pandangnya kosong di semua entri saat diperiksa 23 Des 2026." />
	{:else if a}
		<p class="catatan">{NO_EXTRA}</p>
	{/if}
	{#if a}
		<DataTable title="Run terbaru" file="run" cols={RUNS} rows={a.runs} max={300} note={'"Terakhir terlihat" = terakhir kali isi run itu masih sama saat diambil, bukan waktu pertama kali tersedia. "Perkiraan" = penyedia tidak melaporkan waktu dijalankannya.'} />
	{:else}
		<Perlu status={st('analysis')} what="Run terbaru, jarak kisi, dan batas umur" onretry={retry('analysis')} />
	{/if}
</Bagian>

<Bagian id="data" no={19} title="Isi basis data" status={st('analysis')} onretry={retry('analysis')} meta={['Baris = satu sumber × satu jam × satu jarak prakiraan', `untuk ${d.here}`]} skeleton="380px">
	{#if a}
		<DataTable title="Prakiraan yang tersimpan" file="basis-data" cols={INV} rows={a.inventory.forecasts} max={360} />
		{#if a.inventory.observations}
			{const o = $derived(a.inventory.observations)}
			<Kunci
				items={[
					['Laporan stasiun', `${o.station}, ${num(o.rows, 0)} baris`],
					['Rentang', `${fmtStamp(o.from, off)} – ${fmtStamp(o.to, off)}`],
					['Terisi', o.rows ? `suhu ${pct(o.filled.t / o.rows)}, RH ${pct(o.filled.rh / o.rows)}, angin ${pct(o.filled.ws / o.rows)}, arah ${pct(o.filled.wd / o.rows)}, kode cuaca ${pct(o.filled.wx / o.rows)}${o.filled.qnh === null ? '' : `, tekanan ${pct(share(o.filled.qnh, o.rows))}, jarak pandang ${pct(share(o.filled.vis, o.rows))}, awan ${pct(share(o.filled.sky, o.rows))}, hembusan ${num(o.filled.gust, 0)} laporan`}` : null]
				]}
			/>
		{:else}
			<p class="teks">{a.notes.station}</p>
		{/if}
		<p class="catatan">Arsip penyedia yang diambil memuat suhu, hujan, dan tekanan; hembusan, CAPE, dan jarak pandang hanya dari sebagian model. Kelembapan, angin, dan awan total baru terkumpul sejak 22 Des 2026 dan awan per lapisan sejak 23 Des 2026, karena itu belum diverifikasi. Hembusan jarang dilaporkan stasiun; kolom yang kosong bukan berarti nol. Kode cuaca stasiun memang kosong saat tidak ada cuaca yang perlu dilaporkan.</p>
	{/if}
</Bagian>

<Bagian id="lokasi" no={20} title="Semua lokasi" status={st('map')} onretry={retry('map')} meta={[mapT.t !== null && `Jam terpilih: ${fmtStamp(mapT.t, off)}`, 'Pilih nama untuk membuka analisisnya']} skeleton="300px">
	{#if map}
		<DataTable title="Nilai Gabungan Clout dan rekam jejak" file="semua-lokasi" cols={POINTS} rows={map.points} onpick={(p) => app.setLocation(p.location_id)} current={(p) => p.location_id === app.locationId} note="* Peluang hujan tercatat di stasiun; di lokasi tanpa verifikasi: porsi model yang memprakirakan hujan. Rekam jejak – berarti tidak ada stasiun yang mewakili lokasi itu." />
	{/if}
</Bagian>

<Bagian id="metode" no={21} title="Metode dan yang belum tersedia" status={{ ...st('analysis'), state: 'ready' }} onretry={retry('analysis')}>
	{#if m}
		<div class="dua">
			<Kunci
				items={[
					['Jendela latih', `${m.window_days} hari, minimal ${m.min_train_days} hari`],
					['Batas hujan per blok', `≥ ${num(m.rain_block_mm)} mm`],
					['Batas hujan harian', `≥ ${num(m.rain_day_mm)} mm`],
					['Jam minimal per hari', `${m.min_hours_day} jam prakiraan`],
					['Laporan minimal', `${m.min_reports_day} per hari, ${m.min_reports_block} per blok`]
				]}
			/>
			<Kunci
				items={[
					['Penyusutan bias', `${num(m.bias_shrink, 0)} hari`],
					['Kekuatan kalibrasi', `${num(m.calibration_strength, 0)} kasus`],
					['Bootstrap', `blok ${m.bootstrap_block_days} hari, ${num(m.bootstrap_n, 0)} ulangan`],
					['Batas uji', num(m.alpha, 2)],
					['Label keyakinan', m.confidence.status === 'validated' ? 'tervalidasi' : 'eksperimental']
				]}
			/>
		</div>
		<p class="catatan">Titik embun: rumus Magnus (17,625; 243,04 °C). Indeks panas: regresi Rothfusz dari NWS beserta koreksinya, dan rumus sederhana Steadman di bawah 80 °F (26,7 °C). Keduanya dihitung per model dari suhu dan kelembapan model itu sendiri. Hujan stasiun = kode RA atau DZ; guntur saja tidak dihitung.</p>
	{:else}
		<Perlu status={st('analysis')} what="Tetapan perhitungan" onretry={retry('analysis')} />
	{/if}
	<DataTable title="Belum tersedia, dan sebabnya" file="belum-tersedia" rows={missing} max={420} cols={[{ id: 'w', head: 'Data', left: true, value: (r) => r.what }, { id: 'y', head: 'Sebab', left: true, value: (r) => r.why }, { id: 's', head: 'Bisa didapat dari', left: true, value: (r) => r.src }]} />
	<div>
		<h3>Atribusi</h3>
		<ul class="attr">
			{#each app.attribution as x (x.name)}
				{const url = $derived(x.url ? safeUrl(x.url) : null)}
				<li>{#if url}<a href={url} target="_blank" rel="noopener noreferrer">{x.name}</a>{:else}{x.name}{/if}{x.note ? `: ${x.note}` : ''}</li>
			{/each}
		</ul>
	</div>
</Bagian>

<style>
	.attr {
		margin: 0;
		padding-left: 18px;
		font-size: 12.5px;
	}
</style>
