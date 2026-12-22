/**
 * Keadaan aplikasi: satu klien, satu set sumber payload, preferensi tampilan.
 * Komponen hanya membaca dari sini; tidak ada komponen yang memanggil fetch sendiri.
 */
import { createSubscriber } from 'svelte/reactivity';
import { createCache } from '../api/cache';
import { createClient, type Client } from '../api/client';
import { isOverdue } from '../api/freshness';
import { createHttp, defaultSleep } from '../api/http';
import type { Fault, MockState } from '../api/mock/backend';
import { Resource, Ticker, type ResourceView } from '../api/resource';
import {
	DEFAULT_COVERAGE_RADIUS_KM,
	DEFAULT_DERIVED_RADIUS_KM,
	DEFAULT_OBSERVED_RADIUS_KM,
	OBSERVED_NOW_MAX_AGE_S,
	type Attribution,
	type GetKind,
	type Location,
	type ObsStation,
	type ObservedNow,
	type SourceHealth,
	type WeightBasis
} from '../api/types';
import { alertFeed, type AlertFeed } from '../util/card';
import { coverageAt, nearest, type CoverageAt, type CoverageRadii } from '../util/geo';
import { fmtDayClock, zoneLabel } from '../util/time';
import { coversNow, droppedByAxis, hourSpanLabel, indexWindow, isPlaySpeed, locate, nearestSample, nowIndex, type AxisPos, type PlaySpeed } from '../util/timepos';
import { decodeUrlState, encodeUrlState, isUsableTime, URL_TIME_BACK_S, type UrlParams } from '../util/urlstate';

export type Variable = 'hujan' | 'suhu' | 'angin';

export interface Tap {
	lat: number;
	lon: number;
	/** jarak dari koordinat ketukan ke titik terpilih */
	km: number;
	/** mengetuk titiknya langsung, bukan area di sekitarnya */
	onPoint: boolean;
	locationId: string;
}

/** Ketukan yang berlaku untuk lokasi terpilih, dengan keterangan tentang tempat yang diklik itu sendiri. */
export interface TapInfo extends Tap {
	/** lebih jauh dari radius cakupan ke lokasi terdekat */
	outside: boolean;
	/** jangkauan observasi di koordinat yang diklik (bukan di lokasi terpilih); null = daftar stasiun belum ada */
	coverage: CoverageAt | null;
}
export type RangeH = 24 | 48 | 72;
export type { AxisPos, PlaySpeed } from '../util/timepos';

export const IS_MOCK: boolean = __API_MOCK__;
export const API_BASE: string = __API_BASE__;

const PREFS_KEY = 'clout:prefs:v1';
const nowS = (): number => Math.floor(Date.now() / 1000);

/** Membungkus Resource (TS murni) supaya terbaca reaktif di komponen. */
export class Live<K extends GetKind> {
	readonly res: Resource<K>;
	#sub: () => void;
	constructor(res: Resource<K>) {
		this.res = res;
		this.#sub = createSubscriber((update) => res.subscribe(update));
	}
	get view(): ResourceView<K> {
		this.#sub();
		return this.res.view;
	}
	get env() {
		return this.view.snap?.env ?? null;
	}
	get data() {
		return this.view.snap?.env.data ?? null;
	}
	retry = (): void => {
		void this.res.refresh();
	};
}

interface Prefs {
	loc?: string;
	variable?: Variable;
	rangeH?: RangeH;
	compare?: boolean;
	confidence?: boolean;
	coverage?: boolean;
	speed?: number;
	loop?: boolean;
}

function readPrefs(): Prefs {
	try {
		const raw = localStorage.getItem(PREFS_KEY);
		const p: unknown = raw ? JSON.parse(raw) : null;
		return typeof p === 'object' && p !== null ? (p as Prefs) : {};
	} catch {
		return {};
	}
}

const EMPTY_FAULTS: MockState = { faults: new Set<Fault>(), only: null };
const REQUIRED_ATTRIBUTION: Attribution[] = [
	{ name: 'BMKG', url: 'https://www.bmkg.go.id', note: null },
	{ name: 'Open-Meteo', url: 'https://open-meteo.com', note: null },
	{ name: 'Iowa Environmental Mesonet', url: 'https://mesonet.agron.iastate.edu', note: null }
];

