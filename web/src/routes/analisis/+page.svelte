<!--
  Analisis: seluruh data dan perhitungan untuk satu lokasi dalam satu halaman padat. Payload `analysis`
  hanya diminta selama halaman ini terbuka; tiap bagian menunggu payload-nya sendiri.
-->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { describeFailure } from '../../lib/api/failure';
	import Angin from '../../lib/components/analisis/Angin.svelte';
	import Bagian from '../../lib/components/analisis/Bagian.svelte';
	import Bobot from '../../lib/components/analisis/Bobot.svelte';
	import { d, retry, st } from '../../lib/components/analisis/data.svelte';
	import Hujan from '../../lib/components/analisis/Hujan.svelte';
	import Meteogram from '../../lib/components/analisis/Meteogram.svelte';
	import Ringkas from '../../lib/components/analisis/Ringkas.svelte';
	import Stasiun from '../../lib/components/analisis/Stasiun.svelte';
	import Sumber from '../../lib/components/analisis/Sumber.svelte';
	import Uji from '../../lib/components/analisis/Uji.svelte';
	import { view } from '../../lib/components/analisis/view.svelte';
	import { COVERAGE } from '../../lib/copy';
	import { app } from '../../lib/state/app.svelte';
	import { isLead, LEAD_LABEL, NOT_BUILT, notBuilt } from '../../lib/util/analysis';
	import { download, fileName } from '../../lib/util/csv';
	import { fmtAgo, fmtDayClock, fmtStamp } from '../../lib/util/time';
	import { mergeSearch } from '../../lib/util/urlstate';

	onMount(() => {
		const lead = new URLSearchParams(location.search).get('lead');
		if (isLead(lead)) view.lead = lead;
		app.setAnalysisActive(true);
		return () => {
			app.setAnalysisActive(false);
			view.hoverT = null;
		};
	});

	/** tanpa stasiun yang bisa mewakili, bagian 10–15 diganti satu keterangan */
	const bare = $derived(!!d.a && d.a.verification === null);
	const INDEX: Array<[string, string]> = [
		['status', 'Lokasi dan status'],
		['peringatan', 'Peringatan dini'],
		['sekarang', 'Keadaan sekarang'],
		['meteogram', 'Meteogram'],
		['jam', 'Tabel jam per jam'],
		['blok', 'Hujan 3 jam'],
		['harian', 'Harian per model'],
		['angin', 'Angin'],
		['perubahan', 'Perubahan prakiraan'],
		['bobot', 'Bobot, bias, kalibrasi'],
		['skor', 'Skor lengkap'],
		['uji', 'Uji keunggulan'],
		['keandalan', 'Keandalan peluang'],
		['galat', 'Pola galat'],
		['keyakinan', 'Keyakinan'],
		['stasiun', 'Pola stasiun'],
		['riwayat', 'Riwayat harian'],
		['sumber', 'Sumber dan run'],
		['data', 'Isi basis data'],
		['lokasi', 'Semua lokasi'],
		['metode', 'Metode, belum tersedia']
	];
	const index = $derived(
		INDEX.map(([id, text], i) => ({ id, text, no: String(i + 1) })).flatMap((x, i) => (!bare || i < 9 || i > 14 ? [x] : i === 9 ? [{ id: 'bobot', text: 'Ketepatan', no: '10–15' }] : []))
	);

	/* ---------- jangkar ---------- */
	let scroller = $state<HTMLElement | null>(null);
	let active = $state('status');
	function mark() {
		if (!scroller) return;
		const top = scroller.getBoundingClientRect().top + 80;
		let found = 'status';
		for (const el of scroller.querySelectorAll<HTMLElement>('[data-bagian]')) if (el.getBoundingClientRect().top <= top) found = el.id;
		if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) found = 'metode';
		active = found;
	}
	function jump(id: string, focus = true) {
		const el = document.getElementById(id);
		if (!el) return;
		el.scrollIntoView({ block: 'start' });
		if (focus) el.focus({ preventScroll: true });
	}
	function onIndex(e: MouseEvent, id: string) {
		if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
		e.preventDefault();
		jump(id);
		goto(`${location.pathname}${location.search}#${id}`, { shallow: true, replace: true, state: page.state }).catch(() => {});
	}
	$effect(() => {
		void index;
		document.querySelector<HTMLElement>(`.toc a[href="#${active}"]`)?.scrollIntoView({ block: 'nearest' });
	});
	// tautan langsung ke sebuah bagian: gulir sekali, setelah tinggi bagian di atasnya pasti
	let anchored = false;
	const settled = $derived(['forecast', 'compare', 'analysis'].every((k) => st(k as 'forecast').state !== 'loading'));
	$effect(() => {
		if (anchored || !settled) return;
		anchored = true;
		const id = location.hash.slice(1);
		if (INDEX.some(([x]) => x === id)) void tick().then(() => jump(id));
	});

	/* ---------- jarak prakiraan di URL ---------- */
	$effect(() => {
		if (!app.started) return;
		const lead = view.lead === 'd1' ? null : view.lead;
		const timer = setTimeout(() => {
			const next = mergeSearch(location.search, { lead });
			if (next === location.search) return;
			goto(`${location.pathname}${next}${location.hash}`, { shallow: true, replace: true, state: page.state }).catch(() => {});
		}, 60);
		return () => clearTimeout(timer);
	});

	/* ---------- keadaan halaman ---------- */
	const loc = $derived(app.location);
	const fa = $derived(st('analysis'));
	const fe = $derived(app.forecast.env);
	const ae = $derived(app.analysis.env);
	const staleKinds = $derived(
		(
			[
				['forecast', 'prakiraan'],
				['compare', 'perbandingan'],
				['scores', 'skor'],
				['history', 'riwayat'],
				['map', 'semua lokasi'],
				['analysis', 'rincian analisis']
			] as const
		).flatMap(([k, name]) => (st(k).state === 'stale' ? [name] : []))
	);
	const oldest = $derived(Math.min(...[fe?.generated_at, ae?.generated_at].filter((x): x is number => x !== undefined)));

	function saveJson() {
		if (!ae) return;
		download(fileName(ae.data.location_id, 'analisis', ae.generated_at, app.offsetS, 'json'), JSON.stringify(ae, null, '\t'), 'application/json');
	}
