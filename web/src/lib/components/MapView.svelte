<!--
  Peta Jatim–Jateng. MapLibre dimuat malas; bila WebGL tidak ada, pustaka gagal dimuat,
  atau gaya/ubin tidak bisa diambil, tampil daftar lokasi dengan nilai yang sama.
  Titik lokasi adalah tombol HTML (bisa difokus keyboard) yang diperbarui di tempat
  saat slider waktu digeser; peta tidak pernah dibuat ulang karena data berubah.
  Lapisan jangkauan observasi, stasiun, dan legenda mengikuti kosakata tiga tingkat dari lib/copy.ts.
-->
<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { expoOut } from 'svelte/easing';
	import { fade, fly } from 'svelte/transition';
	import { FALLBACK_BBOX } from '../api/guards';
	import type { Alert, Coverage } from '../api/types';
	import { alertsUnchecked, COVERAGE, MAP_TIME, rainProb, SKILL, TERMS } from '../copy';
	import { registerShortcuts, setMapKeysActive } from '../keys';
	import { coverageFeatures, NO_COVERAGE, tapDistance } from '../map/coverage';
	import type { Engine, MapFailure, MapTheme } from '../map/engine';
	import type { CamAction } from '../map/keycam';
	import { pointViews, VARIABLE_META, type PointView } from '../map/points';
	import { spreadOffsets, type ScreenPoint, type ScreenRect } from '../map/view';
	import { DUR, motionMs, onReducedMotionChange, reducedMotion } from '../motion';
	import { app } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { describeFailure } from '../api/failure';
	import { num, pct } from '../util/format';
	import { nearest } from '../util/geo';
	import { rampInk } from '../util/series';
	import { fmtDayClock, fmtSince, fmtStamp, zoneLabel } from '../util/time';
	import { blockLabel, hourSpanLabel, nearestSample, unwrapAngle } from '../util/timepos';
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
	let legendEl = $state<HTMLElement | null>(null);
	let controlsEl = $state<HTMLElement | null>(null);
	let legendWanted = $state(true);
	/** tanpa peta tidak ada lapisan yang perlu dijelaskan, dan legenda penuh hanya menutupi daftarnya */
	const legendOpen = $derived(legendWanted && mode !== 'fallback');
	/** mode halus kamera (Alt) sedang menyala */
	let fine = $state(false);
	/** tempat di bawah penunjuk yang sedang diam */
	let hover = $state.raw<{ lon: number; lat: number; x: number; y: number } | null>(null);
	/** peringatan dini yang poligonnya memuat koordinat klik terakhir */
	let tapAlerts = $state.raw<{ lat: number; lon: number; ids: string[] } | null>(null);

	const data = $derived(app.map.data);
	const status = $derived(panelStatus(app.map.view, app.now, (e) => e.data.points.length === 0));
	const pos = $derived(app.mapShown);
	/** waktu sedang berjalan di antara dua jam data: nilai titik berubah tiap bingkai, tanpa transisi CSS */
	const live = $derived(app.playing || (pos !== null && pos.frac > 0));
	const points = $derived<PointView[]>(data && pos ? pointViews(data, pos, app.variable) : []);
	const byId = $derived(new Map(points.map((p) => [p.id, p])));
	/** jam data terdekat; tulisan (legenda, keterangan titik) hanya berubah bersama jam ini */
	const hour = $derived(data && pos ? nearestSample(pos, data.times.length) : 0);
	const texts = $derived(new Map((data ? pointViews(data, hour, app.variable) : []).map((p) => [p.id, describe(p)])));
	/** Letak titik. Kunci teksnya menahan perubahan, jadi marker tidak dipasang ulang ketika hanya nilainya yang berubah. */
	const spotKey = $derived((data?.points ?? []).map((p) => `${p.location_id}:${p.lon}:${p.lat}`).join('|'));
	const spots = $derived.by(() => {
		void spotKey;
		return untrack(() => (data?.points ?? []).map((p) => ({ id: p.location_id, lon: p.lon, lat: p.lat })));
	});
	const meta = $derived(VARIABLE_META[app.variable]);
	const bbox = $derived(data?.bbox ?? app.locations.data?.bbox ?? FALLBACK_BBOX);
	const stamp = $derived(data?.times[hour] ?? null);
	// peluang hujan berlaku untuk blok 3 jam, suhu dan angin untuk satu jam
	const timeText = $derived.by(() => {
		if (stamp === null || !data) return '';
		const running = (app.followingNow || app.mapMissesSelection) && app.coversNow(data.times);
		return `${app.variable === 'hujan' ? blockLabel(stamp, app.offsetS) : running ? hourSpanLabel(stamp, app.offsetS) : fmtDayClock(stamp, app.offsetS)} ${zoneLabel(app.offsetS)}`;
	});

	const alerts = $derived<Alert[]>((app.alerts.data?.alerts ?? []).filter((a) => a.expires === null || a.expires > app.now));
	const tap = $derived(app.tapInfo);
	const alertsAtTap = $derived(tap && !tap.onPoint && tapAlerts && tapAlerts.lat === tap.lat && tapAlerts.lon === tap.lon ? alerts.filter((a) => tapAlerts!.ids.includes(a.id)) : []);
	// peringatan di tempat yang diklik ditaruh paling atas pada daftar rincian
	const alertsOrdered = $derived(alertsAtTap.length ? [...alertsAtTap, ...alerts.filter((a) => !alertsAtTap.includes(a))] : alerts);
	const alertsDrawn = $derived(alerts.some((a) => a.polygons.length > 0));
	const alertsFailed = $derived(app.alerts.view.failure !== null && app.alerts.view.snap === null);

	/** daftar yang kosong dari umpan yang belum tercek tidak boleh terbaca sebagai "tidak ada peringatan" */
	const alertsStale = $derived.by(() => {
		const { checked, since } = app.alertFeed;
		if (checked || app.alerts.view.snap === null) return null;
		return alertsUnchecked(since === null ? null : fmtSince(since, app.now, app.offsetS));
	});

	const TIERS: Coverage[] = ['observed', 'derived', 'none'];
	const RING_TITLE = { hujan: 'hujan harian', suhu: 'suhu' } as const;
	const RING_RULE = {
		hujan: 'Ambang sementara, skor Brier hujan harian: baik ≤ 0,15, lemah > 0,25. Abu-abu bila tidak lebih baik daripada klimatologi. Peluang per blok 3 jam di lingkarannya tidak ikut dinilai: di stasiun mana pun belum terbukti lebih baik daripada klimatologi.',
		suhu: 'Ambang sementara, selisih suhu rata-rata: baik ≤ 1,0 °C, lemah > 1,5 °C.'
	} as const;

	const coverageData = $derived(app.locations.data ? coverageFeatures(app.stations, app.coverageRadii) : NO_COVERAGE);
	const hoverInfo = $derived.by(() => {
		if (!hover) return null;
		const hit = nearest(app.locationList, hover.lat, hover.lon);
		if (!hit) return null;
		return { name: hit.point.name, dist: tapDistance(hit.km, app.coverageKm).text, tier: app.coverageAt(hover.lat, hover.lon)?.tier ?? null };
	});

	function webglOk(): boolean {
		try {
			const c = document.createElement('canvas');
			return !!(c.getContext('webgl2') || c.getContext('webgl'));
		} catch {
			return false;
		}
	}

	function cssVar(name: string): string {
		return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
	}

	function theme(): MapTheme {
		return { alert: cssVar('--alert'), coverage: cssVar('--ink-2'), link: cssVar('--nila') };
	}

	function toFallback(why: keyof typeof FAIL_TEXT, detail = '') {
		if (detail) console.warn('[peta]', why, detail);
		engine?.destroy();
		engine = null;
		hover = null;
		fine = false;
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
				reducedMotion: reducedMotion(),
				theme: theme(),
				onReady: () => {
					if (mine === attempt) mode = 'map';
				},
				onFail: (why, detail) => {
					if (mine === attempt) toFallback(why, detail);
				},
				onZoom: arrange,
				onHover: (at) => (hover = at),
				onFine: (on) => (fine = on),
				// Klik selalu memilih lokasi terdekat. Bila kliknya jatuh di dalam poligon peringatan
				// dini, keterangan pilihan menampilkan tombol untuk membuka rinciannya.
				onTap: (lon, lat, alertIds) => {
					tapAlerts = { lat, lon, ids: alertIds };
					app.pickAt(lat, lon);
				}
			});
			engine = created;
		} catch (e) {
			toFallback('init', String(e));
		}
	}

	onMount(() => {
		void init();
		const dark = matchMedia('(prefers-color-scheme: dark)');
		const onScheme = () => engine?.setDark(dark.matches, theme());
		dark.addEventListener('change', onScheme);
		const offMotion = onReducedMotionChange((on) => engine?.setReducedMotion(on));
		return () => {
			attempt++;
			offMotion();
			dark.removeEventListener('change', onScheme);
			engine?.destroy();
			engine = null;
		};
	});

	// data berubah -> perbarui sumber di tempat
	$effect(() => {
		engine?.setAlerts(alerts);
	});
	$effect(() => {
		engine?.setCoverage(coverageData, app.showCoverage);
	});
	// penanda tempat yang diklik, dengan garis ke lokasi yang angkanya dipakai
	$effect(() => {
		if (!engine) return;
		const to = tap && !tap.onPoint ? app.locationList.find((l) => l.id === tap.locationId) : undefined;
		engine.setPin(tap && !tap.onPoint ? { lon: tap.lon, lat: tap.lat } : null, to && tap ? { lon: to.lon, lat: to.lat, text: tapDistance(tap.km, app.coverageKm).text } : undefined);
	});

	// papan ketik: peta memiliki tombolnya hanya selama petanya benar-benar ada
	$effect(() => {
		if (!engine) return;
		setMapKeysActive(true);
		const off = registerShortcuts([
			{ id: 'peta.geser', keys: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], label: 'Geser peta selama ditahan', group: 'peta', order: 1 },
			{ id: 'peta.zoom', keys: ['Plus', 'Minus'], label: 'Perbesar atau perkecil selama ditahan', group: 'peta', order: 2 },
			{ id: 'peta.halus', keys: 'Alt', caps: ['Alt', '+', '← → ↑ ↓ + −'], label: 'Mode halus: gerak dan perbesaran lebih pelan', group: 'peta', order: 3 },
			{ id: 'peta.awal', keys: 'Home', label: 'Kembali ke tampilan awal', group: 'peta', order: 4, action: 'Tampilan awal', run: () => engine?.resetView() }
		]);
		return () => {
			off();
			setMapKeysActive(false);
		};
	});

	// Lokasi yang dipilih tanpa mengklik peta (pemilih, tautan, tombol) dibawa ke dalam pandangan.
	// Setelah klik di peta kamera tidak digerakkan: tempat di bawah penunjuk tidak boleh lari.
	$effect(() => {
		void app.pickSeq;
		const id = app.locationId;
		const place = spots.find((s) => s.id === id);
		if (!engine || !place || !app.picked) return;
		untrack(() => {
			if (app.tap === null) engine?.reveal(place, spots.filter((s) => s.id !== id), obstacles());
		});
	});

	/** Kotak yang menutupi peta, relatif terhadap wadahnya. */
	function obstacles(): ScreenRect[] {
		if (!container) return [];
		const o = container.getBoundingClientRect();
		return [legendEl, controlsEl].flatMap((el) => {
			if (!el) return [];
			const r = el.getBoundingClientRect();
			return [{ left: r.left - o.left, top: r.top - o.top, right: r.right - o.left, bottom: r.bottom - o.top }];
		});
	}

	/** Tekanan yang lebih singkat dari ini dianggap satu klik: peta maju satu langkah penuh. */
	const CLICK_MS = 220;
	let zoomPress: { action: CamAction; at: number; fine: boolean } | null = null;
	const zoomDir = (a: CamAction): 1 | -1 => (a === 'zoomIn' ? 1 : -1);

	function zoomDown(e: PointerEvent, action: CamAction) {
		if (e.button !== 0) return;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		zoomPress = { action, at: performance.now(), fine: e.altKey };
		engine?.hold(action, true, e.altKey);
	}
	function zoomEnd(clicked: boolean) {
		const p = zoomPress;
		if (!p) return;
		zoomPress = null;
		engine?.hold(p.action, false);
		if (clicked && performance.now() - p.at < CLICK_MS) engine?.zoomStep(zoomDir(p.action), p.fine);
	}
	/** Enter dan Spasi pada tombol; klik penunjuk sudah ditangani saat ditekan. */
	function zoomKey(e: MouseEvent, action: CamAction) {
		if (e.detail === 0) engine?.zoomStep(zoomDir(action), e.altKey);
	}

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
			queueArrange();
			return () => m?.remove();
		};
	}

	/**
	 * Geseran lingkaran per lokasi, piksel layar. Lokasi yang berdempetan pada zoom ini disebar supaya
	 * semuanya terbaca dan bisa diklik; garis dan titik kecil menunjukkan letak yang sebenarnya.
	 */
	let shifts = $state.raw(new Map<string, ScreenPoint>());
	function arrange() {
		if (!engine) return;
		const at = spots.map((s) => engine!.project(s.lon, s.lat));
		const next = spreadOffsets(at);
		shifts = new Map(spots.map((s, i) => [s.id, next[i]]));
		void tick().then(declutter);
	}

	/**
	 * Nama titik yang bertumpuk disembunyikan (lingkarannya tetap terlihat dan bisa diklik).
	 * Urutan prioritas: titik terpilih, lalu urutan daftar. Nama muncul lagi begitu peta diperbesar,
	 * atau selama titiknya disorot.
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
	let arrangeFrame = 0;
	function queueArrange() {
		if (arrangeFrame) return;
		arrangeFrame = requestAnimationFrame(() => {
			arrangeFrame = 0;
			arrange();
		});
	}
	// pilihan berubah: prioritas nama ikut berubah
	$effect(() => {
		void app.locationId;
		void spots;
		if (engine) queueArrange();
	});

	/**
	 * Tepi dua lingkaran yang berdekatan bisa bersinggungan. Untuk klik penunjuk, yang dipilih adalah
	 * titik yang lingkarannya paling dekat dengan posisi klik, bukan elemen yang kebetulan di atas.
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
		// dipilih lewat papan ketik: bawa fokus ke perbandingannya
		if (e.detail === 0) app.revealCompare();
	}

	/** Keterangan lengkap sebuah titik untuk tooltip dan pembaca layar. */
	function describe(p: PointView): string {
		const parts = [p.name, p.valueText];
		if (p.confidence !== null) parts.push(`keyakinan jam ini ${pct(p.confidence)} (${TERMS.experimental})`);
		parts.push(COVERAGE[p.coverage].label.toLowerCase());
		if (p.coverage === 'observed') parts.push(p.skillText);
		return parts.join(', ');
	}

	/** Sudut panah angin yang sedang tampil per lokasi, supaya perputarannya selalu lewat busur terpendek. */
	const shownAngle = new Map<string, number>();
	function windAngle(id: string, wd: number): number {
		const prev = shownAngle.get(id);
		const next = prev === undefined ? wd : unwrapAngle(prev, wd);
		shownAngle.set(id, next);
		return next;
	}

	function toggleConfidence() {
		app.showConfidence = !app.showConfidence;
		app.savePrefs();
	}
	function toggleCoverage() {
		app.showCoverage = !app.showCoverage;
		app.savePrefs();
	}
