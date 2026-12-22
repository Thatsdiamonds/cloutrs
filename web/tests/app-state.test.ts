import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockFetch } from '../src/lib/api/mock/backend';

const H = 3600;
// Rabu 23 Des 2026 12.30 WIB
const NOW = Date.UTC(2026, 11, 23, 5, 30, 0) / 1000;

interface Env {
	next_update_at: number;
	health: { state: string; sources: Array<{ id: string; state: string; last_success_at: number | null }> };
}
type AppModule = typeof import('../src/lib/state/app.svelte');
let app: AppModule['app'];
let asked: string[];
let locationsDown: boolean;
/** mengubah envelope peringatan sebelum sampai ke aplikasi */
let editAlerts: ((env: Env) => void) | null;

/** Membuka aplikasi pada sebuah URL seperti memuat halaman prakiraan, lalu menunggu payload awal. */
async function open(search: string, prefs: Record<string, unknown> | null = null): Promise<void> {
	vi.stubGlobal('location', { search });
	const store = new Map<string, string>(prefs ? [['clout:prefs:v1', JSON.stringify(prefs)]] : []);
	vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
	vi.resetModules();
	app = (await import('../src/lib/state/app.svelte')).app;
	await app.start();
	app.setCompareMounted(true);
	app.setCompareVisible(true);
	await vi.waitFor(() => expect(app.map.data && app.forecast.data && (locationsDown || app.locations.data)).toBeTruthy(), { timeout: 5000 });
	await new Promise((r) => setTimeout(r, 20));
}
const comparisonsAsked = (): string[] => asked.filter((u) => /\/(compare|scores)\b/.test(u));

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
	asked = [];
	locationsDown = false;
	editAlerts = null;
	const backend = createMockFetch({ base: '/v1', now: () => NOW, state: () => ({ faults: new Set(), only: null }), latencyMs: [0, 0] });
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		asked.push(url);
		if (locationsDown && url.includes('/locations')) return new Response('{}', { status: 404 });
		const res = await backend(url, init);
		if (!editAlerts || !url.includes('/alerts')) return res;
		const env = (await res.json()) as Env;
		editAlerts(env);
		return new Response(JSON.stringify(env), { status: 200, headers: { 'content-type': 'application/json' } });
	});
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
	vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => {
	app.stop();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('perbandingan hanya dimuat bila diminta', () => {
	it.each(['', '?loc=semarang', '?loc=semarang&cmp=0', '?tap=-7.1000,110.4000', '?loc=semarang&t=1798012800&tap=-7.1000,110.4000'])('membuka "%s" tidak mengambil compare atau scores', async (search) => {
		await open(search, { loc: 'malang' });
		expect(app.picked).toBe(false);
		expect(comparisonsAsked()).toEqual([]);
		expect(app.locationId).toBe(search ? 'semarang' : 'malang');
	});

	it('tempat yang diklik dari tautan tetap ditampilkan dan tetap ada di URL', async () => {
		await open('?loc=semarang&tap=-7.1000,110.4000');
		expect(app.tapInfo).toMatchObject({ lat: -7.1, lon: 110.4, onPoint: false, coverage: { tier: 'observed' } });
		expect(app.urlParams).toEqual({ loc: 'semarang', cmp: null, t: null, tap: '-7.1000,110.4000' });
	});

	it.each(['?loc=semarang&cmp=1', '?tap=-7.1000,110.4000&cmp=1'])('tautan "%s" memintanya terang-terangan', async (search) => {
		await open(search);
		await vi.waitFor(() => expect(comparisonsAsked()).toHaveLength(2));
		expect(comparisonsAsked().every((u) => u.includes('semarang'))).toBe(true);
	});

	it('memilih lokasi atau menekan tombol perbandingan memuatnya; menutup menghentikannya', async () => {
		await open('?loc=semarang');
		app.revealCompare();
		await vi.waitFor(() => expect(comparisonsAsked()).toHaveLength(2));
		expect(app.urlParams.cmp).toBe('1');
		app.clearPick();
		expect(app.urlParams.cmp).toBeNull();
		expect(app.compare.res.view.snap).toBeNull();
	});
});

describe('satu waktu terpilih', () => {
	it('"sekarang" adalah jam yang sedang berjalan, dengan labelnya sebagai selang', async () => {
		await open('');
		expect(app.mapShown!.t).toBe(NOW + H / 2);
		expect(app.timeLabel()).toBe('Rab 12.00–13.00 WIB');
	});

	it('jam di luar data peta tidak disamarkan menjadi jam lain', async () => {
		await open('');
		const locked = app.map.data!.times[0] - 5 * H;
		app.selectTime(locked);
		expect(app.mapMissesSelection).toBe(true);
		expect(app.timeLabel()).toBe('Rab 01.00 WIB');
		expect(app.mapShown!.t).toBe(NOW + H / 2); // peta: jam yang sedang berjalan
		app.stepTime(1);
		expect(app.cursorT).toBe(app.map.data!.times[app.mapWindow.lo]);
		expect(app.mapMissesSelection).toBe(false);
	});
});

describe('umpan peringatan dini', () => {
	const feedWith = async (edit: (env: Env) => void): Promise<boolean> => {
		editAlerts = edit;
		await open('');
		await vi.waitFor(() => expect(app.alerts.data).toBeTruthy());
		return app.alertFeed.checked;
	};
	const source = (env: Env) => env.health.sources.find((s) => s.id === 'bmkg_alerts')!;

	it.each(['ok', 'degraded', 'stale'])('health "%s" milik model cuaca tidak membuat umpan yang sehat disebut belum dicek', async (state) => {
		expect(
			await feedWith((env) => {
				env.health.state = state;
				source(env).state = 'ok';
			})
		).toBe(true);
	});

	it('umpan yang bermasalah, payload kosong, atau payload tertinggal tetap belum dicek', async () => {
		expect(await feedWith((env) => void (source(env).state = 'stale'))).toBe(false);
		app.stop();
		expect(await feedWith((env) => void (env.health.state = 'empty'))).toBe(false);
		app.stop();
		expect(await feedWith((env) => void (env.next_update_at = NOW - 1801))).toBe(false);
	});

	it('luring atau pengambilan ulang yang gagal menjadikannya belum dicek', async () => {
		expect(await feedWith(() => {})).toBe(true);
		app.browserOnline = false;
		expect(app.alertFeed.checked).toBe(false);
		app.browserOnline = true;
		vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 }));
		await app.alerts.res.refresh();
		expect(app.alerts.view.failure).not.toBeNull();
		expect(app.alertFeed.checked).toBe(false);
	});
});

describe('jangkauan observasi', () => {
	it('tanpa daftar stasiun jangkauannya tidak diketahui, bukan "tidak tersedia"', async () => {
		locationsDown = true;
		await open('');
		expect(app.locationList.length).toBeGreaterThan(0);
		expect(app.coverageAt(-7.29, 112.82)).toBeNull();
		app.pickAt(-7.35, 112.8);
		expect(app.tapInfo!.coverage).toBeNull();
	});
});