class App {
	/** epoch detik, diperbarui pewaktu; dipakai untuk semua label "X menit lalu" */
	now = $state(nowS());
	browserOnline = $state(true);
	started = $state(false);

	locationId = $state<string | null>(null);
	/**
	 * Lokasi dipilih secara eksplisit (klik di peta, daftar/pemilih lokasi, tombol perbandingan, atau
	 * tautan yang menyebut `cmp=1`). Perbandingan dan papan skor hanya diambil setelah ini benar; lokasi
	 * bawaan dan lokasi dari tautan biasa tidak memicunya.
	 */
	picked = $state(false);
	/** bertambah tiap kali pengguna memilih lokasi; dipakai tampilan untuk menyorot panel perbandingan */
	pickSeq = $state(0);
	/**
	 * Bertambah tiap kali perbandingan diminta tampil di layar (tombol "Lihat perbandingan", pilihan
	 * lewat papan ketik). Halaman prakiraan menggulir ke panel perbandingan dan memindahkan fokus ke sana.
	 * Naikkan lewat `revealCompare`.
	 */
	revealSeq = $state(0);
	/**
	 * Ketukan peta yang menghasilkan pilihan sekarang: koordinat yang diketuk dan jaraknya ke titik
	 * terpilih. `km: 0` + `onPoint` = mengetuk titiknya langsung. null = dipilih lewat daftar/pemilih/tautan.
	 */
	tap = $state.raw<Tap | null>(null);
	variable = $state<Variable>('hujan');
	rangeH = $state<RangeH>(48);
	compareModels = $state(true);
	showConfidence = $state(false);
	/** Lapisan jangkauan observasi di peta. */
	showCoverage = $state(true);
	/**
	 * Waktu terpilih bersama, epoch detik; null = mengikuti "sekarang".
	 * Satu nilai ini dibaca dan ditulis slider peta, kursor timeline, dan kartu kesimpulan.
	 * Saat diam nilainya tepat di sebuah jam data; selama pemutaran boleh berada di antara dua jam.
	 * Tulis lewat `selectTime`, `stepTime`, `goNow`, atau langsung dari mesin pemutar.
	 */
	cursorT = $state<number | null>(null);
	/** Pemutaran waktu sedang berjalan. Mesin pemutar memajukan `cursorT` selama ini benar. */
	playing = $state(false);
	/** Pengali kecepatan pemutaran: 0,5 / 1 / 2 / 4. Ubah lewat `setSpeed`. */
	speed = $state<PlaySpeed>(1);
	/** Pemutaran kembali ke awal rentang setelah mencapai akhir. Ubah lewat `setLoop`. */
	loop = $state(false);
	chatOpen = $state(false);
	/** Panel bantuan pintasan papan ketik terbuka. */
	helpOpen = $state(false);
	historyActive = $state(false);
	/** Halaman Analisis terbuka: semua payload lokasi diambil, termasuk rincian `analysis`. */
	analysisActive = $state(false);

	faults = $state.raw<MockState>(EMPTY_FAULTS);
	cacheBackend = $state<'idb' | 'memory'>('idb');

	locations!: Live<'locations'>;
	map!: Live<'map'>;
	alerts!: Live<'alerts'>;
	forecast!: Live<'forecast'>;
	compare!: Live<'compare'>;
	scores!: Live<'scores'>;
	aiContext!: Live<'ai_context'>;
	history!: Live<'history'>;
	insights!: Live<'insights'>;
	analysis!: Live<'analysis'>;

	client!: Client;
	#ticker: Ticker | null = null;
	#cleanup: Array<() => void> = [];
	#starting: Promise<void> | null = null;
	#compareMounted = false;
	#compareVisible = false;
	/** koordinat `?tap=` dari URL yang belum bisa dicocokkan karena daftar lokasi belum datang */
	#pendingTap = $state.raw<{ lat: number; lon: number } | null>(null);
	/** `?loc=` yang dibawa URL saat dimuat; null setelah pengguna memilih sendiri */
	#urlLoc: string | null = null;
	/** URL saat dimuat meminta perbandingan terbuka (`cmp=1`) */
	#urlCompare = false;
	/** jam pertama sumbu peta pada pemeriksaan terakhir */
	#mapFrom: number | null = null;

	get online(): boolean {
		return this.browserOnline && !this.faults.faults.has('offline');
	}