</script>

<svelte:head><title>Analisis {app.locationName(app.locationId)} · Clout</title></svelte:head>

<div class="page" bind:this={scroller} onscroll={mark}>
	<nav class="toc" aria-label="Bagian halaman">
		<ol>
			{#each index as x (x.id + x.no)}<li><a href="#{x.id}" aria-current={active === x.id ? 'location' : undefined} onclick={(e) => onIndex(e, x.id)}><span class="tnum">{x.no}</span>{x.text}</a></li>{/each}
		</ol>
	</nav>

	<div class="isi">
		<header class="kepala">
			<h1>Analisis {app.locationName(app.locationId)}</h1>
			{#if loc}<span class="cov" data-tier={loc.coverage}>{COVERAGE[loc.coverage].label}</span>{/if}
			<p class="umur tnum">
				{#if fe}Prakiraan dibuat {fmtStamp(fe.generated_at, app.offsetS)}{/if}{#if ae && fe && Math.abs(ae.generated_at - fe.generated_at) > 600}; rincian {fmtStamp(ae.generated_at, app.offsetS)} ({fmtAgo(app.now - ae.generated_at)}){/if}
			</p>
			<div class="alat">
				{#if app.cursorT !== null}<button class="btn quiet" onclick={() => app.selectTime(null)}>Lepas {fmtDayClock(app.cursorT, app.offsetS)}</button>{/if}
				<label title="Verifikasi menurut jarak prakiraan">Jarak <select bind:value={view.lead}>{#each ['d0', 'd1', 'd2'] as const as l (l)}<option value={l}>{LEAD_LABEL[l]}</option>{/each}</select></label>
				<label title="Bentuk angka dan pemisah pada berkas CSV">CSV <select bind:value={view.csv}><option value="titik">1.5 , (umum)</option><option value="koma">1,5 ; (Excel Indonesia)</option></select></label>
				<button class="btn" onclick={saveJson} disabled={!ae}>Unduh JSON</button>
			</div>
		</header>

		{#if !app.online}<p class="kabar" role="status">Tidak ada koneksi. Yang tampil adalah data tersimpan{Number.isFinite(oldest) ? ` dari ${fmtStamp(oldest, app.offsetS)}` : ''}.</p>{/if}
		{#if staleKinds.length}<p class="kabar" role="status">Data lama: {staleKinds.join(', ')} belum diperbarui sesuai jadwal. Umurnya ada di bagian 1.</p>{/if}
		{#if fe?.health.state === 'degraded'}<p class="kabar" role="status">{fe.health.message ?? 'Sebagian sumber data sedang bermasalah.'} Rinciannya di <a href="#sumber" onclick={(e) => onIndex(e, 'sumber')}>bagian 18</a>.</p>{/if}
		{#if fa.state === 'error' && fa.failure}
			<p class="kabar" role="status">
				{notBuilt(fa.failure) ? `${NOT_BUILT} Bagian yang tidak memerlukannya tetap tampil.` : `Rincian analisis tidak bisa dimuat. ${describeFailure(fa.failure)}`}
				<button class="btn quiet" onclick={retry('analysis')} disabled={fa.refreshing || !app.online}>Coba lagi</button>
			</p>
		{/if}

		<Ringkas />
		<Meteogram />
		<Hujan />
		<Angin />
		{#if bare}
			<Bagian id="bobot" no={10} title="Bobot, skor, uji, dan keyakinan (bagian 10–15)" status={fa} onretry={retry('analysis')}>
				<p class="teks">{d.a?.notes.verification}</p>
				<p class="teks">Karena itu semua model dibobot rata, dan angka hujan adalah porsi model yang memprakirakan hujan. Keyakinan tidak dihitung di lokasi ini.</p>
			</Bagian>
		{:else}
			<Bobot />
			<Uji />
		{/if}
		<Stasiun />
		<Sumber />
	</div>
</div>

<style>
	.page {
		display: grid;
		grid-template-columns: 196px minmax(0, 1fr);
		align-items: start;
		height: 100%;
		overflow-y: auto;
		background: var(--bg, var(--surface-2));
	}
	.toc {
		position: sticky;
		top: 0;
		max-height: 100%;
		overflow-y: auto;
		padding: 10px 6px 10px 10px;
		font-size: 12.5px;
	}
	.toc ol {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.toc a {
		display: flex;
		gap: 7px;
		padding: 3px 7px;
		border-radius: var(--radius);
		color: var(--ink-2);
		text-decoration: none;
	}
	.toc a span {
		min-width: 1.4em;
		text-align: right;
	}
	.toc a:hover {
		background: var(--surface);
		color: var(--ink);
	}
	.toc a[aria-current] {
		background: var(--nila-soft);
		color: var(--ink);
		font-weight: 650;
	}
	.isi {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 10px;
		max-width: 1660px;
		padding: 10px 14px 40px 4px;
	}
	.kepala {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 12px;
	}
	h1 {
		font-size: 19px;
		font-weight: 700;
	}
	.umur {
		font-size: 12px;
		color: var(--ink-2);
	}
	.alat {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-left: auto;
		font-size: 12.5px;
	}
	select {
		padding: 3px 6px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
	}
	.kabar {
		padding: 6px 12px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--warn-soft);
		font-size: 13px;
	}
	@media (max-width: 1000px) {
		.page {
			grid-template-columns: minmax(0, 1fr);
		}
		.toc {
			display: none;
		}
		.isi {
			padding-left: 14px;
		}
	}
</style>
