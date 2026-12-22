/**
 * Keadaan aplikasi: satu klien, satu set sumber payload, preferensi tampilan.
 * Komponen hanya membaca dari sini; tidak ada komponen yang memanggil fetch sendiri.
 */
import { createSubscriber } from 'svelte/reactivity';
import { createCache } from '../api/cache';
import { createClient, type Client } from '../api/client';
import { createHttp, defaultSleep } from '../api/http';
import type { Fault, MockState } from '../api/mock/backend';
import { Resource, Ticker, type ResourceView } from '../api/resource';
import { DEFAULT_COVERAGE_RADIUS_KM, type Attribution, type GetKind, type Location, type SourceHealth } from '../api/types';
import { nearest } from '../util/geo';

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
export type RangeH = 24 | 48 | 72;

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
	 * Lokasi dipilih secara eksplisit (ketuk titik peta, daftar/pemilih lokasi, atau tautan `?loc=`).
	 * Perbandingan dan papan skor hanya diambil setelah ini benar; lokasi bawaan tidak memicunya.
	 */
	picked = $state(false);
	/** bertambah tiap kali pengguna memilih lokasi; dipakai tampilan untuk menyorot panel perbandingan */
	pickSeq = $state(0);
	/**
	 * Ketukan peta yang menghasilkan pilihan sekarang: koordinat yang diketuk dan jaraknya ke titik
	 * terpilih. `km: 0` + `onPoint` = mengetuk titiknya langsung. null = dipilih lewat daftar/pemilih/tautan.
	 */
	tap = $state.raw<Tap | null>(null);
	variable = $state<Variable>('hujan');
	rangeH = $state<RangeH>(48);
	compareModels = $state(true);
	showConfidence = $state(false);
	/** indeks pada map.times; null = ikuti "sekarang" */
	timeIndex = $state<number | null>(null);
	chatOpen = $state(false);
	historyActive = $state(false);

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

	client!: Client;
	#ticker: Ticker | null = null;
	#cleanup: Array<() => void> = [];
	#starting: Promise<void> | null = null;
	#compareMounted = false;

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
			weights_from: null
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
		for (const live of [this.forecast, this.map, this.compare, this.locations, this.history]) {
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

		// Lokasi awal: ?loc= > preferensi tersimpan. Divalidasi setelah daftar lokasi datang.
		const fromUrl = new URLSearchParams(location.search).get('loc');
		const initial = fromUrl || prefs.loc || null;

		this.locations.res.setKey('');
		this.map.res.setKey('');
		this.alerts.res.setKey('');
		if (initial) this.#applyLocation(initial, !!fromUrl);
		this.#cleanup.push(this.locations.res.subscribe(() => this.#reconcileLocation()));
		this.#cleanup.push(this.map.res.subscribe(() => this.#reconcileLocation()));
		this.#reconcileLocation();

		ticker.sync();
		this.started = true;
	}

	#all(): Array<Live<GetKind>> {
		return [this.locations, this.map, this.alerts, this.forecast, this.compare, this.scores, this.aiContext, this.history, this.insights] as unknown as Array<Live<GetKind>>;
	}

	/** Pastikan lokasi terpilih ada di daftar; bila tidak, pakai lokasi bawaan. */
	#reconcileLocation(): void {
		const list = this.locations.res.view.snap?.env.data.locations ?? [];
		const pts = this.map.res.view.snap?.env.data.points ?? [];
		const ids = list.length ? list.map((l) => l.id) : pts.map((p) => p.location_id);
		if (ids.length === 0) return;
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
		this.history.res.setKey(this.historyActive ? id : null);
		this.insights.res.setKey(this.historyActive ? id : null);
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

	/** Memilih ulang lokasi bawaan tetap dihitung sebagai memilih. */
	#pick(id: string): void {
		this.pickSeq++;
		if (id === this.locationId && this.picked) return;
		this.#applyLocation(id, true);
		this.savePrefs();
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
	get tapInfo(): (Tap & { outside: boolean }) | null {
		const t = this.tap;
		if (!t || t.locationId !== this.locationId) return null;
		return { ...t, outside: t.km > this.coverageKm };
	}

	/**
	 * Perbandingan dan skor diambil sesuai permintaan: hanya untuk lokasi yang dipilih pengguna
	 * dan hanya selama panelnya terpasang. Kunci null menghentikan permintaan yang sedang berjalan.
	 */
	#syncCompare(): void {
		const id = this.picked && this.#compareMounted ? this.locationId : null;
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
		this.compare?.res.setPaused(!visible);
		this.scores?.res.setPaused(!visible);
		if (visible) this.#ticker?.tick();
	}

	/** Halaman Riwayat menyalakan dua sumber tambahan; di luar itu keduanya tidak diambil. */
	setHistoryActive(active: boolean): void {
		this.historyActive = active;
		const id = active ? this.locationId : null;
		this.history?.res.setKey(id);
		this.insights?.res.setKey(id);
	}

	savePrefs(): void {
		try {
			const p: Prefs = {
				loc: this.locationId ?? undefined,
				variable: this.variable,
				rangeH: this.rangeH,
				compare: this.compareModels,
				confidence: this.showConfidence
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
		this.faults = next;
		try {
			const url = new URL(location.href);
			if (next.faults.size) url.searchParams.set('fault', [...next.faults].join(','));
			else url.searchParams.delete('fault');
			if (next.only) url.searchParams.set('only', [...next.only].join(','));
			else url.searchParams.delete('only');
			history.replaceState(history.state, '', url);
		} catch {
			/* abaikan */
		}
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