	/** Daftar lokasi: dari payload locations; bila gagal, dari titik peta. */
	get locationList(): Location[] {
		// sumber data baru ada setelah start(); membaca `started` membuat pemakai getter ini ikut diperbarui
		if (!this.started) return [];
		const l = this.locations?.data?.locations;
		if (l && l.length) return l;
		const pts = this.map?.data?.points ?? [];
		return pts.map((p) => ({
			id: p.location_id,
			name: p.name,
			region: '',
			lat: p.lat,
			lon: p.lon,
			adm4: null,
			station: null,
			verified: p.verified,
			weights_from: null,
			coverage: p.coverage,
			nearest_station: null
		}));
	}

	get location(): Location | null {
		const id = this.locationId;
		return this.locationList.find((l) => l.id === id) ?? this.forecast?.data?.location ?? null;
	}

	locationName(id: string | null): string {
		if (!id) return '';
		return this.locationList.find((l) => l.id === id)?.name ?? id;
	}

	get offsetS(): number {
		if (!this.started) return 25200;
		return (this.forecast?.env ?? this.map?.env ?? this.locations?.env)?.utc_offset_s ?? 25200;
	}

	/** Atribusi wajib (BMKG dll.) selalu ada, ditambah apa pun dari envelope. */
	get attribution(): Attribution[] {
		const out = new Map<string, Attribution>();
		for (const a of REQUIRED_ATTRIBUTION) out.set(a.name.toLowerCase(), a);
		if (!this.started) return [...out.values()];
		for (const live of [this.forecast, this.map, this.compare, this.locations, this.history, this.analysis]) {
			for (const a of live?.env?.attribution ?? []) out.set(a.name.toLowerCase(), a);
		}
		return [...out.values()];
	}

	/** Status per sumber, digabung dari semua envelope yang dipegang (percobaan terbaru menang). */
	get sources(): SourceHealth[] {
		const out = new Map<string, SourceHealth>();
		if (!this.started) return [];
		for (const live of [this.map, this.forecast, this.compare, this.scores]) {
			for (const s of live?.env?.health.sources ?? []) {
				const prev = out.get(s.id);
				if (!prev || (s.last_attempt_at ?? 0) >= (prev.last_attempt_at ?? 0)) out.set(s.id, s);
			}
		}
		return [...out.values()];
	}

	/** Umpan peringatan dini BMKG: apakah daftar yang dipegang boleh dibaca sebagai "tidak ada yang lain". */
	get alertFeed(): AlertFeed {
		const { snap, failure } = this.alerts.view;
		const env = snap?.env ?? null;
		// `health.state` 'stale' berbicara tentang model cuaca, bukan umpan peringatan, jadi tidak ikut menentukan
		const fresh = this.online && env !== null && failure === null && env.health.state !== 'empty' && !isOverdue(env, this.now);
		return alertFeed(env?.health.sources ?? [], fresh);
	}

	/** Dasar angka hujan di lokasi terpilih. Sebelum prakiraannya termuat, dibaca dari jangkauannya. */
	get rainBasis(): WeightBasis {
		const f = this.forecast.data;
		if (f && f.location.id === this.locationId) return f.weights.basis;
		return this.location?.coverage === 'none' ? 'equal' : this.location?.coverage === 'derived' ? 'borrowed' : 'verified';
	}

	sourceLabel(id: string): string {
		const s = this.sources.find((x) => x.id === id);
		if (s) return s.label;
		return this.compare?.data?.series.find((x) => x.id === id)?.label ?? id;
	}

	start(): Promise<void> {
		this.#starting ??= this.#start();
		return this.#starting;
	}

	async #start(): Promise<void> {
		const prefs = readPrefs();
		if (prefs.variable === 'hujan' || prefs.variable === 'suhu' || prefs.variable === 'angin') this.variable = prefs.variable;
		if (prefs.rangeH === 24 || prefs.rangeH === 48 || prefs.rangeH === 72) this.rangeH = prefs.rangeH;
		this.compareModels = prefs.compare !== false; // bawaan: garis tiap model tampil
		this.showConfidence = prefs.confidence === true;
		this.showCoverage = prefs.coverage !== false; // bawaan: tampil
		if (isPlaySpeed(prefs.speed)) this.speed = prefs.speed;
		this.loop = prefs.loop === true;
		this.browserOnline = navigator.onLine !== false;

