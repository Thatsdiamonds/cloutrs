<!--
  Peta Jatim–Jateng. MapLibre dimuat malas; bila WebGL tidak ada, pustaka gagal dimuat,
  atau gaya/ubin tidak bisa diambil, tampil daftar lokasi dengan nilai yang sama.
  Titik lokasi adalah tombol HTML (bisa difokus keyboard) yang diperbarui di tempat
  saat slider waktu digeser; peta tidak pernah dibuat ulang karena data berubah.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { FALLBACK_BBOX } from '../api/guards';
	import type { Alert } from '../api/types';
	import type { Engine, MapFailure } from '../map/engine';
	import { clampIndex, pointViews, SKILL_TEXT, VARIABLE_META, type PointView } from '../map/points';
	import { app } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { describeFailure } from '../api/failure';
	import { pct } from '../util/format';
	import { rampInk } from '../util/series';
	import { fmtDayClock, fmtStamp } from '../util/time';
	import PickNote from './PickNote.svelte';

	type Mode = 'pending' | 'map' | 'fallback';
	const FAIL_TEXT: Record<MapFailure | 'webgl' | 'load', string> = {
		webgl: 'Peramban ini tidak menyediakan WebGL, jadi peta tidak bisa digambar.',
		load: 'Pustaka peta tidak berhasil dimuat.',
		init: 'Peta gagal disiapkan.',
		style: 'Gaya peta dasar tidak bisa diambil dari OpenFreeMap.',
		tiles: 'Ubin peta dasar tidak bisa diambil dari OpenFreeMap.',
		context: 'Kartu grafis menghentikan peta.'
	};

	let container = $state<HTMLDivElement | null>(null);
	let mode = $state<Mode>('pending');
	let failure = $state<keyof typeof FAIL_TEXT | null>(null);
	let engine = $state.raw<Engine | null>(null);
	let attempt = 0;
	let alertsPop = $state<HTMLElement | null>(null);
	/** peringatan dini yang poligonnya memuat koordinat ketukan terakhir */
	let tapAlerts = $state.raw<{ lat: number; lon: number; ids: string[] } | null>(null);

	const data = $derived(app.map.data);
	const status = $derived(panelStatus(app.map.view, app.now, (e) => e.data.points.length === 0));
	const idx = $derived(data ? clampIndex(data, app.rangeH, app.timeIndex) : 0);
	const points = $derived<PointView[]>(data ? pointViews(data, idx, app.variable) : []);
	const meta = $derived(VARIABLE_META[app.variable]);
	const bbox = $derived(data?.bbox ?? app.locations.data?.bbox ?? FALLBACK_BBOX);
	const timeText = $derived(data && data.times.length ? fmtDayClock(data.times[idx], app.offsetS) : '');

	const alerts = $derived<Alert[]>((app.alerts.data?.alerts ?? []).filter((a) => a.expires === null || a.expires > app.now));
	const tap = $derived(app.tapInfo);
	const alertsAtTap = $derived(tap && !tap.onPoint && tapAlerts && tapAlerts.lat === tap.lat && tapAlerts.lon === tap.lon ? alerts.filter((a) => tapAlerts!.ids.includes(a.id)) : []);
	// peringatan di titik ketukan ditaruh paling atas pada daftar rincian
	const alertsOrdered = $derived(alertsAtTap.length ? [...alertsAtTap, ...alerts.filter((a) => !alertsAtTap.includes(a))] : alerts);
	const alertsFailed = $derived(app.alerts.view.failure !== null && app.alerts.view.snap === null);

	function webglOk(): boolean {
		try {
			const c = document.createElement('canvas');
			return !!(c.getContext('webgl2') || c.getContext('webgl'));
		} catch {
			return false;
		}
	}

	function cssVar(name: string): string {
		return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#f18a59';
	}

	function toFallback(why: keyof typeof FAIL_TEXT, detail = '') {
		if (detail) console.warn('[peta]', why, detail);
		engine?.destroy();
		engine = null;
		failure = why;
		mode = 'fallback';
	}

	async function init() {
		const mine = ++attempt;
		mode = 'pending';
		failure = null;
		if (app.faults.faults.has('nomap') || !webglOk()) return toFallback('webgl');
		let mod: typeof import('../map/engine');
		try {
			mod = await import('../map/engine');
		} catch (e) {
			return toFallback('load', String(e));
		}
		if (mine !== attempt || !container) return;
		try {
			const dark = matchMedia('(prefers-color-scheme: dark)');
			const created = mod.createEngine({
				container,
				bbox,
				dark: dark.matches,
				styleUrl: app.faults.faults.has('notiles') ? 'https://tiles.invalid/styles/none' : undefined,
				reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
				alertColor: cssVar('--serious'),
				onReady: () => {
					if (mine === attempt) mode = 'map';
				},
				onFail: (why, detail) => {
					if (mine === attempt) toFallback(why, detail);
				},
				// Aturan ketukan: selalu memilih titik data terdekat. Bila ketukan jatuh di dalam poligon
				// peringatan dini, keterangan pilihan menampilkan tombol untuk membuka rinciannya.
				onMove: declutter,
				onTap: (lon, lat, alertIds) => {
					tapAlerts = { lat, lon, ids: alertIds };
					app.pickAt(lat, lon);
				}
			});
			created.setAlerts(alerts);
			engine = created;
		} catch (e) {
			toFallback('init', String(e));
		}
	}

	onMount(() => {
		void init();
		const dark = matchMedia('(prefers-color-scheme: dark)');
		const onScheme = () => engine?.setDark(dark.matches, cssVar('--serious'));
		dark.addEventListener('change', onScheme);
		return () => {
			attempt++;
			dark.removeEventListener('change', onScheme);
			engine?.destroy();
			engine = null;
		};
	});

	// data berubah -> perbarui sumber di tempat
	$effect(() => {
		engine?.setAlerts(alerts);
	});
	// penanda koordinat yang diketuk, supaya jelas jarak itu diukur dari mana
	$effect(() => {
		engine?.setPin(tap && !tap.onPoint ? { lon: tap.lon, lat: tap.lat } : null);
	});
	let lastBbox = '';
	$effect(() => {
		const key = bbox.join(',');
		if (engine && lastBbox && key !== lastBbox) engine.setBbox(bbox);
		lastBbox = key;
	});

	/** Menempelkan elemen ke peta sebagai marker; dilepas saat elemen hilang atau koordinat berubah. */
	function pin(lon: number, lat: number) {
		return (node: HTMLElement) => {
			const m = engine?.addMarker(node, lon, lat);
			queueDeclutter();
			return () => m?.remove();
		};
	}

	/**
	 * Nama titik yang bertumpuk disembunyikan (lingkarannya tetap terlihat dan bisa diketuk).
	 * Urutan prioritas: titik terpilih, lalu urutan daftar. Nama muncul lagi begitu peta diperbesar.
	 */
	function declutter() {
		if (!container) return;
		const items = [...container.querySelectorAll<HTMLElement>('button.pt')];
		items.sort((a, b) => Number(b.classList.contains('sel')) - Number(a.classList.contains('sel')));
		const kept: DOMRect[] = [];
		for (const el of items) {
			const name = el.querySelector<HTMLElement>('.name');
			if (!name) continue;
			delete el.dataset.crowded;
			const r = name.getBoundingClientRect();
			if (r.width === 0) continue;
			const hit = kept.some((k) => r.left < k.right - 2 && r.right > k.left + 2 && r.top < k.bottom - 2 && r.bottom > k.top + 2);
			if (hit) el.dataset.crowded = '';
			else kept.push(r);
		}
	}
	let declutterFrame = 0;
	function queueDeclutter() {
		if (declutterFrame) return;
		declutterFrame = requestAnimationFrame(() => {
			declutterFrame = 0;
			declutter();
		});
	}
	// pilihan berubah: prioritas nama ikut berubah
	$effect(() => {
		void app.locationId;
		void points;
		if (engine) queueDeclutter();
	});

	/**
	 * Titik yang berdekatan bisa saling menutupi pada zoom awal. Untuk klik penunjuk, yang dipilih
	 * adalah titik yang lingkarannya paling dekat dengan posisi klik, bukan elemen yang kebetulan di atas.
	 */
	function clickPoint(e: MouseEvent, id: string) {
		let best = id;
		if (e.detail !== 0 && container) {
			let bestD = Infinity;
			for (const el of container.querySelectorAll<HTMLElement>('button.pt')) {
				const r = el.querySelector('.disc')?.getBoundingClientRect();
				if (!r || !el.dataset.id) continue;
				const d = Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY);
				if (d < bestD) {
					bestD = d;
					best = el.dataset.id;
				}
			}
		}
		tapAlerts = null;
		app.pickPoint(best);
	}

	function label(p: PointView): string {
		const parts = [p.name, p.valueText];
		if (p.confidence !== null) parts.push(`keyakinan ${pct(p.confidence)}`);
		parts.push(p.verified ? (p.skill ? `skor 30 hari ${SKILL_TEXT[p.skill]}` : 'skor belum tersedia') : 'belum terverifikasi, bobot pinjaman');
		return parts.join(', ');
	}

	function toggleConfidence() {
		app.showConfidence = !app.showConfidence;
		app.savePrefs();
	}
