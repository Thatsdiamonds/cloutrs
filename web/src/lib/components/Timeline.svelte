<!--
  Timeline perbandingan: satu sumbu waktu bersama, tiap properti satu lajur, semua lajur
  ditumpuk dalam satu kolom. Satu kursor membaca semua lajur pada jam yang sama.

  - Lajur variabel yang dipilih di bilah atas berada paling atas; lajur lain menyusul.
  - Lajur garis dan batang memakai uPlot; hujan 3 jam, arah angin, dan tutupan awan digambar
    dengan DOM pada sumbu yang sama. Penanda waktunya satu komponen (TimeMarks) di semua lajur.
  - Grafik dibuat sekali; data baru -> setData, geser waktu -> setScale. Lajur yang dilipat atau
    belum terlihat tidak membuat grafik sama sekali.
  - Kursor (penunjuk atau papan ketik) hanya membaca. Klik atau Enter mengunci jamnya: waktu
    terkunci adalah `app.cursorT`, nilai yang sama dengan slider peta.
  - "Bandingkan model" menentukan apakah garis tiap model ikut digambar; bila tidak, sebarannya
    tampil sebagai pita di belakang Gabungan Clout.
  - Yang bergerak halus hanya lipatan lajur dan pergeseran jendela. Kursor dan bacaannya sengaja
    seketika: keduanya alat ukur.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { quartOut } from 'svelte/easing';
	import { slide } from 'svelte/transition';
	import { resolve } from '$app/paths';
	import type { CompareSeries, N, RainStripRow } from '../api/types';
	import { TERMS } from '../copy';
	import { registerShortcuts } from '../keys';
	import { DUR, ease, motionMs, tween } from '../motion';
	import { app, type Variable } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { AXIS_L, AXIS_R, framePos, nearestIndex, PLOT_PAD_B, PLOT_PAD_T, timeTicks, type TimeMarks as Marks } from '../util/axis';
	import { num, pct } from '../util/format';
	import { BLOCK_S, blockIndexOf, blockMeans, countPresent, modelSpread, rainVotes, seriesVar, shortLabel, thinRanges, windOffsets, type Spread, type TimeRange } from '../util/series';
	import { compass, fmtClock, fmtDayClock, localParts, zoneLabel } from '../util/time';
	import { blockOf, hourSpanLabel, locate, nearestSample } from '../util/timepos';
	import { mergeSearch } from '../util/urlstate';
	import HeatStrip, { type HeatRow } from './HeatStrip.svelte';
	import LineChart, { type ChartBand, type ChartSeries } from './LineChart.svelte';
	import Panel from './Panel.svelte';
	import PickNote from './PickNote.svelte';
	import RainGrid from './RainGrid.svelte';
	import SeriesSwatch from './SeriesSwatch.svelte';
	import TimeMarks from './TimeMarks.svelte';
	import WindStrip, { type WindMark, type WindRow } from './WindStrip.svelte';

	type Field = 't' | 'precip' | 'rh' | 'ws' | 'tcc';
	type LaneId = Field | 'rain3h' | 'wd';
	interface Lane {
		id: LaneId;
		title: string;
		unit: string;
		kind: 'chart' | 'rain' | 'wind' | 'cloud';
		/** deret yang menentukan berapa model yang mendukung gabungan pada tiap jam */
		field: Field;
		/** variabel bilah atas yang menaikkan lajur ini ke atas */
		vars: Variable[];
		digits: 0 | 1;
		zero?: boolean;
		/** takaran per selang: gabungan berupa batang, model berupa garis bertangga */
		bars?: boolean;
		/** gabungannya rata-rata sederhana antarmodel, tanpa bobot hasil verifikasi */
		plain?: boolean;
	}
	/** Urutan dasar; lajur variabel terpilih didahulukan tanpa mengubah urutan ini. */
	const LANES: Lane[] = [
		{ id: 'rain3h', title: 'Hujan per 3 jam', unit: '', kind: 'rain', field: 'precip', vars: ['hujan'], digits: 1 },
		{ id: 'precip', title: 'Hujan per jam', unit: 'mm', kind: 'chart', field: 'precip', vars: ['hujan'], digits: 1, zero: true, bars: true },
		{ id: 'tcc', title: 'Tutupan awan', unit: '%', kind: 'cloud', field: 'tcc', vars: ['hujan'], digits: 0, plain: true },
		{ id: 't', title: 'Suhu', unit: '°C', kind: 'chart', field: 't', vars: ['suhu'], digits: 1 },
		{ id: 'rh', title: 'Kelembapan', unit: '%', kind: 'chart', field: 'rh', vars: ['suhu'], digits: 0, plain: true },
		{ id: 'ws', title: 'Kecepatan angin', unit: 'km/jam', kind: 'chart', field: 'ws', vars: ['angin'], digits: 1, zero: true, plain: true },
		{ id: 'wd', title: 'Arah angin', unit: '', kind: 'wind', field: 'ws', vars: ['angin'], digits: 0, plain: true }
	];
	const FIELDS: Field[] = ['t', 'precip', 'rh', 'ws', 'tcc'];

	const status = $derived(panelStatus(app.compare.view, app.now, (e) => e.data.times.length === 0 || e.data.series.length === 0));
	const c = $derived(app.compare.data);
	const offsetS = $derived(app.offsetS);
	const nowIdx = $derived(c ? app.nowIndexOn(c.times) : 0);
	/** cap jam yang sedang berjalan; menjadi pangkal jendela waktu, jadi hanya berubah sekali per jam */
	const nowAt = $derived(c && c.times.length ? c.times[nowIdx] : null);
	const covered = $derived(c !== null && app.coversNow(c.times));
	/** letak garis "kini": jam perangkat, atau ujung data yang tersimpan */
	const clockAt = $derived(covered ? app.now : nowAt);

	let hidden = $state<string[]>([]);
	let narrow = $state(false);
	let manual = $state<Record<string, boolean>>({});
	/** lajur yang baris per modelnya dibuka */
	let perModel = $state<Partial<Record<LaneId, boolean>>>({});
	let focusId = $state<string | null>(null);
	let announce = $state('');
	let lanesEl = $state<HTMLDivElement | null>(null);
	let lanesW = $state(0);
	const trackPx = $derived(Math.max(1, lanesW - AXIS_L - AXIS_R));

	// ---- seri ----
	const hasAny = (a: readonly unknown[] | null | undefined): boolean => !!a && a.some((v) => v !== null);
	const listRank = (r: string): number => (r === 'blend' ? 0 : r === 'observation' ? 1 : r === 'official' ? 2 : 3);
	const drawRank = (r: string): number => (r === 'model' ? 0 : r === 'official' ? 1 : r === 'blend' ? 2 : 3);
	const shown = (s: { id: string; role: string }): boolean => !hidden.includes(s.id) && (s.role !== 'model' || app.compareModels);
	const nameOf = (s: { id: string; role: string; label: string }): string => shortLabel(s.id, s.role, s.label);

	const listed = $derived(c ? [...c.series].sort((a, b) => listRank(a.role) - listRank(b.role)) : []);
	const blend = $derived(listed.find((s) => s.role === 'blend') ?? null);
	const models = $derived(listed.filter((s) => s.role === 'model'));
	/** Model yang dihitung dalam sebaran dan suara model: hanya yang ikut gabungan, supaya hitungannya sama dengan kalimat kesimpulan. */
	const parts = $derived(models.some((s) => s.in_blend) ? models.filter((s) => s.in_blend) : models);
	const dropped = $derived(models.filter((s) => !parts.includes(s)));
	const visible = $derived(listed.filter(shown));
	const spreadOn = $derived(!app.compareModels && parts.length > 1);

	/** Garis model sengaja lebih tipis dan pucat daripada gabungan, BMKG, dan stasiun. */
	function styleOf(s: CompareSeries, lane: Lane): ChartSeries {
		const base = { id: s.id, label: s.label, values: s[lane.field], color: seriesVar(s.id, s.role) };
		if (s.role === 'blend') return lane.bars ? { ...base, mark: 'bars', alpha: 0.8 } : { ...base, width: 3 };
		if (s.role === 'observation') return { ...base, mark: 'points', hollow: true };
		if (s.role === 'official') return { ...base, mark: 'both', width: 1.25, spanGaps: true };
		return { ...base, width: 1.25, alpha: 0.6, stepped: lane.bars };
	}

	/** Per lajur grafik: seri yang digambar + sumber yang tidak punya nilai untuk properti itu. */
	const lines = $derived.by(() => {
		const out: Record<string, { chart: ChartSeries[]; missing: string[] }> = {};
		for (const lane of LANES) {
			if (lane.kind !== 'chart') continue;
			const rank = (r: string): number => (lane.bars && r === 'blend' ? -1 : drawRank(r)); // batang di belakang garis model
			out[lane.id] = {
				chart: visible
					.filter((s) => hasAny(s[lane.field]))
					.sort((a, b) => rank(a.role) - rank(b.role))
					.map((s) => styleOf(s, lane)),
				missing: visible.filter((s) => !hasAny(s[lane.field])).map((s) => s.label)
			};
		}
		return out;
	});

	/** Rentang terendah–tertinggi antarmodel per properti; hanya dihitung bila garis modelnya tidak digambar. */
	const spreads = $derived.by(() => {
		const out: Partial<Record<Field, Spread>> = {};
		if (c && spreadOn) for (const f of FIELDS) out[f] = modelSpread(parts.map((s) => s[f]), c.times.length);
		return out;
	});
	const bands = $derived.by(() => {
		const out: Record<string, ChartBand> = {};
		for (const lane of LANES) {
			const s = spreads[lane.field];
			if (lane.kind === 'chart' && s) out[lane.id] = { ...s, stepped: lane.bars };
		}
		return out;
	});

	/** Jumlah model pendukung gabungan per jam, dan rentang waktu yang didukung sebagian saja. */
	const support = $derived.by(() => {
		const out = {} as Record<Field, { counts: number[]; total: number; thin: TimeRange[] }>;
		for (const f of FIELDS) {
			const rows = parts.map((s) => s[f]).filter(hasAny);
			const counts = c ? countPresent(rows, c.times.length) : [];
			out[f] = { counts, total: rows.length, thin: c ? thinRanges(c.times, counts, rows.length) : [] };
		}
		return out;
	});
	function endOf(f: Field): number | null {
		if (!c || !blend) return null;
		for (let i = c.times.length - 1; i >= 0; i--) if (blend[f][i] !== null) return c.times[i];
		return null;
	}
	/** Kalimat tentang ujung prakiraan: sejak kapan modelnya berkurang dan sampai kapan datanya ada. */
	const horizon = $derived.by(() => {
		if (!c || nowAt === null) return '';
		const at = (t: number): string => `${fmtDayClock(t, offsetS)} ${zoneLabel(offsetS)}`;
		const parts: string[] = [];
		const thin = FIELDS.flatMap((f) => support[f].thin.map((r) => ({ n: r.n, total: support[f].total })));
		if (thin.length > 0) {
			const least = thin.reduce((a, b) => (b.n < a.n ? b : a));
			parts.push(`Arsir miring cokelat menandai jam yang hanya didukung sebagian model cuaca (paling sedikit ${least.n} dari ${least.total}).`);
		}
		const rainEnd = endOf('precip');
		const windEnd = endOf('ws');
		if (rainEnd !== null) {
			parts.push(windEnd !== null && windEnd < rainEnd ? `Prakiraan hujan tersedia sampai ${at(rainEnd)}, angin sampai ${at(windEnd)}.` : `Prakiraan tersedia sampai ${at(rainEnd)}.`);
		}
		return parts.join(' ');
	});

	// ---- waktu terbit tiap sumber ----
	const issuedText = (s: CompareSeries): string => (s.issued_at === null ? '' : `${s.role === 'model' ? 'run' : 'terbit'} ${fmtDayClock(s.issued_at, offsetS)} ${zoneLabel(offsetS)}`);
	const runs = $derived.by(() => {
		const by = new Map<number, string[]>();
		for (const s of models) if (s.issued_at !== null) by.set(s.issued_at, [...(by.get(s.issued_at) ?? []), nameOf(s)]);
		return [...by.entries()].sort((a, b) => b[0] - a[0]).map(([t, names]) => `${names.join(', ')} ${fmtDayClock(t, offsetS)}`);
	});
	const official = $derived(listed.filter((s) => s.role === 'official' && s.issued_at !== null).map((s) => `${nameOf(s)} terbit ${fmtDayClock(s.issued_at as number, offsetS)}`));

	// ---- lajur ----
	const strip = $derived(c && c.rain_strip.times.length > 0 ? c.rain_strip : null);
	const rainRows = $derived(
		strip
			? strip.rows
					.filter(shown)
					.filter((r) => hasAny(r.precip) || hasAny(r.rain) || hasAny(r.prob))
					.sort((a, b) => listRank(a.role) - listRank(b.role))
			: []
	);
	const amountRows = $derived(rainRows.filter((r) => hasAny(r.precip) || hasAny(r.rain)));
	const prob = $derived(rainRows.find((r) => r.role === 'blend' && hasAny(r.prob))?.prob ?? null);
	const votes = $derived.by(() => {
		if (!strip) return null;
		const rows = strip.rows.filter((r) => r.role === 'model' && !dropped.some((s) => s.id === r.id));
		return rows.length > 0 ? rainVotes(rows, strip.times.length, strip.threshold_mm) : null;
	});

	const windAll = $derived(visible.filter((s) => hasAny(s.wd)));
	const cloudAll = $derived(visible.filter((s) => hasAny(s.tcc)));
	/** Arah angin dan awan menampilkan baris model hanya bila diminta di lajurnya. */
	const rowsOf = (id: LaneId, all: CompareSeries[]): CompareSeries[] => (perModel[id] ? all : all.filter((s) => s.role !== 'model'));
	const windRows = $derived(rowsOf('wd', windAll));
	const cloudRows = $derived(rowsOf('tcc', cloudAll));

	function laneHas(lane: Lane): boolean {
		if (lane.kind === 'rain') return rainRows.length > 0;
		if (lane.kind === 'wind') return windAll.length > 0;
		if (lane.kind === 'cloud') return cloudAll.length > 0;
		return (lines[lane.id]?.chart.length ?? 0) > 0;
	}
	const isPrimary = (lane: Lane): boolean => lane.vars.includes(app.variable);
	const lanes = $derived([...LANES].sort((a, b) => Number(isPrimary(b)) - Number(isPrimary(a))));
	const isOpen = (lane: Lane): boolean => laneHas(lane) && (manual[`${app.variable}:${lane.id}`] ?? (isPrimary(lane) || !narrow));
	function toggleLane(lane: Lane) {
		manual = { ...manual, [`${app.variable}:${lane.id}`]: !isOpen(lane) };
	}
	function toggleSeries(id: string) {
		hidden = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id];
	}

	// ---- jendela waktu bersama ----
	const back = $derived(app.rangeH === 24 ? 12 : 24);
	const panCtx = $derived(`${app.locationId}:${app.rangeH}`);
	let pan = $state({ ctx: '', min: 0 });
	const win = $derived.by(() => {
		if (!c || nowAt === null || c.times.length < 2) return null;
		const lo = c.times[0];
		const hi = c.times[c.times.length - 1];
		const span = Math.min((back + app.rangeH) * 3600, hi - lo);
		if (span <= 0) return null;
		const want = pan.ctx === panCtx ? pan.min : nowAt - back * 3600;
		const min = Math.min(Math.max(want, lo), hi - span);
		return { min, max: min + span, span, lo, hi };
	});
	const canPan = $derived(!!win && win.hi - win.lo > win.span + 1);
	const panned = $derived(pan.ctx === panCtx);

	let cancelSlide: (() => void) | null = null;
	/** tepi kiri yang sedang dituju pergeseran; null = diam */
	let slideGoal: number | null = null;
	function stopSlide() {
		cancelSlide?.();
		cancelSlide = null;
		slideGoal = null;
	}
	const clampMin = (min: number): number => (win ? Math.min(Math.max(min, win.lo), win.hi - win.span) : min);
	function panTo(min: number) {
		pan = { ctx: panCtx, min: clampMin(min) };
	}
	/** Menggeser jendela dengan gerak halus, supaya arah dan jauhnya perpindahan terlihat. `home` melepas jendela kembali mengikuti "sekarang". */
	function slideTo(min: number, home = false) {
		if (!win) return;
		const from = win.min;
		const to = clampMin(min);
		stopSlide();
		slideGoal = to;
		const stop = tween({
			from,
			to,
			duration: Math.abs(to - from) < 1 ? 0 : DUR.move,
			easing: ease.power2InOut,
			onUpdate: panTo,
			onDone: () => {
				slideGoal = null;
				cancelSlide = null;
				if (home) pan = { ctx: '', min: 0 };
			}
		});
		if (slideGoal !== null) cancelSlide = stop;
	}
	function slideBy(hours: number) {
		if (win) slideTo((slideGoal ?? win.min) + hours * 3600);
	}
	function slideHome() {
		if (panned && nowAt !== null) slideTo(nowAt - back * 3600, true);
	}
	// lokasi atau rentang lain memakai jendelanya sendiri; pergeseran yang sedang berjalan tidak berlaku lagi
	$effect(() => {
		void panCtx;
		return stopSlide;
	});

	const ticks = $derived(win ? timeTicks(win.min, win.max, offsetS) : []);

	// ---- kursor dan waktu terkunci ----
	/** jam yang ditunjuk penunjuk atau papan ketik, epoch detik */
	let hoverT = $state<number | null>(null);
	const lockT = $derived(app.cursorT);
	/** jam data terdekat dengan waktu terkunci (selama pemutaran waktunya bisa di antara dua jam) */
	const lockIdx = $derived.by(() => {
		const pos = c && lockT !== null ? locate(c.times, lockT) : null;
		return c && pos ? nearestSample(pos, c.times.length) : null;
	});
	const lockText = $derived(c && lockIdx !== null ? fmtDayClock(c.times[lockIdx], offsetS) : '');
	const readIdx = $derived(c && hoverT !== null ? nearestIndex(c.times, hoverT) : (lockIdx ?? nowIdx));
	const readT = $derived(c?.times[readIdx] ?? 0);
	const nowWord = $derived(covered ? 'sekarang' : 'data terakhir');
	const readText = $derived(covered && hoverT === null && lockT === null ? hourSpanLabel(readT, offsetS) : fmtDayClock(readT, offsetS));
	const whenText = $derived.by(() => {
		if (nowAt === null) return '';
		const dh = Math.round((readT - nowAt) / 3600);
		const parts = [dh === 0 ? nowWord : dh > 0 ? `prakiraan +${dh} jam` : `${-dh} jam lalu`];
		if (hoverT !== null) parts.push(lockT === null ? 'klik untuk mengunci' : `terkunci di ${lockText}`);
		else if (lockT !== null && !app.playing) parts.push(app.mapPos && app.mapPos.outside !== 0 ? 'terkunci, di luar rentang peta' : 'terkunci');
		return parts.join(' · ');
	});
	const backing = $derived(support.t.counts[readIdx] ?? 0);

	const marksBy = $derived.by(() => {
		const out: Partial<Record<Field, Marks>> = {};
		if (win) for (const f of FIELDS) out[f] = { frame: win, nowAt: clockAt, hoverT, lockT, thin: support[f].thin };
		return out;
	});

	// Waktu terpilih yang berubah dari mana pun (slider, pemutaran, tautan, klik) harus terlihat di jendela.
	const ready = $derived(win !== null);
	$effect(() => {
		const t = lockT;
		void panCtx;
		if (!ready) return;
		untrack(() => {
			if (!win || nowAt === null) return;
			const want = Math.min(win.hi, Math.max(win.lo, t ?? nowAt));
			const min = slideGoal ?? win.min;
			if (want >= min && want <= min + win.span) return;
			if (t === null) slideHome();
			else slideTo(want - win.span / 4);
		});
	});

	function idxAt(clientX: number): number | null {
		if (!c || !win || !lanesEl) return null;
		const f = (clientX - lanesEl.getBoundingClientRect().left - AXIS_L) / trackPx;
		if (f < -0.02 || f > 1.02) return null;
		return nearestIndex(c.times, win.min + Math.min(1, Math.max(0, f)) * win.span);
	}
	const onTrack = (e: PointerEvent): boolean => !!(e.target as Element).closest('[data-track]');

	/** Mengunci satu jam untuk seluruh aplikasi; mengunci jam yang sama sekali lagi melepasnya. */
	function toggleLock(i: number) {
		if (!c) return;
		const t = c.times[i];
		if (lockT === t) {
			app.goNow();
			announce = 'Kunci dilepas, kembali ke sekarang';
		} else {
			app.selectTime(t);
			announce = `Terkunci di ${fmtDayClock(t, offsetS)}`;
		}
	}

	let drag: { id: number; x: number; y: number; min: number } | null = null;
	let panning = $state(false);
	function onDown(e: PointerEvent) {
		if (e.button !== 0 || !win || !onTrack(e)) return;
		stopSlide();
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, min: win.min };
	}
	function onMove(e: PointerEvent) {
		if (drag && drag.id === e.pointerId && win && lanesEl) {
			const dx = e.clientX - drag.x;
			if (!panning && canPan && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - drag.y)) {
				panning = true;
				hoverT = null;
				try {
					lanesEl.setPointerCapture(e.pointerId);
				} catch {
					/* penunjuk sudah lepas */
				}
			}
			if (panning) {
				panTo(drag.min - (dx / trackPx) * win.span); // satu banding satu dengan penunjuk
				return;
			}
		}
		// di luar bidang gambar (judul, bacaan) kursor tetap di jam terakhir, supaya angkanya bisa dibaca
		if (e.pointerType === 'mouse' && onTrack(e)) {
			const i = idxAt(e.clientX);
			hoverT = c && i !== null ? c.times[i] : null;
		}
	}
	function onUp(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId) return;
		const was = drag;
		const moved = panning;
		drag = null;
		panning = false;
		if (moved || Math.hypot(e.clientX - was.x, e.clientY - was.y) > 8) return;
		const i = idxAt(e.clientX);
		if (i !== null) toggleLock(i);
	}
	function onCancel() {
		drag = null;
		panning = false;
	}
	function onLeave(e: PointerEvent) {
		if (e.pointerType === 'mouse' && !panning) hoverT = null;
	}

	function onKey(e: KeyboardEvent) {
		if (!c || !win || e.ctrlKey || e.metaKey || e.altKey) return;
		if (e.key === 'Escape') {
			if (hoverT === null && lockT === null) return;
			e.preventDefault();
			hoverT = null;
			if (lockT !== null) app.goNow();
			announce = 'Kembali ke sekarang';
			return;
		}
		if (e.target !== lanesEl) return; // tombol di dalam lajur memakai Enter sendiri
		let i = readIdx;
		if (e.key === 'Enter') {
			e.preventDefault();
			if (!e.repeat) toggleLock(i);
			return;
		}
		if (e.key === 'ArrowLeft') i -= e.shiftKey ? 3 : 1;
		else if (e.key === 'ArrowRight') i += e.shiftKey ? 3 : 1;
		else if (e.key === 'Home') i = nowIdx;
		else return;
		e.preventDefault();
		i = Math.min(c.times.length - 1, Math.max(0, i));
		const t = c.times[i];
		const min = slideGoal ?? win.min;
		if (t < min) slideTo(t);
		else if (t > min + win.span) slideTo(t - win.span);
		hoverT = t;
		announce = blend
			? `${fmtDayClock(t, offsetS)}: suhu ${num(blend.t[i], 1)} °C, hujan ${num(blend.precip[i], 1)} mm, kelembapan ${num(blend.rh[i], 0)} %, angin ${num(blend.ws[i], 0)} km/jam ${windText(blend.wd[i])}, awan ${num(blend.tcc[i], 0)} %`
			: fmtDayClock(t, offsetS);
	}

	function resetView() {
		hoverT = null;
		app.goNow();
		slideHome();
	}

	onMount(() => {
		const mq = matchMedia('(max-width: 760px)');
		const on = () => (narrow = mq.matches);
		on();
		mq.addEventListener('change', on);
		// ditangani onKey di atas; didaftarkan supaya muncul di panel bantuan
		const undo = registerShortcuts([
			{ id: 'timeline.geser', group: 'timeline', keys: ['ArrowLeft', 'ArrowRight'], caps: ['←', '→'], label: 'Pindahkan kursor satu jam (saat lajur berfokus)', order: 1 },
			{ id: 'timeline.geser3', group: 'timeline', keys: ['Shift+ArrowLeft', 'Shift+ArrowRight'], caps: ['Shift', '←', '→'], label: 'Pindahkan kursor tiga jam', order: 2 },
			{ id: 'timeline.kunci', group: 'timeline', keys: 'Enter', label: 'Kunci jam itu, juga di peta; sekali lagi untuk melepas', order: 3 },
			{ id: 'timeline.sekarang', group: 'timeline', keys: 'Home', label: 'Kursor ke jam sekarang', order: 4 },
			{ id: 'timeline.lepas', group: 'timeline', keys: 'Escape', label: 'Lepas kursor dan kunci', order: 5 }
		]);
		return () => {
			mq.removeEventListener('change', on);
			undo();
		};
	});

	// ---- bacaan ----
	const readBlock = $derived(strip ? blockIndexOf(strip.times, readT, BLOCK_S) : -1);
	function rainText(r: RainStripRow, j: number): string {
		const v = r.precip[j] ?? null;
		if (v !== null) return `${num(v, 1)} mm`;
		const bit = r.rain[j] ?? null;
		return bit === 1 ? 'hujan' : bit === 0 ? 'kering' : '–';
	}
	function windText(d: N | undefined): string {
		return d === null || d === undefined ? '–' : `dari ${compass(d)} ${Math.round(d)}°`;
	}
	function spreadText(lane: Lane): string {
		const s = spreads[lane.field];
		const lo = s?.lo[readIdx] ?? null;
		const hi = s?.hi[readIdx] ?? null;
		return lo === null || hi === null ? '' : `model ${num(lo, lane.digits)}–${num(hi, lane.digits)}`;
	}

	// ---- lajur awan: rata-rata per blok 3 jam lokal ----
	const cloudStarts = $derived.by(() => {
		if (!c || c.times.length === 0) return [] as number[];
		const out: number[] = [];
		for (let t = blockOf(c.times[0], offsetS).from; t < c.times[c.times.length - 1]; t += BLOCK_S) out.push(t);
		return out;
	});
	const heat = $derived<HeatRow[]>(c ? cloudRows.map((s) => ({ id: s.id, role: s.role, short: nameOf(s), label: s.label, means: blockMeans(c.times, s.tcc, cloudStarts, BLOCK_S, s.role === 'official') })) : []);

	// ---- lajur arah angin ----
	const windIdx = $derived.by(() => {
		if (!c || !win) return [] as number[];
		const hours = win.span / 3600;
		const cap = narrow ? 10 : 16;
		const step = [1, 3, 6, 12].find((s) => hours / s <= cap) ?? 12;
		const out: number[] = [];
		for (let i = 0; i < c.times.length; i++) {
			const t = c.times[i];
			if (t >= win.min && t <= win.max && localParts(t, offsetS).h % step === 0) out.push(i);
		}
		return out;
	});
	/** Sumber jarang (BMKG 3-jaman, stasiun) memakai nilai di dekat jam panahnya. */
	function windAt(s: CompareSeries, i: number): WindMark | null {
		if (!c) return null;
		const stepH = windIdx.length > 1 ? windIdx[1] - windIdx[0] : 3;
		for (const o of windOffsets(s.role, stepH)) {
			const k = i + o;
			const d = s.wd[k] ?? null;
			if (d !== null) return { t: c.times[k], d, v: s.ws[k] ?? null };
		}
		return null;
	}
	const wind = $derived<WindRow[]>(
		windRows.map((s) => {
			const marks: WindMark[] = [];
			for (const i of windIdx) {
				const w = windAt(s, i);
				if (w) marks.push(w);
			}
			return { id: s.id, role: s.role, short: nameOf(s), label: s.label, marks };
		})
	);

	// ---- tabel ----
	type TableProp = Field | 'wd';
	const TABLE_PROPS: Array<{ id: TableProp; label: string }> = [
		{ id: 't', label: 'Suhu (°C)' },
		{ id: 'precip', label: 'Hujan per jam (mm)' },
		{ id: 'rh', label: 'Kelembapan (%)' },
		{ id: 'ws', label: 'Kecepatan angin (km/jam)' },
		{ id: 'wd', label: 'Arah asal angin (derajat)' },
		{ id: 'tcc', label: 'Tutupan awan (%)' }
	];
	let tableOpen = $state(false);
	let tablePick = $state<TableProp | null>(null);
	const tableProp = $derived<TableProp>(tablePick ?? (app.variable === 'suhu' ? 't' : app.variable === 'angin' ? 'ws' : 'precip'));
	/** Setiap jam, bukan cuplikan: hujan per jam yang dijumlahkan pembaca harus menghasilkan total yang benar. */
	const tableRows = $derived(c && win && tableOpen ? c.times.map((_, i) => i).filter((i) => c.times[i] >= win.min && c.times[i] <= win.max) : []);