		let fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = (u, i) => fetch(u, i);
		if (IS_MOCK) {
			// modul mock hanya ikut ke bundel bila dibangun dengan mode mock
			const m = await import('../api/mock/backend');
			this.faults = m.parseFaultQuery(location.search);
			fetchImpl = m.createMockFetch({ base: API_BASE, now: nowS, state: () => this.faults });
		}
		const cache = createCache({ name: IS_MOCK ? 'clout-mock-v1' : 'clout-v1' });
		this.client = createClient({
			http: createHttp({ fetch: fetchImpl, sleep: defaultSleep, random: Math.random }),
			cache,
			base: API_BASE,
			now: nowS
		});
		const deps = { client: this.client, now: nowS, random: Math.random };
		const mk = <K extends GetKind>(kind: K) => new Live(new Resource(kind, deps));
		this.locations = mk('locations');
		this.map = mk('map');
		this.alerts = mk('alerts');
		this.forecast = mk('forecast');
		this.compare = mk('compare');
		this.scores = mk('scores');
		this.aiContext = mk('ai_context');
		this.history = mk('history');
		this.insights = mk('insights');
		this.analysis = mk('analysis');

		const ticker = new Ticker(
			{
				now: nowS,
				isVisible: () => document.visibilityState !== 'hidden',
				isOnline: () => this.online,
				setInterval: (fn, ms) => setInterval(fn, ms),
				clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>)
			},
			{
				onTick: () => {
					this.now = nowS();
					this.cacheBackend = this.client.cacheBackend();
					this.#reconcileTime();
				}
			}
		);
		this.#ticker = ticker;
		for (const l of this.#all()) ticker.add(l.res);

		const on = (target: EventTarget, type: string, fn: () => void) => {
			target.addEventListener(type, fn);
			this.#cleanup.push(() => target.removeEventListener(type, fn));
		};
		on(document, 'visibilitychange', () => ticker.sync());
		on(window, 'pageshow', () => ticker.sync());
		on(window, 'online', () => {
			this.browserOnline = true;
			ticker.networkRestored();
		});
		on(window, 'offline', () => {
			this.browserOnline = false;
		});

		// Keadaan awal: URL > preferensi tersimpan. Lokasi dan tempat yang diklik divalidasi setelah
		// daftar lokasi datang; waktu yang sudah di luar jendela data diabaikan.
		const url = decodeUrlState(location.search);
		const initial = url.loc || prefs.loc || null;
		this.#urlLoc = url.loc;
		this.#urlCompare = url.compare;
		this.#pendingTap = url.tap;
		if (isUsableTime(url.t, nowS())) this.cursorT = url.t;

		this.locations.res.setKey('');
		this.map.res.setKey('');
		this.alerts.res.setKey('');
		if (initial) this.#applyLocation(initial, url.loc !== null && url.compare);
		this.#cleanup.push(this.locations.res.subscribe(() => this.#reconcileLocation()));
		this.#cleanup.push(
			this.map.res.subscribe(() => {
				this.#reconcileLocation();
				this.#reconcileTime();
			})
		);
		this.#reconcileLocation();
		this.#reconcileTime();

		ticker.sync();
		this.started = true;
	}

	#all(): Array<Live<GetKind>> {
		return [this.locations, this.map, this.alerts, this.forecast, this.compare, this.scores, this.aiContext, this.history, this.insights, this.analysis] as unknown as Array<Live<GetKind>>;
	}

	/**
	 * Pastikan lokasi terpilih ada di daftar; bila tidak, pakai lokasi bawaan.
	 * Tempat yang diklik dari URL dicocokkan di sini, begitu koordinat lokasi tersedia.
	 */
	#reconcileLocation(): void {
		const list = this.locations.res.view.snap?.env.data.locations ?? [];
		const pts = this.map.res.view.snap?.env.data.points ?? [];
		const ids = list.length ? list.map((l) => l.id) : pts.map((p) => p.location_id);
		if (ids.length === 0) return;

		const pending = this.#pendingTap;
		if (pending) {
			this.#pendingTap = null;
			const coords = list.length ? list.map((l) => ({ id: l.id, lat: l.lat, lon: l.lon })) : pts.map((p) => ({ id: p.location_id, lat: p.lat, lon: p.lon }));
			const hit = nearest(coords, pending.lat, pending.lon);
			if (hit) {
				const tap: Tap = { lat: pending.lat, lon: pending.lon, km: hit.km, onPoint: false, locationId: hit.point.id };
				const urlLocKnown = this.#urlLoc !== null && this.#urlLoc === this.locationId && ids.includes(this.#urlLoc);
				if (!urlLocKnown) {
					// tautan hanya membawa koordinat (atau lokasinya tidak dikenal): lokasi terdekat yang dipakai
					this.#applyLocation(hit.point.id, this.#urlCompare);
					this.tap = tap;
				} else if (hit.point.id === this.locationId) {
					this.tap = tap;
				}
			}
		}

		if (this.locationId && ids.includes(this.locationId)) return;
		// tanpa daftar resmi, jangan buang pilihan pengguna hanya karena titik peta belum lengkap
		if (this.locationId && list.length === 0) return;
		const def = this.locations.res.view.snap?.env.data.default_location_id;
		this.#applyLocation(def && ids.includes(def) ? def : ids[0], false);
	}

	#applyLocation(id: string, explicit: boolean): void {
		this.locationId = id;
		this.picked = explicit;
		if (!explicit) this.tap = null;
		this.forecast.res.setKey(id);
		this.aiContext.res.setKey(id);
		this.#syncCompare();
		this.#syncPages();
	}

	/** Pilihan eksplisit lewat daftar atau pemilih lokasi: tidak ada koordinat ketukan. */
	setLocation(id: string): void {
		this.tap = null;
		this.#pick(id);
	}

	/** Mengetuk titik lokasi di peta. */
	pickPoint(id: string): void {
		const l = this.locationList.find((x) => x.id === id);
		this.tap = l ? { lat: l.lat, lon: l.lon, km: 0, onPoint: true, locationId: id } : null;
		this.#pick(id);
	}

	/**
	 * Mengetuk sembarang tempat di peta: data hanya ada di titik-titik tetap, jadi yang dipilih
	 * adalah titik terdekat, dan jaraknya disimpan supaya selalu bisa ditampilkan.
	 */
	pickAt(lat: number, lon: number): void {
		const hit = nearest(this.locationList, lat, lon);
		if (!hit) return;
		this.tap = { lat, lon, km: hit.km, onPoint: false, locationId: hit.point.id };
		this.#pick(hit.point.id);
	}

	/** Memilih ulang lokasi bawaan tetap dihitung sebagai memilih. Pilihan pengguna selalu menang atas isi URL saat dimuat. */
	#pick(id: string): void {
		this.#urlLoc = null;
		this.#pendingTap = null;
		this.pickSeq++;
		if (id === this.locationId && this.picked) return;
		this.#applyLocation(id, true);
		this.savePrefs();
	}

	/**
	 * Meminta perbandingan lokasi terpilih ditampilkan di layar: membukanya bila belum terbuka, lalu
	 * memberi tahu halaman (lewat `revealSeq`) supaya menggulir ke sana dan memindahkan fokus.
	 */
	revealCompare(): void {
		const id = this.locationId;
		if (!id) return;
		if (!this.picked) this.setLocation(id);
		this.revealSeq++;
	}

	/** Menutup perbandingan: kedua payload dilepas dan tidak lagi dijadwalkan. */
	clearPick(): void {
		this.picked = false;
		this.tap = null;
		this.#syncCompare();
	}

	/** Radius cakupan dari payload lokasi (km); ketukan lebih jauh dari ini ditandai di luar cakupan. */
	get coverageKm(): number {
		if (!this.started) return DEFAULT_COVERAGE_RADIUS_KM;
		return this.locations?.data?.coverage_radius_km ?? DEFAULT_COVERAGE_RADIUS_KM;
	}

	/** Ketukan yang berlaku untuk lokasi terpilih, beserta status cakupannya. */
	get tapInfo(): TapInfo | null {
		const t = this.tap;
		if (!t || t.locationId !== this.locationId) return null;
		return { ...t, outside: t.km > this.coverageKm, coverage: this.coverageAt(t.lat, t.lon) };
	}

	/* ---------- jangkauan observasi ---------- */

	/**
	 * Stasiun observasi aktif. Payload lama belum membawa daftarnya; dalam hal itu stasiun milik
	 * tiap lokasi dipakai, supaya jangkauan di sekitar stasiun yang sudah dikenal tetap benar.
	 */
	get stations(): ObsStation[] {
		if (!this.started) return [];
		const d = this.locations?.data;
		if (!d) return [];
		if (d.stations.length) return d.stations;
		const out = new Map<string, ObsStation>();
		for (const l of d.locations) {
			if (l.station && !out.has(l.station.icao)) out.set(l.station.icao, { icao: l.station.icao, name: l.station.name, lat: l.station.lat, lon: l.station.lon });
		}
		return [...out.values()];
	}

	/** Kedua radius jangkauan dari payload lokasi (km). */
	get coverageRadii(): CoverageRadii {
		const d = this.started ? this.locations?.data : null;
		return { observedKm: d?.observed_radius_km ?? DEFAULT_OBSERVED_RADIUS_KM, derivedKm: d?.derived_radius_km ?? DEFAULT_DERIVED_RADIUS_KM };
	}

	/**
	 * Jangkauan observasi di sembarang koordinat (mis. tempat yang diklik), dengan stasiun terdekat dan
	 * jaraknya. null selama daftar stasiun belum ada: tidak tahu bukan berarti tidak terjangkau.
	 */
	coverageAt(lat: number, lon: number): CoverageAt | null {
		if (!this.started || !this.locations?.data) return null;
		return coverageAt(lat, lon, this.stations, this.coverageRadii);
	}

	/**
	 * Laporan stasiun terakhir untuk lokasi terpilih, atau null. Laporan yang sudah lebih dari 3 jam
	 * menurut jam perangkat tidak dikembalikan, juga ketika payload-nya berasal dari cache lama.
	 */
	get observedNow(): ObservedNow | null {
		if (!this.started) return null;
		const d = this.forecast?.data;
		const o = d?.observed_now;
		if (!d || !o || d.location.id !== this.locationId) return null;
		return this.now - o.at <= OBSERVED_NOW_MAX_AGE_S ? o : null;
	}

	/* ---------- waktu terpilih ---------- */

	/** Sumbu waktu peta, atau daftar kosong sebelum payload datang. */
	get #mapTimes(): readonly number[] {
		return (this.started ? this.map?.data?.times : null) ?? [];
	}

	/** Waktu terpilih mengikuti "sekarang". */
	get followingNow(): boolean {
		return this.cursorT === null;
	}

	/** Indeks jam yang sedang berjalan pada sebuah sumbu waktu menurut jam perangkat (bukan `now_index` payload). */
	nowIndexOn(times: readonly number[]): number {
		return nowIndex(times, this.now);
	}

	/** Sumbu itu memuat jam yang sedang berjalan; bila tidak, nilai di `nowIndexOn` hanya data terakhir yang tersimpan. */
	coversNow(times: readonly number[]): boolean {
		return coversNow(times, this.now);
	}

	/**
	 * Posisi waktu terpilih pada sebuah sumbu waktu (peta, perbandingan, per jam, blok 3 jam).
	 * Mengikuti "sekarang" → tepat di cap jam yang sedang berjalan (`frac` 0). null bila sumbu kosong.
	 * `outside` menandai waktu terpilih yang jatuh di luar sumbu itu.
	 */
	posOn(times: readonly number[]): AxisPos | null {
		if (times.length === 0) return null;
		return this.cursorT === null ? this.#nowPos(times) : locate(times, this.cursorT);
	}

	#nowPos(times: readonly number[]): AxisPos {
		const i = nowIndex(times, this.now);
		return { i, frac: 0, t: times[i], outside: coversNow(times, this.now) ? 0 : this.now < times[0] ? -1 : 1 };
	}

	/** Indeks "sekarang" pada sumbu peta menurut jam perangkat. */
	get mapNowIndex(): number {
		return nowIndex(this.#mapTimes, this.now);
	}

	/** Jendela indeks slider peta: beberapa jam ke belakang sampai `rangeH` jam ke depan, dihitung dari jam perangkat. */
	get mapWindow(): { lo: number; hi: number } {
		return indexWindow(this.#mapTimes, this.mapNowIndex, this.rangeH);
	}

	/**
	 * Posisi waktu terpilih pada sumbu peta. null sebelum payload peta datang.
	 * Tidak dijepit ke jendela slider: jam yang dipilih di timeline boleh melewati rentang slider, dan
	 * peta tetap menampilkan jam itu. `outside` hanya menandai waktu di luar seluruh payload peta.
	 */
	get mapPos(): AxisPos | null {
		return this.posOn(this.#mapTimes);
	}

	/** Pengguna memilih jam yang tidak ada di payload peta (mis. jam lampau yang dikunci di timeline). */
	get mapMissesSelection(): boolean {
		return this.cursorT !== null && (this.mapPos?.outside ?? 0) !== 0;
	}

	/**
	 * Posisi yang digambar peta. Bila jam terpilih tidak ada di data peta, peta menampilkan jam yang
	 * sedang berjalan, dan tampilan wajib mengatakannya (`mapMissesSelection`).
	 */
	get mapShown(): AxisPos | null {
		return this.mapMissesSelection ? this.#nowPos(this.#mapTimes) : this.mapPos;
	}

	/** Jam data (epoch detik) yang terdekat dengan waktu terpilih pada sumbu peta; null sebelum payload peta datang. */
	get selectedT(): number | null {
		const times = this.#mapTimes;
		const pos = this.posOn(times);
		return pos ? times[nearestSample(pos, times.length)] : null;
	}

	/**
	 * Label waktu terpilih pada sebuah sumbu: "Rab 12.00–13.00 WIB" selama mengikuti "sekarang" (jam
	 * yang sedang berjalan), selain itu jam data terdekat, mis. "Rab 15.00 WIB". Jam terpilih di luar
	 * sumbu disebut apa adanya. Tanpa argumen memakai sumbu peta.
	 */
	timeLabel(times?: readonly number[]): string {
		const axis = times ?? this.#mapTimes;
		const pos = this.posOn(axis);
		if (!pos) return '';
		const t = this.cursorT !== null && pos.outside !== 0 ? this.cursorT : axis[nearestSample(pos, axis.length)];
		const text = this.cursorT === null && pos.outside === 0 ? hourSpanLabel(t, this.offsetS) : fmtDayClock(t, this.offsetS);
		return `${text} ${zoneLabel(this.offsetS)}`;
	}

	/**
	 * Memilih satu waktu (epoch detik) untuk slider, timeline, dan kartu sekaligus; null = kembali
	 * mengikuti "sekarang". Pilihan langsung dari pengguna menghentikan pemutaran.
	 */
	selectTime(t: number | null): void {
		this.playing = false;
		this.cursorT = t !== null && Number.isFinite(t) ? t : null;
	}

	/** Kembali ke "sekarang" dan menghentikan pemutaran. Satu-satunya arti tombol "Sekarang". */
	goNow(): void {
		this.playing = false;
		this.cursorT = null;
	}

	/** Menggeser waktu terpilih sebanyak `hours` jam data pada sumbu peta, dijepit ke jendela slider. Menghentikan pemutaran. */
	stepTime(hours: number): void {
		const times = this.#mapTimes;
		const pos = this.mapPos;
		if (!pos || !Number.isFinite(hours)) return;
		const w = this.mapWindow;
		// dari luar sumbu, langkah pertama masuk ke jam data paling tepi
		const at = pos.outside === 0 || this.cursorT === null ? nearestSample(pos, times.length) : pos.outside < 0 ? -1 : times.length;
		const next = Math.min(w.hi, Math.max(w.lo, at + Math.round(hours)));
		this.playing = false;
		this.cursorT = times[next];
	}

	setSpeed(speed: PlaySpeed): void {
		if (!isPlaySpeed(speed)) return;
		this.speed = speed;
		this.savePrefs();
	}

	setLoop(loop: boolean): void {
		this.loop = loop;
		this.savePrefs();
	}

	/**
	 * Waktu terpilih yang sudah keluar dari jendela data (lebih dari sehari lalu, atau melewati akhir
	 * prakiraan) dilepas, sehingga tampilan kembali mengikuti "sekarang". Begitu juga jam yang tadinya
	 * ada di peta tetapi hilang ketika payload berikutnya mulai lebih akhir. Waktu dari tautan
	 * dibulatkan ke jam data terdekat.
	 */
	#reconcileTime(): void {
		const t = this.cursorT;
		const times = this.map.res.view.snap?.env.data.times ?? [];
		const prevFrom = this.#mapFrom;
		if (times.length) this.#mapFrom = times[0];
		if (t === null || this.playing) return;
		const last = times.length ? times[times.length - 1] : Infinity;
		if (t < nowS() - URL_TIME_BACK_S || t > last || (times.length > 0 && droppedByAxis(t, prevFrom, times[0]))) {
			this.cursorT = null;
			return;
		}
		const pos = locate(times, t);
		if (pos && pos.outside === 0 && pos.frac > 0) this.cursorT = times[nearestSample(pos, times.length)];
	}

	/* ---------- URL ---------- */

	/**
	 * Parameter query yang mewakili keadaan sekarang (null = hapus dari URL): lokasi, waktu terpilih,
	 * dan tempat yang diklik. Kerangka aplikasi menuliskannya ke URL dengan mengganti entri riwayat.
	 */
	get urlParams(): UrlParams {
		const id = this.locationId;
		const def = this.started ? (this.locations?.data?.default_location_id ?? null) : null;
		const tap = this.tapInfo;
		const params = encodeUrlState({
			// lokasi bawaan yang belum pernah dipilih tidak perlu ditulis, kecuali di halaman Analisis yang tautannya selalu menyebut lokasi
			loc: id !== null && (this.picked || this.analysisActive || id !== def) ? id : null,
			compare: this.picked,
			t: this.cursorT,
			tap: tap && !tap.onPoint ? { lat: tap.lat, lon: tap.lon } : this.#pendingTap
		});
		if (IS_MOCK) {
			params.fault = this.faults.faults.size ? [...this.faults.faults].join(',') : null;
			params.only = this.faults.only ? [...this.faults.only].join(',') : null;
		}
		return params;
	}

	/**
	 * Perbandingan dan skor diambil sesuai permintaan: hanya untuk lokasi yang dipilih pengguna
	 * dan hanya selama panelnya terpasang. Kunci null menghentikan permintaan yang sedang berjalan.
	 */
	#syncCompare(): void {
		const id = this.analysisActive || (this.picked && this.#compareMounted) ? this.locationId : null;
		this.compare?.res.setKey(id);
		this.scores?.res.setKey(id);
	}

	/** Dipanggil halaman yang memuat panel perbandingan saat dipasang dan dilepas. */
	setCompareMounted(mounted: boolean): void {
		this.#compareMounted = mounted;
		this.#syncCompare();
	}

	/** Panel perbandingan terlihat di layar atau tidak: di luar layar datanya disimpan tetapi tidak diperbarui. */
	setCompareVisible(visible: boolean): void {
		this.#compareVisible = visible;
		this.#pauseCompare();
	}

	#pauseCompare(): void {
		const paused = !this.#compareVisible && !this.analysisActive;
		this.compare?.res.setPaused(paused);
		this.scores?.res.setPaused(paused);
		if (!paused) this.#ticker?.tick();
	}

	/** Halaman Riwayat menyalakan dua sumber tambahan; di luar itu keduanya tidak diambil. */
	setHistoryActive(active: boolean): void {
		this.historyActive = active;
		this.#syncPages();
	}

	/** Halaman Analisis menyalakan semua payload lokasi; `analysis` tidak pernah diambil di halaman lain. */
	setAnalysisActive(active: boolean): void {
		this.analysisActive = active;
		this.#syncPages();
		this.#syncCompare();
		this.#pauseCompare();
	}

	#syncPages(): void {
		const history = this.historyActive || this.analysisActive ? this.locationId : null;
		this.history?.res.setKey(history);
		this.insights?.res.setKey(history);
		this.analysis?.res.setKey(this.analysisActive ? this.locationId : null);
	}

	savePrefs(): void {
		try {
			const p: Prefs = {
				loc: this.locationId ?? undefined,
				variable: this.variable,
				rangeH: this.rangeH,
				compare: this.compareModels,
				confidence: this.showConfidence,
				coverage: this.showCoverage,
				speed: this.speed,
				loop: this.loop
			};
			localStorage.setItem(PREFS_KEY, JSON.stringify(p));
		} catch {
			/* penyimpanan diblokir: preferensi hanya berlaku untuk sesi ini */
		}
	}

	refreshAll(): void {
		for (const l of this.#all()) void l.res.refresh();
	}

	/* ---------- hanya mode simulasi ---------- */

	setFaults(next: MockState): void {
		if (!IS_MOCK) return;
		// URL ikut berubah lewat `urlParams`
		this.faults = next;
		this.refreshAll();
	}

	async clearCache(): Promise<void> {
		await this.client.clearCache();
		for (const l of this.#all()) l.res.reset();
	}

	stop(): void {
		this.#ticker?.stop();
		for (const fn of this.#cleanup.splice(0)) fn();
	}
}

export const app = new App();