</script>

{#snippet dot(p: PointView, onMap: boolean)}
	<button
		class={['pt', { sel: p.id === app.locationId, unverified: !p.verified }]}
		data-skill={p.skill ?? 'none'}
		style:--fill={p.cls > 0 ? `var(--${p.ramp}${p.cls})` : 'var(--r0)'}
		style:--fg={p.cls > 0 ? rampInk(p.cls) : 'var(--ink-2)'}
		style:--conf={p.confidence ?? 0}
		aria-label={label(p)}
		aria-pressed={p.id === app.locationId}
		data-id={p.id}
		onclick={(e) => (onMap ? clickPoint(e, p.id) : app.setLocation(p.id))}
	>
		{#if app.showConfidence && p.confidence !== null}<span class="gauge" aria-hidden="true"></span>{/if}
		{#if app.variable === 'angin' && p.wd !== null}<span class="wind" style:rotate="{p.wd}deg" aria-hidden="true"></span>{/if}
		<span class="disc tnum">{p.text}</span>
		<span class="name narrow">{p.name.split(',')[0]}{#if !p.verified}<span class="q" aria-hidden="true">?</span>{/if}</span>
	</button>
{/snippet}

<div class="wrap">
	{#if mode !== 'fallback'}
		<div class="canvas" bind:this={container} role="application" aria-label="Peta Jawa Timur dan Jawa Tengah"></div>
		{#if mode === 'pending'}
			<div class="veil" role="status"><span class="skeleton"></span><span class="veil-text">Memuat peta…</span></div>
		{/if}
		{#if engine}
			<div class="holder">
				{#each points as p (p.id)}
					<div {@attach pin(p.lon, p.lat)}>{@render dot(p, true)}</div>
				{/each}
			</div>
		{/if}
	{:else}
		<div class="fallback">
			<p class="fb-note" role="status">
				<strong>Peta tidak tersedia.</strong>
				{failure ? FAIL_TEXT[failure] : ''} Nilai tiap lokasi tetap bisa dibaca di bawah ini.
				<button class="btn quiet" onclick={init}>Coba muat peta lagi</button>
			</p>
			<ul class="fb-list">
				{#each points as p (p.id)}
					<li>
						{@render dot(p, false)}
						<div class="fb-text">
							<span class="fb-name">{p.name}</span>
							<span>{p.valueText}{#if p.confidence !== null}, keyakinan {pct(p.confidence)}{/if}</span>
							{#if !p.verified}
								<span class="flag">Belum terverifikasi</span>
							{:else if p.skill}
								<span class="fb-skill">Skor 30 hari: {SKILL_TEXT[p.skill]}</span>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	<!-- status data titik: tidak menutupi peta -->
	{#if status.state === 'loading'}
		<p class="chip top" role="status">Memuat data lokasi…</p>
	{:else if status.state === 'error'}
		<p class="chip top err" role="alert">
			Data peta tidak bisa dimuat. {status.failure ? describeFailure(status.failure) : ''}
			<button class="btn quiet" onclick={app.map.retry} disabled={status.refreshing}>Coba lagi</button>
		</p>
	{:else if status.state === 'empty'}
		<p class="chip top" role="status">{status.message ?? 'Belum ada data untuk titik-titik peta.'}</p>
	{:else if status.state === 'stale'}
		<p class="chip top warn" role="status">
			Data peta lama{status.generatedAt ? `, dibuat ${fmtStamp(status.generatedAt, status.offsetS)}` : ''}.
			<button class="btn quiet" onclick={app.map.retry} disabled={status.refreshing}>Coba lagi</button>
		</p>
	{/if}

	<div class="alerts">
		{#if alerts.length > 0}
			<button class="chip alert-btn" popovertarget="alerts-pop">
				<span class="tri" aria-hidden="true"></span>
				{alerts.length} peringatan dini BMKG
			</button>
		{:else if alertsFailed}
			<span class="chip">Peringatan dini BMKG tidak bisa dimuat</span>
		{/if}
		<div id="alerts-pop" popover class="alerts-pop" bind:this={alertsPop}>
			<h2>Peringatan dini BMKG</h2>
			<ul>
				{#each alertsOrdered as a (a.id)}
					<li>
						{#if alertsAtTap.includes(a)}<p class="a-here"><span class="flag">Di titik yang Anda ketuk</span></p>{/if}
						<p class="a-head">{a.headline}</p>
						<p class="a-meta">
							{#if a.onset !== null}Mulai {fmtStamp(a.onset, app.offsetS)}.{/if}
							{#if a.expires !== null}Berakhir {fmtStamp(a.expires, app.offsetS)}.{/if}
						</p>
						{#if a.areas.length}<p class="a-areas">{a.areas.slice(0, 12).join(', ')}{a.areas.length > 12 ? ` dan ${a.areas.length - 12} wilayah lain` : ''}</p>{/if}
						{#if a.description}<p class="a-desc">{a.description}</p>{/if}
						{#if a.source_url}<a href={a.source_url} target="_blank" rel="noopener noreferrer">Sumber BMKG</a>{/if}
					</li>
				{/each}
			</ul>
		</div>
	</div>

	{#if app.picked}
		<div class="chip picked">
			<PickNote compact />
			{#if alertsAtTap.length > 0}
				<button class="btn quiet" popovertarget="alerts-pop">{alertsAtTap.length} peringatan dini di titik ketukan</button>
			{/if}
		</div>
	{/if}

	<div class="legend">
		<div class="lg-row">
			<span class="lg-title">{meta.legend}{timeText ? `, ${timeText}` : ''}</span>
		</div>
		<div class="ramp" aria-hidden="true">
			{#each [1, 2, 3, 4, 5, 6] as c (c)}<span style:background="var(--{meta.ramp}{c})"></span>{/each}
		</div>
		<div class="ticks narrow" aria-hidden="true">
			{#each meta.ticks as t (t)}<span>{t}</span>{/each}
		</div>
		<ul class="rings">
			<li><span class="ring" data-skill="baik"></span>Skor baik</li>
			<li><span class="ring" data-skill="sedang"></span>sedang</li>
			<li><span class="ring" data-skill="lemah"></span>lemah</li>
			<li><span class="ring unverified"></span>belum terverifikasi</li>
		</ul>
		<label class="conf">
			<input type="checkbox" checked={app.showConfidence} onchange={toggleConfidence} />
			Lapisan keyakinan <span class="exp">(eksperimental)</span>
		</label>
	</div>
</div>

<style>
	.wrap {
		position: relative;
		flex: 1;
		min-height: 0;
		background: var(--surface-2);
		overflow: hidden;
	}
	.canvas {
		position: absolute;
		inset: 0;
		z-index: 1; /* di atas tabir pemuatan: titik lokasi sudah terbaca sebelum peta dasar selesai */
	}
	.holder {
		display: none;
	}
	.veil {
		position: absolute;
		inset: 0;
		z-index: 0;
		display: grid;
		place-items: center;
		pointer-events: none;
	}
	.veil .skeleton {
		position: absolute;
		inset: 0;
		border-radius: 0;
	}
	.veil-text {
		position: relative;
		align-self: start;
		margin-top: 14px;
		padding: 2px 8px;
		border-radius: var(--radius);
		background: var(--surface);
		font-size: 13px;
		color: var(--ink-2);
	}

	/* ---- titik lokasi ---- */
	.pt {
		position: relative;
		display: grid;
		justify-items: center;
		gap: 3px;
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
		--ring: var(--ink-3);
	}
	.pt[data-skill='baik'] {
		--ring: var(--good);
	}
	.pt[data-skill='sedang'] {
		--ring: var(--warn);
	}
	.pt[data-skill='lemah'] {
		--ring: var(--serious);
	}
	.disc {
		display: grid;
		place-items: center;
		width: 38px;
		height: 38px;
		border-radius: 50%;
		border: 3px solid var(--ring);
		background: var(--fill);
		color: var(--fg);
		font-size: 14px;
		font-weight: 700;
		box-shadow: 0 0 0 2px var(--surface);
		transition: transform 0.12s;
	}
	.pt.unverified .disc {
		border-style: dashed;
		border-color: var(--soga);
	}
	.pt.sel .disc {
		transform: scale(1.16);
		box-shadow:
			0 0 0 2px var(--surface),
			0 0 0 4.5px var(--ink);
	}
	.pt:hover .disc {
		transform: scale(1.1);
	}
	.pt:focus-visible {
		outline: none;
	}
	.pt:focus-visible .disc {
		outline: 2px solid var(--nila);
		outline-offset: 5px;
	}
	.name {
		padding: 0 5px;
		border-radius: 3px;
		background: color-mix(in srgb, var(--surface) 88%, transparent);
		font-size: 12px;
		font-weight: 600;
		line-height: 1.35;
		white-space: nowrap;
	}
	.pt:global([data-crowded]) .name {
		visibility: hidden;
	}
	.pt.sel .name {
		background: var(--ink);
		color: var(--surface);
	}
	.q {
		margin-left: 3px;
		color: var(--soga);
		font-weight: 800;
	}
	.pt.sel .q {
		color: inherit;
	}
	/* cincin keyakinan: porsi yang terisi = keyakinan */
	.gauge {
		position: absolute;
		top: -7px;
		left: 50%;
		width: 52px;
		height: 52px;
		margin-left: -26px;
		border-radius: 50%;
		background: conic-gradient(var(--ink) calc(var(--conf) * 360deg), color-mix(in srgb, var(--ink) 16%, transparent) 0);
		-webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px));
		mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px));
		pointer-events: none;
	}
	/* panah kecil: arah asal angin */
	.wind {
		position: absolute;
		top: -9px;
		left: 50%;
		width: 0;
		height: 56px;
		margin-left: 0;
		transform-origin: 50% 28px;
		pointer-events: none;
	}
	.wind::before {
		content: '';
		position: absolute;
		top: -2px;
		left: -5px;
		border: 5px solid transparent;
		border-top: 9px solid var(--ink);
	}

	/* ---- chip di atas peta ---- */
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		padding: 5px 10px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
		font-size: 12.5px;
		box-shadow: var(--shadow);
	}
	.chip.top {
		position: absolute;
		top: 10px;
		left: 50%;
		transform: translateX(-50%);
		max-width: calc(100% - 120px);
		z-index: 3;
	}
	.chip.warn {
		background: var(--warn-soft);
	}
	.chip.err {
		background: var(--crit-soft);
		border-color: var(--crit);
	}
	.chip .btn {
		min-height: 22px;
		white-space: nowrap;
	}
	.chip.picked {
		position: absolute;
		left: 236px;
		bottom: 40px;
		z-index: 3;
		max-width: calc(100% - 300px);
		flex-wrap: wrap;
		gap: 2px 10px;
	}
	/* penanda koordinat yang diketuk (elemennya dibuat oleh mesin peta) */
	:global(.clout-tap-pin) {
		width: 14px;
		height: 14px;
		border-radius: 50%;
		border: 3px solid var(--nila);
		background: var(--surface);
		box-shadow: 0 0 0 2px var(--surface);
		pointer-events: none;
	}
	.alerts {
		position: absolute;
		top: 10px;
		left: 10px;
		z-index: 3;
	}
	.alert-btn {
		cursor: pointer;
		font-weight: 650;
		border-color: var(--serious);
	}
	.tri {
		width: 0;
		height: 0;
		border: 6px solid transparent;
		border-top: 0;
		border-bottom: 11px solid var(--serious);
	}
	.alerts-pop {
		position: fixed;
		inset: calc(var(--topbar-h) + 52px) auto auto 12px;
		width: min(400px, calc(100vw - 24px));
		max-height: 60dvh;
		overflow: auto;
		margin: 0;
		padding: 14px 16px;
		border: 1px solid var(--line-strong);
		border-radius: 6px;
		background: var(--surface);
		color: var(--ink);
		box-shadow: var(--shadow);
	}
	.alerts-pop h2 {
		font-size: 15px;
		margin-bottom: 8px;
	}
	.alerts-pop ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 12px;
	}
	.alerts-pop li {
		padding-left: 10px;
		border-left: 3px solid var(--serious);
		font-size: 13px;
	}
	.a-here {
		margin-bottom: 4px;
	}
	.a-head {
		font-weight: 650;
	}
	.a-meta,
	.a-areas {
		color: var(--ink-2);
		font-size: 12.5px;
	}
	.a-desc {
		margin-top: 4px;
	}

	/* ---- legenda ---- */
	.legend {
		position: absolute;
		left: 10px;
		bottom: 10px;
		z-index: 3;
		width: 214px;
		padding: 9px 11px 10px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: color-mix(in srgb, var(--surface) 94%, transparent);
		font-size: 12px;
		box-shadow: var(--shadow);
	}
	.lg-title {
		font-weight: 650;
	}
	.ramp {
		display: grid;
		grid-template-columns: repeat(6, 1fr);
		gap: 2px;
		margin-top: 6px;
	}
	.ramp span {
		height: 8px;
		border-radius: 1px;
	}
	.ticks {
		display: flex;
		justify-content: space-between;
		color: var(--ink-2);
		font-size: 11.5px;
		margin-top: 2px;
	}
	.rings {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: 3px 10px;
		margin: 8px 0 0;
		padding: 0;
		color: var(--ink-2);
	}
	.rings li {
		display: inline-flex;
		align-items: center;
		gap: 4px;
	}
	.ring {
		width: 11px;
		height: 11px;
		border-radius: 50%;
		border: 2.5px solid var(--ink-3);
	}
	.ring[data-skill='baik'] {
		border-color: var(--good);
	}
	.ring[data-skill='sedang'] {
		border-color: var(--warn);
	}
	.ring[data-skill='lemah'] {
		border-color: var(--serious);
	}
	.ring.unverified {
		border: 2px dashed var(--soga);
	}
	.conf {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 8px;
		padding-top: 7px;
		border-top: 1px solid var(--line);
		cursor: pointer;
	}
	.conf input {
		accent-color: var(--nila);
		margin: 0;
	}
	.exp {
		color: var(--ink-2);
	}

	/* ---- tanpa peta ---- */
	.fallback {
		position: absolute;
		inset: 0;
		overflow: auto;
		padding: 54px 16px 150px;
	}
	.fb-note {
		max-width: 640px;
		padding: 10px 12px;
		margin-bottom: 14px;
		border-radius: var(--radius);
		background: var(--warn-soft);
		font-size: 13.5px;
	}
	.fb-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
		gap: 10px;
	}
	.fb-list li {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
	}
	.fb-list :global(.name) {
		display: none;
	}
	.fb-text {
		display: grid;
		gap: 2px;
		justify-items: start;
		font-size: 13px;
		color: var(--ink-2);
	}
	.fb-name {
		font-weight: 650;
		font-size: 14px;
		color: var(--ink);
	}

	@media (max-width: 760px) {
		/* ponsel: legenda menjadi satu baris tipis di tepi atas peta, tidak menutupi titik */
		.legend {
			top: 44px;
			bottom: auto;
			left: 8px;
			right: 56px;
			width: auto;
			display: grid;
			grid-template-columns: auto minmax(40px, 1fr) auto;
			align-items: center;
			gap: 0 8px;
			padding: 5px 8px;
			font-size: 11.5px;
		}
		.ramp {
			margin-top: 0;
		}
		.ticks,
		.rings,
		.exp {
			display: none;
		}
		.conf {
			margin: 0;
			padding: 0;
			border: 0;
		}
		.chip.picked {
			left: 8px;
			bottom: 34px;
			max-width: calc(100% - 16px);
		}
		.chip.top {
			top: 84px;
			left: 10px;
			transform: none;
			max-width: calc(100% - 20px);
		}
	}
	:global(.maplibregl-ctrl-attrib) {
		font-family: var(--font);
		font-size: 11px;
	}
</style>