</script>

{#snippet dot(p: PointView, onMap: boolean)}
	<button
		class={['pt', { sel: p.id === app.locationId, live, conf: app.showConfidence && p.confidence !== null }]}
		data-ring={p.ring}
		data-tier={p.coverage}
		style:--fill={p.cls > 0 ? `var(--${p.ramp}${p.cls})` : 'var(--r0)'}
		style:--fg={p.cls > 0 ? rampInk(p.cls) : 'var(--ink-2)'}
		style:--conf={app.showConfidence ? (p.confidence ?? 0) : 0}
		title={onMap ? texts.get(p.id) : undefined}
		aria-label={texts.get(p.id) ?? p.name}
		aria-pressed={p.id === app.locationId}
		data-id={p.id}
		onclick={(e) => (onMap ? clickPoint(e, p.id) : app.setLocation(p.id))}
	>
		<span class="gauge" aria-hidden="true"></span>
		{#if app.variable === 'angin' && p.wd !== null}<span class="wind" style:rotate="{windAngle(p.id, p.wd)}deg" aria-hidden="true"></span>{/if}
		<span class={['disc', 'tnum', { long: p.text.length > 2 && p.unit !== '' }]}>
			<span>{p.text}{#if p.unit}<span class="unit">{p.unit}</span>{/if}</span>
		</span>
		<span class="name narrow">{p.short}</span>
	</button>
{/snippet}

<div class="wrap">
	{#if mode !== 'fallback'}
		<div class="canvas" bind:this={container} role="application" aria-label="Peta Jawa Timur, Jawa Tengah, dan Yogyakarta"></div>
		{#if mode === 'pending'}
			<div class="veil" role="status"><span class="skeleton"></span><span class="veil-text">Memuat peta…</span></div>
		{/if}
		{#if engine}
			<div class="holder">
				{#if app.showCoverage}
					{#each app.stations as st (st.icao)}
						<div class="mk station" {@attach pin(st.lon, st.lat)}>
							<button class="st" aria-label="Stasiun pengamatan {st.name} ({st.icao}). Pilih lokasi terdekat." onclick={() => app.pickAt(st.lat, st.lon)}>
								<span class="st-mark" aria-hidden="true"></span>
								<span class="st-name narrow">Stasiun {st.name}</span>
							</button>
						</div>
					{/each}
				{/if}
				{#each spots as s (s.id)}
					<div class="mk" data-sel={s.id === app.locationId ? '' : undefined} {@attach pin(s.lon, s.lat)}>
						{const off = $derived(shifts.get(s.id) ?? { x: 0, y: 0 })}
						{const len = $derived(Math.hypot(off.x, off.y))}
						{#if len > 1}
							<span class="leader" style:width="{len}px" style:rotate="{Math.atan2(off.y, off.x)}rad" aria-hidden="true"></span>
						{/if}
						<div style:translate="{off.x}px {off.y}px">
							{#if byId.has(s.id)}{@render dot(byId.get(s.id) as PointView, true)}{/if}
						</div>
					</div>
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
							<span>{p.valueText}{#if p.confidence !== null}, keyakinan jam ini {pct(p.confidence)} ({TERMS.experimental}){/if}</span>
							<span class="cov" data-tier={p.coverage}>{COVERAGE[p.coverage].label}</span>
							{#if p.coverage === 'observed'}<span class="fb-skill">{p.skillText.charAt(0).toUpperCase() + p.skillText.slice(1)}</span>{/if}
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
			<button class="btn quiet" onclick={app.map.retry} disabled={status.refreshing || !app.online}>Coba lagi</button>
		</p>
	{:else if status.state === 'empty'}
		<p class="chip top" role="status">{status.message ?? 'Belum ada data untuk lokasi di peta.'}</p>
	{:else if status.state === 'stale'}
		<p class="chip top warn" role="status">
			Data peta lama{status.generatedAt ? `, dibuat ${fmtStamp(status.generatedAt, status.offsetS)}` : ''}.
			<button class="btn quiet" onclick={app.map.retry} disabled={status.refreshing || !app.online}>Coba lagi</button>
		</p>
	{/if}

	<div class="alerts">
		{#if alerts.length > 0}
			<button class="chip alert-btn" popovertarget="alerts-pop" out:fade={{ duration: motionMs(DUR.base) }}>
				<span class="tri" aria-hidden="true"></span>
				{alerts.length} peringatan dini BMKG
			</button>
		{:else if alertsFailed}
			<span class="chip">Peringatan dini BMKG tidak bisa dimuat</span>
		{:else if alertsStale}
			<span class="chip">{alertsStale}</span>
		{/if}
		<div id="alerts-pop" popover class="alerts-pop">
			<h2>Peringatan dini BMKG</h2>
			{#if alertsStale}<p class="a-meta">{alertsStale}; daftar ini bisa tidak lengkap.</p>{/if}
			<ul>
				{#each alertsOrdered as a (a.id)}
					<li>
						{#if alertsAtTap.includes(a)}<p class="a-here"><span class="flag">Di {TERMS.clickedPlace}</span></p>{/if}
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

	{#if app.picked && mode !== 'fallback'}
		<div class="chip picked" in:fly={{ y: 6, duration: motionMs(DUR.base), easing: expoOut }} out:fade={{ duration: motionMs(DUR.fast) }}>
			<PickNote compact />
			{#if alertsAtTap.length > 0}
				<button class="btn quiet" popovertarget="alerts-pop">{alertsAtTap.length} peringatan dini di {TERMS.clickedPlace}</button>
			{/if}
		</div>
	{/if}

	{#if engine}
		<div class="controls" bind:this={controlsEl}>
			<div class="ctrl-group" role="group" aria-label="Kontrol peta">
				<button
					aria-label="Perbesar peta"
					title="Perbesar (+). Tahan untuk terus memperbesar, Alt untuk pelan."
					onpointerdown={(e) => zoomDown(e, 'zoomIn')}
					onpointerup={() => zoomEnd(true)}
					onlostpointercapture={() => zoomEnd(false)}
					onclick={(e) => zoomKey(e, 'zoomIn')}
				>
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
				</button>
				<button
					aria-label="Perkecil peta"
					title="Perkecil (−). Tahan untuk terus memperkecil, Alt untuk pelan."
					onpointerdown={(e) => zoomDown(e, 'zoomOut')}
					onpointerup={() => zoomEnd(true)}
					onlostpointercapture={() => zoomEnd(false)}
					onclick={(e) => zoomKey(e, 'zoomOut')}
				>
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg>
				</button>
				<button aria-label="Tampilan awal" title="Tampilan awal (Home)" onclick={() => engine?.resetView()}>
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5" /><circle cx="8" cy="8" r="1.4" /></svg>
				</button>
			</div>
			<p class={['key-hint', { fine }]} aria-hidden="true">
				{#if fine}<strong>Mode halus</strong>{:else}Panah geser, + − zoom, Alt halus, Home tampilan awal{/if}
			</p>
		</div>
	{/if}

	{#if hover && hoverInfo}
		<div
			class={['hover-tip', { flip: container !== null && hover.x > container.clientWidth - 250, up: container !== null && hover.y > container.clientHeight - 90 }]}
			style:left="{hover.x}px"
			style:top="{hover.y}px"
			aria-hidden="true"
			in:fade={{ duration: motionMs(DUR.fast) }}
		>
			<span>Lokasi terdekat: <strong>{hoverInfo.name}</strong>, {hoverInfo.dist}</span>
			{#if hoverInfo.tier}<span class="hover-tier">Tempat ini: {COVERAGE[hoverInfo.tier].label.toLowerCase()}</span>{/if}
		</div>
	{/if}

	<section class={['legend', { closed: !legendOpen }]} aria-label="Legenda peta" bind:this={legendEl}>
		<div class="lg-main">
			<div class="lg-head">
				<span class="lg-title" title={app.variable === 'hujan' ? rainProb('verified').explain : undefined}>{meta.legend}</span>
				{#if mode !== 'fallback'}
					<button class="lg-toggle" aria-expanded={legendOpen} onclick={() => (legendWanted = !legendWanted)}>{legendOpen ? 'Ringkas' : 'Legenda'}</button>
				{/if}
			</div>
			{#if timeText}<p class="lg-time tnum">{timeText}{#if app.mapMissesSelection}, jam ini{/if}</p>{/if}
			<div class="ramp" aria-hidden="true">
				{#each [1, 2, 3, 4, 5, 6] as c (c)}<span style:background="var(--{meta.ramp}{c})"></span>{/each}
			</div>
			<div class="ticks narrow" aria-hidden="true">
				{#each meta.ticks as t (t)}<span>{t}</span>{/each}
			</div>
			{#if legendOpen}
				{#if app.variable === 'angin'}
					<p class="lg-row"><span class="wind-key" aria-hidden="true"></span>Panah kecil: arah asal angin</p>
					<p class="lg-row"><span class="ring" aria-hidden="true"></span>Rekam jejak angin belum diverifikasi</p>
				{:else}
					<p class="lg-sub" title={RING_RULE[app.variable]}>Cincin: rekam jejak {RING_TITLE[app.variable]} 30 hari <span class="exp">(heuristik)</span></p>
					<ul class="rings" title={RING_RULE[app.variable]}>
						<li><span class="ring" data-ring="baik"></span>{SKILL.baik}</li>
						<li><span class="ring" data-ring="sedang"></span>{SKILL.sedang}</li>
						<li><span class="ring" data-ring="lemah"></span>{SKILL.lemah}</li>
						{#if app.variable === 'hujan'}<li><span class="ring"></span>{SKILL.setara}</li>{/if}
					</ul>
				{/if}
			{/if}
		</div>
		{#if legendOpen}
			<div class="lg-more">
				<label class="lg-check">
					<input type="checkbox" name="jangkauan" checked={app.showCoverage} onchange={toggleCoverage} />
					Jangkauan observasi
				</label>
				<ul class="tiers">
					{#each TIERS as tier (tier)}
						<li title={COVERAGE[tier].explain + (tier === 'none' && app.variable === 'hujan' ? ' Persen hujannya porsi model yang memprakirakan hujan.' : '')}>
							<span class={['area', { off: !app.showCoverage }]} data-tier={tier} aria-hidden="true"><span class="ring" data-tier={tier}></span></span>
							<span>
								{COVERAGE[tier].label}
								<span class="lim tnum">{tier === 'observed' ? `≤ ${num(app.coverageRadii.observedKm, 0)} km` : tier === 'derived' ? `≤ ${num(app.coverageRadii.derivedKm, 0)} km` : `> ${num(app.coverageRadii.derivedKm, 0)} km`}</span>
							</span>
						</li>
					{/each}
					{#if app.showCoverage}
						<li><span class="area bare" aria-hidden="true"><span class="st-mark"></span></span>Stasiun pengamatan</li>
					{/if}
					{#if alertsDrawn}
						<li><span class="area alert-key" aria-hidden="true"></span>Peringatan dini BMKG</li>
					{/if}
				</ul>
				<label class="lg-check conf-row">
					<input type="checkbox" name="keyakinan" checked={app.showConfidence} onchange={toggleConfidence} />
					<span class="arc-key" aria-hidden="true"></span>
					<span>Busur: keyakinan per jam <span class="exp">({TERMS.experimental})</span></span>
				</label>
			</div>
		{/if}
	</section>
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
	/* urutan tumpukan: stasiun, titik, titik yang disorot, titik terpilih */
	.mk {
		z-index: 1;
	}
	.mk.station {
		z-index: 0;
	}
	.mk:hover,
	.mk:focus-within {
		z-index: 2;
	}
	.mk[data-sel] {
		z-index: 3;
	}
	/* dari letak lokasi yang sebenarnya (ujung bertitik) ke lingkarannya yang digeser */
	.leader {
		position: absolute;
		top: 50%;
		left: 50%;
		height: 0;
		margin-top: -0.75px;
		border-top: 1.5px solid var(--ink);
		transform-origin: 0 50%;
		pointer-events: none;
	}
	.leader::before {
		content: '';
		position: absolute;
		top: -4.25px;
		left: -3.5px;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--ink);
		box-shadow: 0 0 0 1.5px var(--surface);
	}
	/* kotak penanda tetap di letak aslinya; tanpa ini kotak kosongnya menutupi lingkaran tetangga yang digeser */
	.mk {
		pointer-events: none;
	}
	.pt {
		pointer-events: auto;
		position: relative;
		display: grid;
		justify-items: center;
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
		--ring: var(--ink-3);
		transition: --conf var(--dur-3) var(--ease-out-strong);
	}
	.pt[data-ring='baik'] {
		--ring: var(--good);
	}
	.pt[data-ring='sedang'] {
		--ring: var(--warn);
	}
	.pt[data-ring='lemah'] {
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
		line-height: 1;
		white-space: nowrap;
		box-shadow:
			0 0 0 2px var(--surface),
			0 0 0 2px transparent;
		transition:
			transform var(--dur-1) var(--ease-out),
			box-shadow var(--dur-2) var(--ease-out),
			background-color var(--dur-2) var(--ease-out),
			color var(--dur-2) var(--ease-out),
			border-color var(--dur-2) var(--ease-out);
	}
	.unit {
		margin-left: 0.5px;
		font-size: 0.68em;
		font-weight: 650;
	}
	.disc.long {
		font-size: 12px;
		font-stretch: 82%;
	}
	/* jangkauan observasi: bentuk garis cincin membedakan tingkatnya, bukan warna saja */
	.pt[data-tier='derived'] .disc {
		border-style: dashed;
		border-color: var(--soga);
	}
	.pt[data-tier='none'] .disc {
		border-style: dotted;
		border-color: var(--ink-3);
	}
	.pt:hover .disc {
		transform: scale(1.1);
	}
	.pt.sel .disc {
		transform: scale(1.16);
		box-shadow:
			0 0 0 2px var(--surface),
			0 0 0 4.5px var(--ink);
	}
	.pt:active .disc {
		transform: scale(1.04);
	}
	.pt:focus-visible {
		outline: none;
	}
	.pt:focus-visible .disc {
		outline: 2px solid var(--nila);
		outline-offset: 5px;
	}
	/* pemutaran: nilainya sendiri sudah bergerak tiap bingkai, transisi hanya akan membuatnya tertinggal */
	.pt.live,
	.pt.live .wind {
		transition: none;
	}
	.name,
	.st-name {
		padding: 0 5px;
		border-radius: 3px;
		background: color-mix(in srgb, var(--surface) 88%, transparent);
		font-size: 12px;
		font-weight: 600;
		line-height: 1.35;
		white-space: nowrap;
	}
	/* di luar aliran: lingkarannya sendiri yang berpusat tepat di koordinat lokasi */
	.name {
		position: absolute;
		top: 100%;
		left: 50%;
		translate: -50% 0;
		margin-top: 3px;
		transition:
			background-color var(--dur-1) var(--ease-out),
			color var(--dur-1) var(--ease-out);
	}
	.pt:global([data-crowded]):not(:hover, :focus-visible) .name {
		visibility: hidden;
	}
	.pt.sel .name {
		margin-top: 7px;
		background: var(--ink);
		color: var(--surface);
	}
	/* ruang untuk busur keyakinan dan panah angin di bawah lingkaran */
	.pt.conf .name {
		margin-top: 8px;
	}
	.pt.sel.conf .name {
		margin-top: 14px;
	}
	.pt:has(.wind) .name {
		margin-top: 11px;
	}
	.pt.sel:has(.wind) .name {
		margin-top: 17px;
	}

	/* ---- stasiun pengamatan ---- */
	.st {
		position: relative;
		display: grid;
		place-items: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: 0;
		background: none;
		cursor: pointer;
	}
	.st-mark {
		display: block;
		width: 9px;
		height: 9px;
		rotate: 45deg;
		border: 2px solid var(--ink);
		background: var(--surface);
	}
	.st-name {
		position: absolute;
		top: 100%;
		left: 50%;
		translate: -50% 0;
		background: var(--surface);
		opacity: 0;
		pointer-events: none;
		transition: opacity var(--dur-2) var(--ease-out);
	}
	.st:hover .st-name,
	.st:focus-visible .st-name {
		opacity: 1;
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
		background: conic-gradient(var(--nila) calc(var(--conf) * 360deg), color-mix(in srgb, var(--ink) 16%, transparent) 0);
		-webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px));
		mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3.5px));
		pointer-events: none;
	}
	.gauge {
		opacity: 0;
		transition: opacity var(--dur-2) var(--ease-out);
	}
	.pt.conf .gauge {
		opacity: 1;
	}
	/* di luar cincin pilihan, supaya keduanya terbaca sekaligus */
	.pt.sel .gauge {
		top: -13px;
		width: 64px;
		height: 64px;
		margin-left: -32px;
	}
	/* panah kecil: arah asal angin */
	.wind {
		transition: rotate var(--dur-3) var(--ease-out-strong);
		position: absolute;
		top: -9px;
		left: 50%;
		width: 0;
		height: 56px;
		margin-left: 0;
		transform-origin: 50% 28px;
		pointer-events: none;
		filter: drop-shadow(0 0 1px var(--surface)) drop-shadow(0 0 1px var(--surface));
	}
	/* di luar cincin pilihan */
	.pt.sel .wind {
		top: -15px;
		height: 68px;
		transform-origin: 50% 34px;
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
		left: 436px;
		bottom: 40px;
		z-index: 3;
		max-width: calc(100% - 446px);
		flex-wrap: wrap;
		gap: 2px 10px;
	}
	/* penanda tempat yang diklik; elemennya dibuat oleh mesin peta, animasinya di elemen dalam */
	:global(.clout-tap-pin) {
		z-index: 4;
		pointer-events: none;
	}
	:global(.clout-tap-pin span) {
		display: block;
		width: 14px;
		height: 14px;
		border-radius: 50%;
		border: 3px solid var(--nila);
		background: var(--surface);
		box-shadow: 0 0 0 2px var(--surface);
		transition: scale var(--dur-3) var(--ease-out-expo);
	}
	@starting-style {
		:global(.clout-tap-pin span) {
			scale: 0.4;
		}
	}
	:global(.clout-link-label) {
		z-index: 1;
		padding: 0 6px;
		border: 1px solid var(--nila);
		border-radius: 999px;
		background: var(--surface);
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		pointer-events: none;
	}

	/* ---- kontrol peta ---- */
	.controls {
		position: absolute;
		top: 10px;
		right: 10px;
		z-index: 3;
		display: grid;
		justify-items: end;
		gap: 6px;
		pointer-events: none;
	}
	.ctrl-group {
		display: grid;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
		box-shadow: var(--shadow);
		overflow: hidden;
		pointer-events: auto;
	}
	.ctrl-group button {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		padding: 0;
		border: 0;
		background: none;
		color: var(--ink);
		cursor: pointer;
		touch-action: none;
		transition: background-color var(--dur-1) var(--ease-out);
	}
	.ctrl-group button + button {
		border-top: 1px solid var(--line);
	}
	.ctrl-group button:hover {
		background: var(--surface-2);
	}
	.ctrl-group button:active {
		background: var(--nila-soft);
	}
	.ctrl-group button:focus-visible {
		outline-offset: -2px;
	}
	.ctrl-group svg {
		width: 16px;
		height: 16px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
	}
	.ctrl-group circle {
		fill: currentColor;
		stroke: none;
	}
	.key-hint {
		max-width: 132px;
		padding: 4px 8px;
		border-radius: var(--radius);
		background: var(--surface);
		box-shadow: var(--shadow);
		color: var(--ink-2);
		font-size: 11.5px;
		line-height: 1.35;
		opacity: 0;
		transition: opacity var(--dur-2) var(--ease-out);
	}
	.wrap:has(:global(:focus-visible)) .key-hint,
	.key-hint.fine {
		opacity: 1;
	}
	.hover-tip {
		position: absolute;
		z-index: 3;
		display: grid;
		max-width: 240px;
		padding: 4px 9px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
		box-shadow: var(--shadow);
		font-size: 12px;
		pointer-events: none;
		translate: 14px 14px;
	}
	.hover-tip.flip {
		translate: calc(-100% - 10px) 14px;
	}
	.hover-tip.up {
		translate: 14px calc(-100% - 10px);
	}
	.hover-tip.flip.up {
		translate: calc(-100% - 10px) calc(-100% - 10px);
	}
	.hover-tier {
		color: var(--ink-2);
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
		border-color: var(--alert);
	}
	.tri {
		width: 0;
		height: 0;
		border: 6px solid transparent;
		border-top: 0;
		border-bottom: 11px solid var(--alert);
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
		border-left: 3px solid var(--alert);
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
	/* melebar, bukan meninggi: pada layar 1366 titik paling barat hanya sedikit di atasnya */
	.legend {
		position: absolute;
		left: 10px;
		bottom: 10px;
		z-index: 3;
		display: grid;
		grid-template-columns: 182px 200px;
		gap: 0 12px;
		padding: 9px 11px 10px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: color-mix(in srgb, var(--surface) 94%, transparent);
		font-size: 12px;
		line-height: 1.35;
		box-shadow: var(--shadow);
	}
	.legend.closed {
		grid-template-columns: 214px;
	}
	.lg-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
	}
	.lg-title {
		font-weight: 650;
	}
	.lg-toggle {
		flex: none;
		padding: 0 2px;
		border: 0;
		background: none;
		color: var(--nila);
		font-size: 11.5px;
		font-weight: 600;
		cursor: pointer;
	}
	.lg-toggle:hover {
		text-decoration: underline;
	}
	.lg-time {
		color: var(--ink-2);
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
	.lg-sub {
		margin-top: 7px;
	}
	.lg-row {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 6px;
		color: var(--ink-2);
	}
	.rings,
	.tiers {
		list-style: none;
		margin: 0;
		padding: 0;
		color: var(--ink-2);
	}
	.rings {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 9px;
		margin-top: 3px;
	}
	.rings li {
		display: inline-flex;
		align-items: center;
		gap: 4px;
	}
	.tiers {
		display: grid;
		gap: 3px;
		margin-top: 5px;
	}
	.tiers li {
		display: grid;
		grid-template-columns: 26px 1fr;
		align-items: center;
		gap: 7px;
	}
	.lim {
		white-space: nowrap;
		color: var(--ink);
	}
	.ring {
		flex: none;
		width: 11px;
		height: 11px;
		border-radius: 50%;
		border: 2.5px solid var(--ink-3);
	}
	.ring[data-ring='baik'] {
		border-color: var(--good);
	}
	.ring[data-ring='sedang'] {
		border-color: var(--warn);
	}
	.ring[data-ring='lemah'] {
		border-color: var(--serious);
	}
	.ring[data-tier] {
		background: var(--surface);
	}
	.ring[data-tier='derived'] {
		border: 2px dashed var(--soga);
	}
	.ring[data-tier='none'] {
		border: 2px dotted var(--ink-3);
	}
	/* contoh wilayah: isian yang sama dengan lapisan peta */
	.area {
		display: grid;
		place-items: center;
		width: 26px;
		height: 17px;
		border: 1px solid transparent;
		border-radius: 2px;
	}
	.area[data-tier='observed']:not(.off) {
		border-color: var(--ink-2);
		background: color-mix(in srgb, var(--ink-2) 14%, transparent);
	}
	.area[data-tier='derived']:not(.off) {
		border: 1px dashed var(--ink-2);
	}
	.area[data-tier='none']:not(.off) {
		background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--ink-2) 45%, transparent) 0 1px, transparent 1px 5px);
	}
	.area.alert-key {
		border-color: var(--alert);
		background: repeating-linear-gradient(45deg, var(--alert) 0 1.3px, transparent 1.3px 4.5px);
	}
	.lg-check {
		display: flex;
		align-items: center;
		gap: 6px;
		font-weight: 650;
		cursor: pointer;
	}
	.lg-check.conf-row {
		margin-top: 7px;
		padding-top: 6px;
		border-top: 1px solid var(--line);
		font-weight: 400;
	}
	.lg-check input {
		flex: none;
		accent-color: var(--nila);
		margin: 0;
	}
	.arc-key {
		flex: none;
		width: 14px;
		height: 14px;
		border-radius: 50%;
		border: 2.5px solid color-mix(in srgb, var(--ink) 16%, transparent);
		border-top-color: var(--nila);
		border-right-color: var(--nila);
	}
	.wind-key {
		flex: none;
		width: 0;
		border: 5px solid transparent;
		border-top: 9px solid var(--ink);
		border-bottom: 0;
	}
	.legend .exp {
		white-space: normal;
	}

	/* ---- tanpa peta ---- */
	.fallback {
		position: absolute;
		inset: 0;
		overflow: auto;
		padding: 54px 16px 120px;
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
			grid-template-columns: 1fr;
			padding: 5px 8px;
			font-size: 11.5px;
		}
		.ticks,
		.lg-toggle,
		.lg-sub,
		.rings,
		.lg-more,
		.key-hint {
			display: none;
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
	/* atribusi peta mengikuti tema, termasuk ikon bawaannya yang selalu gelap */
	.wrap :global(.maplibregl-ctrl-attrib.maplibregl-ctrl) {
		border: 1px solid var(--line);
		background-color: var(--surface);
		color: var(--ink-2);
		font-family: var(--font);
		font-size: 11px;
	}
	.wrap :global(.maplibregl-ctrl-attrib a) {
		color: var(--ink-2);
	}
	.wrap :global(.maplibregl-ctrl-attrib-button) {
		background-color: transparent;
	}
	@media (prefers-color-scheme: dark) {
		.wrap :global(.maplibregl-ctrl-attrib-button) {
			filter: invert(1);
		}
	}
</style>