</script>

{#snippet closeBtn()}
	<a class="btn quiet" href="{resolve('/analisis')}{mergeSearch('', app.urlParams)}">Analisis lengkap</a>
	<button class="btn quiet" onclick={() => app.clearPick()}>Tutup</button>
{/snippet}

{#snippet val(s: { id: string; role: string; label: string }, text: string)}
	<li title={s.label} onpointerenter={() => (focusId = s.id)} onpointerleave={() => (focusId = null)}>
		<SeriesSwatch id={s.id} role={s.role} small /><span class="name">{nameOf(s)}</span><strong>{text}</strong>
	</li>
{/snippet}

{#snippet modelRows(id: LaneId, all: CompareSeries[])}
	{const n = $derived(all.filter((s) => s.role === 'model').length)}
	{#if n > 0}
		<button class="more" aria-expanded={!!perModel[id]} onclick={() => (perModel = { ...perModel, [id]: !perModel[id] })}>{perModel[id] ? 'Sembunyikan' : 'Tampilkan'} {n} model cuaca</button>
	{/if}
{/snippet}

<Panel title="Perbandingan: {app.locationName(app.locationId)}" id="timeline" {status} onretry={app.compare.retry} aside={closeBtn} skeleton="420px" emptyText="Belum ada deret prakiraan untuk lokasi ini.">
	{#if app.tapInfo}<div class="picknote"><PickNote compact bare /></div>{/if}
	{#if c && win}
		<div class="tl" style:--ax-l="{AXIS_L}px" style:--ax-r="{AXIS_R}px">
			{#if runs.length > 0 || official.length > 0}
				<p class="runs">
					{#if runs.length > 0}Run model cuaca: {runs.join('; ')}.{' '}{/if}{#if official.length > 0}{official.join('; ')}.{' '}{/if}Jam dalam {zoneLabel(offsetS)}; sebagian jam run berupa perkiraan.
				</p>
			{/if}
			{#if dropped.length > 0}<p class="runs">Tidak ikut {TERMS.blend}: {dropped.map(nameOf).join(', ')}. Sebabnya ada di status sumber data.</p>{/if}
			{#if horizon}<p class="runs">{horizon}</p>{/if}

			<div class="bar">
				<ul class="legend" aria-label="Sumber yang digambar. Tekan untuk menyembunyikan atau menampilkan.">
					{#each listed.filter((s) => s.role !== 'model' || app.compareModels) as s (s.id)}
						<li>
							<button
								class="lg"
								aria-pressed={!hidden.includes(s.id)}
								title={[s.label, issuedText(s), dropped.includes(s) && 'tidak ikut Gabungan Clout'].filter(Boolean).join(', ')}
								onclick={() => toggleSeries(s.id)}
								onpointerenter={() => (focusId = s.id)}
								onpointerleave={() => (focusId = null)}
								onfocus={() => (focusId = s.id)}
								onblur={() => (focusId = null)}
							>
								<SeriesSwatch id={s.id} role={s.role} />{s.role === 'blend' ? TERMS.blend : nameOf(s)}
							</button>
						</li>
					{/each}
					{#if spreadOn}
						<li class="lg-spread" title="Nilai terendah sampai tertinggi dari {parts.length} model cuaca; bukan selang kepercayaan"><i class="band" aria-hidden="true"></i>Sebaran {parts.length} model cuaca</li>
					{/if}
				</ul>
				<p class="when tnum">
					<strong>{readText} {zoneLabel(offsetS)}</strong>
					<span class="state">{whenText}</span>
					{#if backing > 0 && backing < support.t.total}<span class="thin">{backing} dari {support.t.total} model</span>{/if}
				</p>
				<div class="nav">
					{#if canPan}
						<button class="btn quiet" onclick={() => slideBy(-6)} disabled={win.min <= win.lo} aria-label="Geser 6 jam lebih awal">◀</button>
						<button class="btn quiet" onclick={() => slideBy(6)} disabled={win.max >= win.hi} aria-label="Geser 6 jam lebih akhir">▶</button>
					{/if}
					<button class="btn quiet" onclick={resetView} disabled={!panned && hoverT === null && lockT === null}>{TERMS.now}</button>
				</div>
				<div class="axis" aria-hidden="true">
					<div class="axis-track">
						<div class="ticks">
							{#each ticks as k (k.t)}<span class={['tick', { day: k.day }]} style:left="{framePos(win, k.t)}%">{k.label}</span>{/each}
						</div>
						{#if clockAt !== null && clockAt >= win.min && clockAt <= win.max}<span class="flag" style:left="{framePos(win, clockAt)}%">kini</span>{/if}
						{#if lockT !== null && lockIdx !== null && lockT >= win.min && lockT <= win.max}<span class="flag lock tnum" style:left="{framePos(win, lockT)}%">{fmtClock(c.times[lockIdx], offsetS)}</span>{/if}
					</div>
				</div>
			</div>

			<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
			<div
				class={['lanes', { panning }]}
				bind:this={lanesEl}
				bind:clientWidth={lanesW}
				role="group"
				tabindex="0"
				data-keys="timeline"
				aria-label="Lajur timeline untuk {app.locationName(app.locationId)}. Panah kiri dan kanan memindahkan kursor per jam, Enter mengunci jam itu di sini dan di peta, Home kembali ke jam sekarang, Escape melepas kursor dan kunci."
				onpointerdown={onDown}
				onpointermove={onMove}
				onpointerup={onUp}
				onpointercancel={onCancel}
				onpointerleave={onLeave}
				onkeydown={onKey}
				onblur={() => (hoverT = null)}
			>
				{#each lanes as lane (lane.id)}
					{const has = $derived(laneHas(lane))}
					{const open = $derived(isOpen(lane))}
					{const primary = $derived(isPrimary(lane))}
					{const marks = $derived(marksBy[lane.field])}
					<section class={['lane', { primary, open }]} aria-label={lane.title}>
						<div class="lane-head">
							<button class="lane-btn" aria-expanded={open} disabled={!has} onclick={() => toggleLane(lane)}>
								<i class="chev" aria-hidden="true"></i>
								<span class="lane-title">{lane.title}</span>
								{#if lane.unit}<span class="lane-unit">{lane.unit}</span>{/if}
							</button>
							{#if !has}
								<span class="lane-empty">Tidak ada data untuk lokasi ini</span>
							{:else if blend && shown(blend)}
								<p class="lead tnum">
									Gabungan
									{#if lane.kind === 'rain'}
										{const row = $derived(rainRows.find((r) => r.role === 'blend'))}
										{const v = $derived(votes?.[readBlock])}
										{#if prob}<span>{app.rainBasis === 'equal' ? 'porsi model' : 'peluang'}</span><strong>{pct(prob[readBlock] ?? null)}</strong>{/if}
										{#if row}<strong>{rainText(row, readBlock)}</strong>{/if}
										{#if v && v.of > 0}<span>{v.yes} dari {v.of} model hujan</span>{/if}
									{:else if lane.kind === 'wind'}
										<strong>{windText(blend.wd[readIdx])}</strong>
									{:else}
										<strong>{num(blend[lane.field][readIdx] ?? null, lane.digits)}</strong>
										{#if spreadText(lane)}<span>{spreadText(lane)}</span>{/if}
									{/if}
								</p>
							{/if}
						</div>

						{#if open && marks}
							<div class="lane-body" transition:slide={{ duration: motionMs(DUR.slow), easing: quartOut }}>
								<ul class={['vals', 'tnum', { wide: lane.kind === 'wind' }]}>
									{#if lane.kind === 'chart'}
										{#each visible as s (s.id)}{#if s.role !== 'blend' && hasAny(s[lane.field])}{@render val(s, num(s[lane.field][readIdx] ?? null, lane.digits))}{/if}{/each}
									{:else if lane.kind === 'rain'}
										{#each amountRows as r (r.id)}{#if r.role !== 'blend'}{@render val(r, rainText(r, readBlock))}{/if}{/each}
									{:else if lane.kind === 'wind'}
										{#each windRows as s (s.id)}{#if s.role !== 'blend'}{@render val(s, windText(s.wd[readIdx]))}{/if}{/each}
									{:else}
										{#each cloudRows as s (s.id)}{#if s.role !== 'blend'}{@render val(s, num(s.tcc[readIdx] ?? null, 0))}{/if}{/each}
									{/if}
								</ul>

								{#if lane.kind === 'chart'}
									{const l = $derived(lines[lane.id])}
									<div class="chart-track" data-track>
										<LineChart
											times={c.times}
											series={l.chart}
											band={bands[lane.id] ?? null}
											{offsetS}
											unit={lane.unit}
											height={primary ? 150 : 96}
											xMin={win.min}
											xMax={win.max}
											zeroBased={lane.zero ?? false}
											digits={lane.digits}
											xLabels={false}
											lazy
											cursorAt={hoverT ?? (lockT === null ? null : readT)}
											{focusId}
											ariaLabel="{lane.title} per jam menurut tiap sumber"
										/>
										<div class="over" style:top="{PLOT_PAD_T}px" style:bottom="{PLOT_PAD_B}px"><TimeMarks {marks} /></div>
									</div>
									{#if l.missing.length > 0}
										<p class="lane-note">Tanpa nilai {lane.title.toLowerCase()}: {l.missing.join(', ')}.</p>
									{/if}
								{:else if lane.kind === 'rain' && strip}
									<RainGrid {strip} rows={amountRows} {prob} basis={app.rainBasis} {votes} {marks} {trackPx} {readBlock} {focusId} {primary} />
								{:else if lane.kind === 'wind'}
									<WindStrip rows={wind} {marks} {focusId} {primary} />
									{@render modelRows('wd', windAll)}
								{:else if lane.kind === 'cloud'}
									<HeatStrip rows={heat} blockStarts={cloudStarts} {marks} {trackPx} readBlock={blockIndexOf(cloudStarts, readT, BLOCK_S)} {focusId} {primary} />
									{@render modelRows('tcc', cloudAll)}
								{/if}
								{#if lane.plain}<p class="lane-note">Gabungan di lajur ini rata-rata sederhana antarmodel, belum diverifikasi.</p>{/if}
							</div>
						{/if}
					</section>
				{/each}
			</div>
			<p class="sr-only" aria-live="polite">{announce}</p>

			<details class="table" bind:open={tableOpen}>
				<summary>Lihat sebagai tabel</summary>
				<label class="pick">
					Properti
					<select name="properti" value={tableProp} onchange={(e) => (tablePick = e.currentTarget.value as TableProp)}>
						{#each TABLE_PROPS as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
					</select>
				</label>
				<div class="scroll">
					<table class="tnum">
						<thead>
							<tr>
								<th scope="col">Waktu ({zoneLabel(offsetS)})</th>
								{#each listed as s (s.id)}<th scope="col" title={s.label}>{nameOf(s)}</th>{/each}
							</tr>
						</thead>
						<tbody>
							{#each tableRows as i (i)}
								<tr class={{ past: nowAt !== null && c.times[i] < nowAt }}>
									<th scope="row">{fmtDayClock(c.times[i], offsetS)}</th>
									{#each listed as s (s.id)}<td>{num(s[tableProp][i] ?? null, tableProp === 't' || tableProp === 'precip' || tableProp === 'ws' ? 1 : 0)}</td>{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</details>
		</div>
	{:else if c}
		<p class="lane-note">Deret waktu dari server terlalu pendek untuk digambar.</p>
	{/if}
</Panel>

<style>
	.tl {
		min-width: 0;
	}
	.picknote {
		margin-bottom: 10px;
	}
	.runs {
		margin-bottom: 4px;
		font-size: 12px;
		color: var(--ink-2);
	}

	/* ---- bilah lengket di atas lajur: legenda, jam yang dibaca, sumbu waktu ---- */
	.bar {
		position: sticky;
		top: 0;
		z-index: 4;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 2px 8px;
		padding-top: 6px;
		background: var(--surface);
		border-bottom: 1px solid var(--line-strong);
		box-shadow: -2px 0 0 var(--surface); /* segitiga lajur menonjol sedikit ke kiri */
	}
	.legend {
		grid-column: 1 / -1;
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		margin: 0 0 0 -5px;
		padding: 0;
		font-size: 12px;
	}
	.lg,
	.lg-spread {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 2px 5px;
		white-space: nowrap;
	}
	.lg {
		border: 0;
		border-radius: var(--radius);
		background: none;
		cursor: pointer;
	}
	.lg:hover {
		background: var(--surface-2);
	}
	.lg[aria-pressed='false'] {
		color: var(--ink-2);
		text-decoration: line-through;
	}
	.lg[aria-pressed='false'] :global(.sw) {
		opacity: 0.3;
	}
	.lg-spread {
		color: var(--ink-2);
	}
	.band {
		width: 14px;
		height: 9px;
		border-radius: 1px;
		background: color-mix(in srgb, var(--ink-2) 22%, transparent);
	}
	.when {
		display: flex;
		align-items: baseline;
		gap: 8px;
		min-width: 0;
		font-size: 14px;
		white-space: nowrap;
	}
	.state {
		overflow: hidden;
		text-overflow: ellipsis;
		font-size: 12px;
		color: var(--ink-2);
	}
	.thin {
		font-size: 12px;
		font-weight: 600;
		color: var(--soga);
	}
	.nav {
		display: flex;
		gap: 4px;
	}
	.nav .btn {
		min-height: 26px;
		padding-inline: 8px;
	}
	.axis {
		grid-column: 1 / -1;
		padding-left: var(--ax-l);
		padding-right: var(--ax-r);
	}
	.axis-track {
		position: relative;
		height: 34px;
	}
	.ticks {
		position: absolute;
		inset: 14px 0 0;
		overflow: hidden;
	}
	.tick {
		position: absolute;
		bottom: 0;
		padding-left: 4px;
		border-left: 1px solid var(--line-strong);
		font-size: 11.5px;
		line-height: 15px;
		color: var(--ink-2);
		white-space: nowrap;
		font-stretch: 85%;
	}
	.tick.day {
		color: var(--ink);
		font-weight: 650;
		line-height: 20px;
	}
	.flag {
		position: absolute;
		top: 0;
		translate: -50% 0;
		padding: 0 4px;
		border-radius: 2px;
		background: var(--surface);
		font-size: 11px;
		line-height: 14px;
		color: var(--ink-2);
	}
	.flag.lock {
		background: var(--nila);
		color: var(--nila-ink);
		font-weight: 650;
	}

	/* ---- lajur ---- */
	.lanes {
		touch-action: pan-y;
		outline-offset: 2px;
	}
	.lanes :global([data-track]) {
		cursor: crosshair;
		user-select: none;
	}
	.lanes.panning,
	.lanes.panning :global([data-track]) {
		cursor: grabbing;
	}
	.lane {
		border-bottom: 1px solid var(--line);
		padding: 5px 0 6px;
	}
	.lane-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 4px 12px;
		flex-wrap: wrap;
		min-height: 24px;
	}
	.lane-btn {
		display: inline-flex;
		align-items: baseline;
		gap: 6px;
		padding: 2px 6px 2px 0;
		border: 0;
		background: none;
		font-size: 13px;
		font-weight: 600;
		color: var(--ink-2);
		cursor: pointer;
	}
	.lane.primary .lane-btn {
		color: var(--ink);
		font-weight: 700;
	}
	.lane.primary .lane-title {
		box-shadow: inset 0 -2px 0 var(--nila);
	}
	.lane-btn:disabled {
		cursor: default;
		color: var(--ink-2);
	}
	.chev {
		align-self: center;
		width: 0;
		height: 0;
		border: 4px solid transparent;
		border-left: 6px solid currentColor;
		border-right: 0;
		transition: rotate var(--dur-1) var(--ease-out);
	}
	.lane.open .chev {
		rotate: 90deg;
	}
	.lane-btn:disabled .chev {
		visibility: hidden;
	}
	.lane-unit {
		font-size: 12px;
		font-weight: 500;
		color: var(--ink-2);
	}
	.lane-empty {
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.lead {
		display: flex;
		align-items: baseline;
		gap: 8px;
		padding-right: var(--ax-r);
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.lead strong {
		font-size: 14px;
		font-weight: 700;
		color: var(--ink);
	}
	/* kolom tetap: angka yang berganti saat kursor bergerak tidak menggeser tata letak */
	.vals {
		list-style: none;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(98px, 1fr));
		gap: 0 10px;
		margin: 0;
		padding: 0 var(--ax-r) 0 0;
		font-size: 12px;
		color: var(--ink-2);
	}
	.vals.wide {
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
	}
	.vals li {
		display: flex;
		align-items: center;
		gap: 5px;
		white-space: nowrap;
	}
	.vals .name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.vals strong {
		font-weight: 600;
		color: var(--ink);
	}
	.lane-note {
		margin: 4px 0 0;
		padding-left: var(--ax-l);
		font-size: 12px;
		color: var(--ink-2);
	}
	.more {
		margin: 4px 0 0 var(--ax-l);
		padding: 2px 0;
		border: 0;
		background: none;
		font-size: 12px;
		font-weight: 550;
		color: var(--nila);
		cursor: pointer;
	}
	.more:hover {
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.chart-track {
		position: relative;
		margin-top: 2px;
	}
	/* bidang gambar kanvas: penanda waktu ditumpuk tepat di atasnya */
	.over {
		position: absolute;
		left: var(--ax-l);
		right: var(--ax-r);
		overflow: hidden;
		pointer-events: none;
	}

	/* ---- tabel ---- */
	.table {
		margin-top: 10px;
		font-size: 12.5px;
	}
	summary {
		cursor: pointer;
		color: var(--nila);
		font-weight: 550;
		width: fit-content;
	}
	.pick {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 8px;
		color: var(--ink-2);
	}
	.pick select {
		font: inherit;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		padding: 3px 6px;
	}
	.scroll {
		overflow: auto;
		max-height: 300px;
		margin-top: 8px;
		border: 1px solid var(--line);
		border-radius: var(--radius);
	}
	table {
		border-collapse: collapse;
		width: 100%;
	}
	th,
	td {
		padding: 4px 8px;
		text-align: right;
		white-space: nowrap;
		border-bottom: 1px solid var(--line);
	}
	thead th {
		position: sticky;
		top: 0;
		background: var(--surface-2);
		font-weight: 650;
	}
	tbody th {
		position: sticky;
		left: 0;
		text-align: left;
		font-weight: 550;
		background: var(--surface);
	}
	thead th:first-child {
		left: 0;
		z-index: 1;
		text-align: left;
	}
	tr.past td,
	tr.past th {
		color: var(--ink-2);
	}
</style>
