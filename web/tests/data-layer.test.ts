import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createCache, CACHE_FORMAT } from '../src/lib/api/cache';
import { createClient } from '../src/lib/api/client';
import { isRetryable } from '../src/lib/api/failure';
import { isOverdue } from '../src/lib/api/freshness';
import { parseEnvelope } from '../src/lib/api/guards';
import { createHttp, parseRetryAfter } from '../src/lib/api/http';
import { buildFixture, MOCK_LOCATIONS } from '../src/lib/api/mock/fixtures';
import { createMockFetch, parseFaultQuery, type Fault, type MockState } from '../src/lib/api/mock/backend';
import { Resource, Ticker } from '../src/lib/api/resource';
import { breakerOpen, nextDueAt } from '../src/lib/api/schedule';
import { distanceKm, nearest } from '../src/lib/util/geo';

const NOW = 1_798_000_000; // epoch detik tetap untuk semua uji
type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

function jsonRes(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function httpWith(fetch: FetchFn, sleeps: number[] = []) {
	return createHttp({
		fetch,
		random: () => 0.5,
		sleep: async (ms) => {
			sleeps.push(ms);
		}
	});
}

function fixture(kind: Parameters<typeof buildFixture>[0], key = '') {
	const r = buildFixture(kind, key, { now: NOW });
	if (!r.ok) throw new Error('fixture');
	return JSON.parse(JSON.stringify(r.env)) as Record<string, any>;
}

function mockState(...faults: Fault[]): MockState {
	return { faults: new Set(faults), only: null };
}

function mockClient(state: { current: MockState }, cache = createCache({ name: 'x', idb: null }), now = () => NOW) {
	const calls: Array<{ url: string; init?: RequestInit }> = [];
	const inner = createMockFetch({ base: '/v1', now, state: () => state.current, latencyMs: [0, 0] });
	const fetch: FetchFn = (url, init) => {
		calls.push({ url, init });
		return inner(url, init);
	};
	const http = createHttp({ fetch, random: () => 0.5, sleep: async () => {} });
	return { client: createClient({ http, cache, base: '/v1', now }), calls, cache };
}

describe('http: satu jalur fetch', () => {
	it('timeout: gagal bertipe timeout setelah percobaan ulang habis', async () => {
		let calls = 0;
		const fetch: FetchFn = (_u, init) =>
			new Promise((_res, rej) => {
				calls++;
				init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
			});
		const r = await httpWith(fetch).request('/v1/map', { timeoutMs: 15 });
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.failure.type).toBe('timeout');
		expect(calls).toBe(3);
	});

	it('500 lalu sukses: dicoba ulang dengan backoff', async () => {
		let calls = 0;
		const sleeps: number[] = [];
		const fetch: FetchFn = async () => (++calls === 1 ? jsonRes(500, { kind: 'error', error: { code: 'internal', message: 'x' } }) : jsonRes(200, { a: 1 }));
		const r = await httpWith(fetch, sleeps).request('/v1/map');
		expect(r.ok && !r.notModified && r.json).toEqual({ a: 1 });
		expect(calls).toBe(2);
		expect(sleeps).toHaveLength(1);
		expect(sleeps[0]).toBeGreaterThan(0);
	});

	it('404 tidak dicoba ulang', async () => {
		let calls = 0;
		const fetch: FetchFn = async () => {
			calls++;
			return jsonRes(404, { schema_version: 1, kind: 'error', error: { code: 'not_found', message: 'tidak ada' } });
		};
		const r = await httpWith(fetch).request('/v1/forecast?loc=x');
		expect(calls).toBe(1);
		expect(r.ok).toBe(false);
		if (!r.ok && r.failure.type === 'http') {
			expect(r.failure.status).toBe(404);
			expect(r.failure.code).toBe('not_found');
			expect(isRetryable(r.failure)).toBe(false);
		} else throw new Error('harus http');
	});

	it('429 menghormati Retry-After pendek, menyerah pada yang panjang', async () => {
		let calls = 0;
		const sleeps: number[] = [];
		const short: FetchFn = async () => (++calls === 1 ? jsonRes(429, {}, { 'retry-after': '2' }) : jsonRes(200, {}));
		expect((await httpWith(short, sleeps).request('/a')).ok).toBe(true);
		expect(sleeps[0]).toBeGreaterThanOrEqual(2000);

		calls = 0;
		const long: FetchFn = async () => {
			calls++;
			return jsonRes(429, {}, { 'retry-after': '120' });
		};
		const r = await httpWith(long).request('/b');
		expect(calls).toBe(1);
		if (!r.ok && r.failure.type === 'http') expect(r.failure.retryAfterS).toBe(120);
		else throw new Error('harus http 429');
	});

	it('Retry-After: detik dan tanggal HTTP', () => {
		expect(parseRetryAfter('30')).toBe(30);
		expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:30 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(30);
		expect(parseRetryAfter('omong kosong')).toBeNull();
		expect(parseRetryAfter(null)).toBeNull();
	});

	it('body HTML dari proxy -> invalid:html', async () => {
		const fetch: FetchFn = async () => new Response('<!doctype html><html><body>502</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
		const r = await httpWith(fetch).request('/v1/map', { retries: 0 });
		if (!r.ok && r.failure.type === 'invalid') expect(r.failure.reason).toBe('html');
		else throw new Error('harus invalid');
	});

	it('JSON terpotong -> invalid:truncated; body kosong -> empty_body; teks lain -> not_json', async () => {
		const reason = async (body: string) => {
			const r = await httpWith(async () => new Response(body, { status: 200 })).request('/x', { retries: 0 });
			return !r.ok && r.failure.type === 'invalid' ? r.failure.reason : 'ok';
		};
		expect(await reason('{"schema_version":1,"kind":"map","data":{"times":[1,2')).toBe('truncated');
		expect(await reason('')).toBe('empty_body');
		expect(await reason('upstream connect error')).toBe('not_json');
	});

	it('jaringan putus -> network, dicoba ulang lalu gagal', async () => {
		let calls = 0;
		const r = await httpWith(async () => {
			calls++;
			throw new TypeError('Failed to fetch');
		}).request('/x');
		expect(calls).toBe(3);
		if (!r.ok) expect(r.failure.type).toBe('network');
	});

	it('permintaan GET yang sama digabung selama masih berjalan', async () => {
		let calls = 0;
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const http = httpWith(async () => {
			calls++;
			await gate;
			return jsonRes(200, { v: 1 });
		});
		const a = http.request('/v1/map');
		const b = http.request('/v1/map');
		expect(http.inFlight).toBe(1);
		release();
		const [ra, rb] = await Promise.all([a, b]);
		expect(calls).toBe(1);
		expect(ra.ok && rb.ok).toBe(true);
		expect(http.inFlight).toBe(0);
	});

	it('pembatalan: satu pemanggil batal tidak mengganggu yang lain; semua batal -> fetch dibatalkan', async () => {
		let aborted = false;
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const http = httpWith(async (_u, init) => {
			init?.signal?.addEventListener('abort', () => (aborted = true));
			await gate;
			return jsonRes(200, {});
		});
		const c1 = new AbortController();
		const c2 = new AbortController();
		const a = http.request('/v1/map', { signal: c1.signal });
		const b = http.request('/v1/map', { signal: c2.signal });
		c1.abort();
		const ra = await a;
		expect(!ra.ok && ra.failure.type).toBe('aborted');
		expect(aborted).toBe(false);
		c2.abort();
		const rb = await b;
		expect(!rb.ok && rb.failure.type).toBe('aborted');
		expect(aborted).toBe(true);
		release();
	});

	it('POST tidak dicoba ulang otomatis', async () => {
		let calls = 0;
		const r = await httpWith(async () => {
			calls++;
			return jsonRes(502, { kind: 'error', error: { code: 'ai_failed', message: 'x' } });
		}).request('/v1/ai/ask', { method: 'POST', body: { q: 1 } });
		expect(calls).toBe(1);
		expect(r.ok).toBe(false);
	});
});

describe('guards: validasi di batas', () => {
	it('fixture yang sah lolos tanpa catatan untuk semua kind', () => {
		for (const kind of ['locations', 'map', 'alerts'] as const) {
			const g = parseEnvelope(fixture(kind), kind, '');
			expect(g.ok && g.issues).toEqual([]);
		}
		for (const kind of ['forecast', 'compare', 'scores', 'history', 'insights', 'ai_context'] as const) {
			for (const loc of ['keputih', 'malang']) {
				const g = parseEnvelope(fixture(kind, loc), kind, loc);
				expect(g.ok && g.issues, `${kind}:${loc}`).toEqual([]);
			}
		}
	});

	it('kind salah, versi tak dikenal, key lokasi lain, bukan objek', () => {
		const reason = (raw: unknown, kind: 'map' | 'forecast', key = '') => {
			const g = parseEnvelope(raw, kind, key);
			return g.ok ? 'ok' : g.failure.type === 'invalid' ? g.failure.reason : g.failure.type;
		};
		expect(reason(fixture('map'), 'forecast', 'keputih')).toBe('wrong_kind');
		expect(reason({ ...fixture('map'), schema_version: 2 }, 'map')).toBe('schema_version');
		expect(reason({ ...fixture('map'), schema_version: '1' }, 'map')).toBe('schema_version');
		expect(reason(fixture('forecast', 'semarang'), 'forecast', 'keputih')).toBe('wrong_key');
		expect(reason([1, 2, 3], 'map')).toBe('shape');
		expect(reason(null, 'map')).toBe('shape');
		expect(reason({ ...fixture('map'), data: 'x' }, 'map')).toBe('shape');
		expect(reason({ ...fixture('map'), generated_at: 'kemarin' }, 'map')).toBe('shape');
		expect(reason({ schema_version: 1, kind: 'error', error: { code: 'internal', message: '' } }, 'map')).toBe('wrong_kind');
	});

	it('panjang array tidak sama: disamakan dengan times dan dicatat', () => {
		const raw = fixture('compare', 'keputih');
		const n = raw.data.times.length;
		raw.data.series[1].t = raw.data.series[1].t.slice(0, n - 7); // terlalu pendek
		raw.data.series[2].precip = [...raw.data.series[2].precip, 1, 2, 3]; // terlalu panjang
		delete raw.data.series[3].ws; // hilang
		const g = parseEnvelope(raw, 'compare', 'keputih');
		if (!g.ok) throw new Error('harus lolos');
		for (const s of g.value.data.series) {
			for (const k of ['t', 'rh', 'precip', 'ws', 'tcc', 'rain'] as const) expect(s[k]).toHaveLength(n);
		}
		expect(g.value.data.series[1].t.slice(-7).every((v) => v === null)).toBe(true);
		expect(g.value.data.series[3].ws.every((v) => v === null)).toBe(true);
		expect(g.issues.length).toBeGreaterThanOrEqual(3);
	});

	it('null dan nilai sampah di deret angka menjadi null, tidak pernah NaN/string', () => {
		const raw = fixture('map');
		const p = raw.data.points[0];
		p.t[0] = null;
		p.t[1] = 'panas';
		p.t[2] = { v: 1 };
		p.rain_prob[3] = null;
		p.ws = null;
		const text = JSON.stringify(raw).replace('"panas"', '1e999'); // Infinity setelah parse
		const g = parseEnvelope(JSON.parse(text), 'map', '');
		if (!g.ok) throw new Error('harus lolos');
		const q = g.value.data.points[0];
		expect(q.t.slice(0, 3)).toEqual([null, null, null]);
		expect(q.rain_prob[3]).toBeNull();
		expect(q.ws).toHaveLength(g.value.data.times.length);
		expect(q.ws.every((v) => v === null)).toBe(true);
		for (const pt of g.value.data.points) {
			for (const v of [...pt.t, ...pt.rain_prob, ...pt.confidence]) expect(v === null || Number.isFinite(v)).toBe(true);
		}
	});

	it('field tak dikenal diabaikan; enum tak dikenal tidak pernah naik menjadi "terverifikasi"', () => {
		const raw = fixture('forecast', 'malang');
		raw.masa_depan = { x: 1 };
		raw.data.location.field_baru = true;
		raw.data.location.verified = 'ya';
		raw.data.weights.basis = 'super';
		raw.health.state = 'aneh';
		const g = parseEnvelope(raw, 'forecast', 'malang');
		if (!g.ok) throw new Error('harus lolos');
		expect('masa_depan' in g.value).toBe(false);
		expect('field_baru' in g.value.data.location).toBe(false);
		expect(g.value.data.location.verified).toBe(false);
		expect(g.value.data.weights.basis).not.toBe('verified');
		expect(['ok', 'degraded', 'stale', 'empty']).toContain(g.value.health.state);
		expect(g.value.health.state).not.toBe('ok');
	});

	it('times rusak: baris dengan waktu bukan angka dibuang dari semua kolom', () => {
		const raw = fixture('map');
		const n = raw.data.times.length;
		raw.data.times[5] = null;
		const g = parseEnvelope(raw, 'map', '');
		if (!g.ok) throw new Error('harus lolos');
		expect(g.value.data.times).toHaveLength(n - 1);
		expect(g.value.data.points[0].t).toHaveLength(n - 1);
		expect(g.value.data.now_index).toBeLessThan(n - 1);
	});

	it('tautan bukan http(s) tidak pernah menjadi href', () => {
		const raw = fixture('alerts');
		raw.data.alerts[0].source_url = 'javascript:alert(1)';
		raw.attribution[0].url = 'data:text/html,x';
		const g = parseEnvelope(raw, 'alerts', '');
		if (!g.ok) throw new Error('harus lolos');
		expect(g.value.data.alerts[0].source_url).toBeNull();
		expect(g.value.attribution[0].url.startsWith('data:')).toBe(false);
	});
});

describe('kesegaran dan penjadwalan', () => {
	it('basi bila now > next_update_at + 1800', () => {
		const env = fixture('map') as any;
		expect(isOverdue(env, env.next_update_at + 1800)).toBe(false);
		expect(isOverdue(env, env.next_update_at + 1801)).toBe(true);
	});

	it('jadwal: segar -> setelah next_update_at; gagal -> backoff; Retry-After dihormati', () => {
		const base = { lastAttemptAt: 1000, failCount: 0, nextUpdateAt: 4000, retryAfterS: null, lateCount: 0, jitter: 0 };
		expect(nextDueAt({ ...base, lastAttemptAt: null })).toBe(0);
		expect(nextDueAt(base)).toBeGreaterThanOrEqual(4000);
		expect(nextDueAt(base)).toBeLessThan(4100);
		// payload sudah lewat jadwal: polling melambat, tidak pernah lebih cepat dari 2 menit
		expect(nextDueAt({ ...base, nextUpdateAt: 500 })).toBe(1120);
		expect(nextDueAt({ ...base, nextUpdateAt: 500, lateCount: 20 })).toBe(1900);
		const d1 = nextDueAt({ ...base, failCount: 1 }) - 1000;
		const d4 = nextDueAt({ ...base, failCount: 4 }) - 1000;
		const d20 = nextDueAt({ ...base, failCount: 20, jitter: 1 }) - 1000;
		expect(d4).toBeGreaterThan(d1 * 7);
		expect(d20).toBeLessThanOrEqual(900 * 1.15);
		expect(nextDueAt({ ...base, failCount: 1, retryAfterS: 600 })).toBe(1600);
		expect(breakerOpen(2)).toBe(false);
		expect(breakerOpen(3)).toBe(true);
	});
});

describe('cache: terakhir yang diketahui baik', () => {
	const rec = (id: string) => ({ id, v: CACHE_FORMAT, etag: 'W/"1"', fetchedAt: NOW, issues: [], payload: { a: 1 } });

	it('IndexedDB: simpan, baca dari instans baru, hapus', async () => {
		const idb = new IDBFactory();
		const a = createCache({ name: 'clout-test', idb });
		await a.put(rec('map:'));
		expect(a.backend()).toBe('idb');
		const b = createCache({ name: 'clout-test', idb });
		expect((await b.get('map:'))?.payload).toEqual({ a: 1 });
		await b.delete('map:');
		expect(await createCache({ name: 'clout-test', idb }).get('map:')).toBeNull();
	});

	it('IndexedDB tidak ada -> memori', async () => {
		const c = createCache({ name: 'x', idb: null });
		await c.put(rec('map:'));
		expect(c.backend()).toBe('memory');
		expect((await c.get('map:'))?.etag).toBe('W/"1"');
	});

	it('IndexedDB melempar saat dibuka -> memori, tanpa galat', async () => {
		const broken = {
			open() {
				throw new DOMException('The operation is insecure.', 'SecurityError');
			}
		} as unknown as IDBFactory;
		const c = createCache({ name: 'x', idb: broken });
		await c.put(rec('map:'));
		expect((await c.get('map:'))?.id).toBe('map:');
		expect(c.backend()).toBe('memory');
	});

	it('IndexedDB macet (open tidak pernah selesai) -> memori setelah batas waktu', async () => {
		const hung = { open: () => ({}) } as unknown as IDBFactory;
		const c = createCache({ name: 'x', idb: hung, openTimeoutMs: 20 });
		await c.put(rec('map:'));
		expect(c.backend()).toBe('memory');
		expect(await c.get('map:')).not.toBeNull();
	});

	it('kuota habis saat menulis -> tetap terlayani dari memori', async () => {
		const idb = new IDBFactory();
		const c = createCache({ name: 'quota', idb });
		await c.put(rec('a:'));
		const proto = Object.getPrototypeOf(await new Promise<IDBDatabase>((res) => {
			const r = idb.open('quota', 1);
			r.onsuccess = () => res(r.result);
		}));
		const orig = proto.transaction;
		proto.transaction = function () {
			throw new DOMException('quota', 'QuotaExceededError');
		};
		try {
			await c.put(rec('b:'));
			expect((await c.get('b:'))?.id).toBe('b:');
			expect(c.backend()).toBe('memory');
		} finally {
			proto.transaction = orig;
		}
	});

	it('catatan cache yang rusak atau berformat lama dibuang', async () => {
		const idb = new IDBFactory();
		const c = createCache({ name: 'old', idb });
		await c.put({ ...rec('map:'), v: 0 });
		expect(await createCache({ name: 'old', idb }).get('map:')).toBeNull();
	});
});

describe('klien: jaringan -> validasi -> cache', () => {
	it('ETag: permintaan kedua mengirim If-None-Match, 304 memakai salinan lokal', async () => {
		const state = { current: mockState() };
		const { client, calls } = mockClient(state);
		const a = await client.fetchFresh('map', '');
		if (!a.ok) throw new Error('harus sukses');
		expect(a.snap.etag).toBeTruthy();
		const b = await client.fetchFresh('map', '', { cached: a.snap });
		expect(new Headers(calls[1].init?.headers).get('if-none-match')).toBe(a.snap.etag);
		expect(b.ok && b.notModified).toBe(true);
		if (b.ok) expect(b.snap.env).toBe(a.snap.env);
	});

	it('setiap mode galat mock menghasilkan kegagalan bertipe atau payload aman', async () => {
		const run = async (f: Fault) => {
			const { client } = mockClient({ current: mockState(f) });
			return client.fetchFresh('forecast', 'keputih');
		};
		const reason = async (f: Fault) => {
			const r = await run(f);
			if (r.ok) return 'ok';
			return r.failure.type === 'invalid' ? r.failure.reason : r.failure.type === 'http' ? `http${r.failure.status}` : r.failure.type;
		};
		expect(await reason('http500')).toBe('http500');
		expect(await reason('http404')).toBe('http404');
		expect(await reason('ratelimit')).toBe('http429');
		expect(await reason('notready')).toBe('http503');
		expect(await reason('html')).toBe('html');
		expect(await reason('truncated')).toBe('truncated');
		expect(await reason('wrongkind')).toBe('wrong_kind');
		expect(await reason('schema')).toBe('schema_version');
		expect(await reason('offline')).toBe('network');

		const nulls = await run('nulls');
		if (!nulls.ok) throw new Error('nulls harus lolos');
		const h = nulls.snap.env.data.hourly;
		expect(h.t).toHaveLength(h.times.length);
		expect(h.t.some((v) => v === null)).toBe(true);
		expect(nulls.snap.issues.length).toBeGreaterThan(0);

		const stale = await run('stale');
		if (!stale.ok) throw new Error('stale harus lolos');
		expect(stale.snap.env.health.state).toBe('stale');
		expect(isOverdue(stale.snap.env, NOW)).toBe(true);

		const empty = await run('empty');
		if (!empty.ok) throw new Error('empty harus lolos');
		expect(empty.snap.env.health.state).toBe('empty');
		expect(empty.snap.env.data.hourly.times).toHaveLength(0);

		const degraded = await run('degraded');
		if (!degraded.ok) throw new Error('degraded harus lolos');
		expect(degraded.snap.env.health.state).toBe('degraded');
		const bmkg = degraded.snap.env.health.sources.find((s) => s.id === 'bmkg');
		expect(bmkg?.state).toBe('error');
		expect(bmkg?.detail).toBe('HTTP 403');
	});

	it('server memberi payload lebih tua dari salinan lokal: yang lebih baru dipertahankan', async () => {
		let now = NOW;
		const state = { current: mockState() };
		const { client } = mockClient(state, undefined, () => now);
		const a = await client.fetchFresh('map', '');
		if (!a.ok) throw new Error('x');
		state.current = mockState('stale');
		now += 60;
		const b = await client.fetchFresh('map', '', { cached: { ...a.snap, etag: null } });
		if (!b.ok) throw new Error('x');
		expect(b.snap.env.generated_at).toBe(a.snap.env.generated_at);
	});

	it('AI: belum dipasang -> ai_not_configured; gagal -> ai_failed; sukses -> jawaban', async () => {
		const ask = async (...f: Fault[]) => mockClient({ current: mockState(...f) }).client.ask({ location_id: 'keputih', question: 'Hujan sore ini?' });
		const off = await ask('ai_off');
		expect(!off.ok && off.failure.type === 'http' && off.failure.code).toBe('ai_not_configured');
		const bad = await ask('ai_fail');
		expect(!bad.ok && bad.failure.type === 'http' && bad.failure.code).toBe('ai_failed');
		const good = await ask();
		expect(good.ok && good.answer.answer.length > 10).toBe(true);
		const ctx = await mockClient({ current: mockState('ai_off') }).client.fetchFresh('ai_context', 'keputih');
		expect(ctx.ok && ctx.snap.env.data.configured).toBe(false);
		expect(ctx.ok && ctx.snap.env.data.chips.length).toBeGreaterThan(0);
	});
});

describe('resource: salinan baik tidak pernah hilang', () => {
	const settle = async (r: { view: { busy: boolean } }) => {
		for (let i = 0; i < 200 && r.view.busy; i++) await new Promise((res) => setTimeout(res, 1));
	};

	it('jaringan gagal setelah sukses: data lama tetap ada, kegagalan tercatat, pemutus arus terbuka', async () => {
		let now = NOW;
		const state = { current: mockState() };
		const { client } = mockClient(state, undefined, () => now);
		const r = new Resource('forecast', { client, now: () => now, random: () => 0.5 });
		r.setKey('keputih');
		await settle(r);
		expect(r.view.snap?.source).toBe('network');
		expect(r.view.failure).toBeNull();
		const good = r.view.snap;

		state.current = mockState('http500');
		for (let i = 1; i <= 3; i++) {
			now += 1000;
			await r.refresh();
			expect(r.view.snap).toBe(good);
			expect(r.view.failCount).toBe(i);
			expect(r.view.dueAt).toBeGreaterThan(now);
		}
		expect(r.view.failure?.type).toBe('http');
		expect(r.view.breakerOpen).toBe(true);

		state.current = mockState();
		now += 1000;
		await r.refresh();
		expect(r.view.failure).toBeNull();
		expect(r.view.failCount).toBe(0);
		expect(r.view.breakerOpen).toBe(false);
	});

	it('muat ulang saat luring: dilayani dari cache dengan kegagalan jaringan tercatat', async () => {
		const idb = new IDBFactory();
		const state = { current: mockState() };
		const first = mockClient(state, createCache({ name: 'lkg', idb }));
		const r1 = new Resource('forecast', { client: first.client, now: () => NOW, random: () => 0.5 });
		r1.setKey('keputih');
		await settle(r1);
		await new Promise((res) => setTimeout(res, 20)); // tulis cache selesai

		state.current = mockState('offline');
		const second = mockClient(state, createCache({ name: 'lkg', idb }), () => NOW + 7200);
		const r2 = new Resource('forecast', { client: second.client, now: () => NOW + 7200, random: () => 0.5 });
		r2.setKey('keputih');
		await settle(r2);
		expect(r2.view.snap?.source).toBe('cache');
		expect(r2.view.snap?.env.data.summary.text).toBe(r1.view.snap?.env.data.summary.text);
		expect(r2.view.failure?.type).toBe('network');
		expect(isOverdue(r2.view.snap!.env, NOW + 7200)).toBe(true);
	});

	it('tanpa cache dan tanpa jaringan: tidak ada data, kegagalan bertipe, tidak macet sibuk', async () => {
		const { client } = mockClient({ current: mockState('timeout') });
		const http = createHttp({ fetch: createMockFetch({ base: '/v1', now: () => NOW, state: () => mockState('timeout'), latencyMs: [0, 0] }), random: () => 0, sleep: async () => {} });
		void client;
		const c2 = createClient({ http: { request: (u, o) => http.request(u, { ...o, timeoutMs: 10 }), inFlight: 0 }, cache: createCache({ name: 'n', idb: null }), base: '/v1', now: () => NOW });
		const r = new Resource('map', { client: c2, now: () => NOW, random: () => 0.5 });
		r.setKey('');
		await settle(r);
		expect(r.view.busy).toBe(false);
		expect(r.view.snap).toBeNull();
		expect(r.view.cacheChecked).toBe(true);
		expect(r.view.failure?.type).toBe('timeout');
	});

	it('ganti lokasi membatalkan permintaan lama; hasil terlambat tidak menimpa lokasi baru', async () => {
		const aborted: string[] = [];
		const inner = createMockFetch({ base: '/v1', now: () => NOW, state: () => mockState(), latencyMs: [0, 0] });
		const fetch: FetchFn = async (url, init) => {
			init?.signal?.addEventListener('abort', () => aborted.push(url));
			if (url.includes('loc=keputih')) await new Promise((res) => setTimeout(res, 40));
			if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
			return inner(url, init);
		};
		const client = createClient({ http: createHttp({ fetch, random: () => 0, sleep: async () => {} }), cache: createCache({ name: 'n', idb: null }), base: '/v1', now: () => NOW });
		const r = new Resource('forecast', { client, now: () => NOW, random: () => 0.5 });
		r.setKey('keputih');
		await new Promise((res) => setTimeout(res, 5));
		r.setKey('semarang');
		await settle(r);
		await new Promise((res) => setTimeout(res, 60));
		expect(aborted.some((u) => u.includes('loc=keputih'))).toBe(true);
		expect(r.view.key).toBe('semarang');
		expect(r.view.snap?.env.key).toBe('semarang');
	});

	it('refresh saat masih sibuk tidak menumpuk permintaan', async () => {
		const state = { current: mockState() };
		const { client, calls } = mockClient(state);
		const r = new Resource('map', { client, now: () => NOW, random: () => 0.5 });
		r.setKey('');
		void r.refresh();
		void r.refresh();
		await settle(r);
		expect(calls).toHaveLength(1);
	});

	it('penjadwal: berhenti saat tab tersembunyi, diam saat luring, hanya menyentuh yang jatuh tempo', () => {
		let visible = true;
		let online = true;
		let timers = 0;
		const refreshed: string[] = [];
		const item = (name: string, due: boolean) => ({ isDue: () => due, hasten: () => {}, refresh: async () => void refreshed.push(name) });
		const t = new Ticker({ now: () => NOW, isVisible: () => visible, isOnline: () => online, setInterval: () => ++timers, clearInterval: () => void timers-- });
		t.add(item('a', true));
		t.add(item('b', false));
		t.sync();
		expect(t.running).toBe(true);
		expect(refreshed).toEqual(['a']);
		t.sync();
		expect(timers).toBe(1); // tidak ada pewaktu ganda
		expect(refreshed).toHaveLength(2);
		visible = false;
		t.sync();
		expect(t.running).toBe(false);
		t.tick();
		expect(refreshed).toHaveLength(2); // tersembunyi: tidak ada permintaan
		visible = true;
		online = false;
		t.sync();
		expect(refreshed).toHaveLength(2); // luring: tidak ada permintaan
		online = true;
		t.networkRestored();
		expect(refreshed).toHaveLength(3);
	});
});

describe('mock', () => {
	it('?fault= dan ?only= terbaca; nilai tak dikenal dibuang', () => {
		const s = parseFaultQuery('?fault=http500,ngawur,slow&only=forecast');
		expect([...s.faults]).toEqual(['http500', 'slow']);
		expect([...(s.only ?? [])]).toEqual(['forecast']);
		expect(parseFaultQuery('').only).toBeNull();
	});

	it('?only= membatasi galat ke satu kind', async () => {
		const { client } = mockClient({ current: { faults: new Set<Fault>(['http500']), only: new Set(['compare']) } });
		expect((await client.fetchFresh('compare', 'keputih')).ok).toBe(false);
		expect((await client.fetchFresh('forecast', 'keputih')).ok).toBe(true);
	});

	it('lokasi tanpa stasiun ditandai belum terverifikasi dengan bobot pinjaman', async () => {
		const { client } = mockClient({ current: mockState() });
		const f = await client.fetchFresh('forecast', 'malang');
		const s = await client.fetchFresh('scores', 'solo');
		if (!f.ok || !s.ok) throw new Error('x');
		expect(f.snap.env.data.location.verified).toBe(false);
		expect(f.snap.env.data.weights.basis).toBe('borrowed');
		expect(s.snap.env.data.basis).toBe('borrowed');
	});
});

describe('tambahan kontrak bersifat opsional (payload lama di cache tetap sah)', () => {
	const strip = (raw: unknown, path: string[]): unknown => {
		const copy = JSON.parse(JSON.stringify(raw));
		let o = copy;
		for (const k of path.slice(0, -1)) o = o[k];
		delete o[path[path.length - 1]!];
		return copy;
	};

	it('forecast tanpa confidence_status dianggap eksperimental, tanpa catatan perbaikan', () => {
		const raw = strip(fixture('forecast', 'keputih'), ['data', 'summary', 'confidence_status']);
		const g = parseEnvelope(raw, 'forecast', 'keputih');
		expect(g.ok).toBe(true);
		if (!g.ok) return;
		expect(g.value.data.summary.confidence_status).toBe('experimental');
		expect(g.issues).toEqual([]);
	});

	it('history tanpa confidence_check menjadi daftar kosong', () => {
		const raw = strip(fixture('history', 'keputih'), ['data', 'confidence_check']);
		const g = parseEnvelope(raw, 'history', 'keputih');
		expect(g.ok).toBe(true);
		if (!g.ok) return;
		expect(g.value.data.confidence_check).toEqual([]);
		expect(g.issues).toEqual([]);
	});

	it('compare tanpa wd diisi null; baris strip tanpa prob bernilai null', () => {
		const raw = fixture('compare', 'keputih') as { data: { series: Array<Record<string, unknown>>; rain_strip: { rows: Array<Record<string, unknown>> } } };
		const copy = JSON.parse(JSON.stringify(raw)) as typeof raw;
		for (const s of copy.data.series) delete s.wd;
		for (const r of copy.data.rain_strip.rows) delete r.prob;
		const g = parseEnvelope(copy, 'compare', 'keputih');
		expect(g.ok).toBe(true);
		if (!g.ok) return;
		expect(g.value.data.series.every((s) => s.wd.length === g.value.data.times.length && s.wd.every((v) => v === null))).toBe(true);
		expect(g.value.data.rain_strip.rows.every((r) => r.prob === null)).toBe(true);
		expect(g.issues).toEqual([]);
	});

	it('daftar lokasi simulasi: lokasi tanpa stasiun tidak punya deret observasi tetapi tetap punya BMKG', () => {
		for (const l of MOCK_LOCATIONS) {
			const g = parseEnvelope(fixture('compare', l.id), 'compare', l.id);
			expect(g.ok).toBe(true);
			if (!g.ok) continue;
			expect(g.issues).toEqual([]);
			expect(g.value.data.series.some((s) => s.role === 'observation')).toBe(l.station !== null);
			expect(g.value.data.series.some((s) => s.id === 'bmkg')).toBe(true);
		}
	});
});

describe('resource: payload sesuai permintaan (perbandingan)', () => {
	const settle = async (r: { view: { busy: boolean } }) => {
		for (let i = 0; i < 300 && r.view.busy; i++) await new Promise((res) => setTimeout(res, 1));
	};
	/** tiap lokasi dijawab dengan jeda berbeda, supaya jawaban datang tidak berurutan */
	const slowClient = (delays: Record<string, number>, calls: string[] = []) => {
		const inner = createMockFetch({ base: '/v1', now: () => NOW, state: () => mockState(), latencyMs: [0, 0] });
		const fetch: FetchFn = async (url, init) => {
			calls.push(url);
			const loc = /loc=(\w+)/.exec(url)?.[1] ?? '';
			await new Promise((res) => setTimeout(res, delays[loc] ?? 0));
			if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
			return inner(url, init);
		};
		return createClient({ http: createHttp({ fetch, random: () => 0, sleep: async () => {} }), cache: createCache({ name: 'n', idb: null }), base: '/v1', now: () => NOW });
	};

	it('tanpa kunci tidak ada permintaan sama sekali', async () => {
		const calls: string[] = [];
		const r = new Resource('compare', { client: slowClient({}, calls), now: () => NOW, random: () => 0.5 });
		expect(r.isDue(NOW + 99_999)).toBe(false);
		await r.refresh();
		expect(calls).toEqual([]);
		expect(r.view.snap).toBeNull();
	});

	it('ketukan cepat A, B, A, C: yang tampil selalu milik pilihan terakhir', async () => {
		const r = new Resource('compare', { client: slowClient({ keputih: 40, semarang: 5, malang: 25, solo: 1 }), now: () => NOW, random: () => 0.5 });
		const seen: Array<[string | null, string | undefined]> = [];
		r.subscribe(() => seen.push([r.view.key, r.view.snap?.env.key]));
		r.setKey('keputih');
		r.setKey('semarang');
		await new Promise((res) => setTimeout(res, 2));
		r.setKey('keputih');
		r.setKey('malang');
		await settle(r);
		await new Promise((res) => setTimeout(res, 80)); // beri waktu jawaban lama untuk datang
		expect(r.view.key).toBe('malang');
		expect(r.view.snap?.env.key).toBe('malang');
		expect(r.view.snap?.env.data.location_id).toBe('malang');
		// tidak pernah ada saat di mana data satu lokasi berada di bawah kunci lokasi lain
		expect(seen.every(([key, dataKey]) => dataKey === undefined || dataKey === key)).toBe(true);
	});

	it('pilihan dibatalkan: permintaan berjalan dihentikan, jawaban terlambat dibuang, tidak dijadwalkan lagi', async () => {
		const r = new Resource('compare', { client: slowClient({ keputih: 30 }), now: () => NOW, random: () => 0.5 });
		r.setKey('keputih');
		await new Promise((res) => setTimeout(res, 3));
		r.setKey(null);
		await new Promise((res) => setTimeout(res, 60));
		expect(r.view.key).toBeNull();
		expect(r.view.snap).toBeNull();
		expect(r.view.busy).toBe(false);
		expect(r.isDue(NOW + 99_999)).toBe(false);
	});

	it('dijeda: data tetap ada tetapi penjadwal melewatinya; dilanjutkan: kembali terjadwal', async () => {
		let now = NOW;
		const calls: string[] = [];
		const r = new Resource('compare', { client: slowClient({}, calls), now: () => now, random: () => 0.5 });
		const ticker = new Ticker({ now: () => now, isVisible: () => true, isOnline: () => true, setInterval: () => 1, clearInterval: () => {} });
		ticker.add(r);
		r.setKey('keputih'); // pengambilan pertama tetap terjadi walau dijeda
		r.setPaused(true);
		await settle(r);
		expect(r.view.snap?.env.key).toBe('keputih');
		const n = calls.length;
		now += 6 * 3600;
		ticker.tick();
		await settle(r);
		expect(calls.length).toBe(n);
		expect(r.view.snap?.env.key).toBe('keputih');
		r.setPaused(false);
		ticker.tick();
		await settle(r);
		expect(calls.length).toBe(n + 1);
	});

	it('pengambilan sesuai permintaan gagal (404, 500): tercatat sebagai kegagalan, bukan data kosong', async () => {
		for (const fault of ['http404', 'http500'] as const) {
			const { client } = mockClient({ current: mockState(fault) });
			const r = new Resource('compare', { client, now: () => NOW, random: () => 0.5 });
			r.setKey('keputih');
			await settle(r);
			expect(r.view.snap).toBeNull();
			expect(r.view.failure).toMatchObject({ type: 'http', status: fault === 'http404' ? 404 : 500 });
		}
	});
});

describe('ketukan peta: titik terdekat dan radius cakupan', () => {
	it('jarak lingkaran besar masuk akal untuk titik yang dikenal', () => {
		const pati = MOCK_LOCATIONS.find((l) => l.id === 'pati')!;
		const juwana = MOCK_LOCATIONS.find((l) => l.id === 'juwana')!;
		const semarang = MOCK_LOCATIONS.find((l) => l.id === 'semarang')!;
		expect(distanceKm(pati.lat, pati.lon, pati.lat, pati.lon)).toBe(0);
		expect(distanceKm(pati.lat, pati.lon, juwana.lat, juwana.lon)).toBeGreaterThan(11);
		expect(distanceKm(pati.lat, pati.lon, juwana.lat, juwana.lon)).toBeLessThan(15);
		const d = distanceKm(pati.lat, pati.lon, semarang.lat, semarang.lon);
		expect(d).toBeGreaterThan(72);
		expect(d).toBeLessThan(82);
		// simetris
		expect(distanceKm(semarang.lat, semarang.lon, pati.lat, pati.lon)).toBeCloseTo(d, 9);
	});

	it('ketukan di antara dua titik memilih yang terdekat; daftar kosong menghasilkan null', () => {
		const hit = nearest(MOCK_LOCATIONS, -6.72, 111.12); // sedikit di barat Juwana
		expect(hit?.point.id).toBe('juwana');
		expect(hit!.km).toBeLessThan(5);
		const far = nearest(MOCK_LOCATIONS, -8.6, 111.7); // pesisir selatan, jauh dari semua titik
		expect(far!.km).toBeGreaterThan(25);
		expect(nearest([], 0, 0)).toBeNull();
	});

	it('coverage_radius_km dibaca dari payload; hilang atau tidak sah kembali ke 25 tanpa catatan perbaikan', () => {
		const ok = parseEnvelope(fixture('locations'), 'locations', '');
		expect(ok.ok && ok.value.data.coverage_radius_km).toBe(25);
		for (const bad of [undefined, null, 0, -3, 'jauh', Number.NaN]) {
			const raw = fixture('locations');
			if (bad === undefined) delete raw.data.coverage_radius_km;
			else raw.data.coverage_radius_km = bad;
			const g = parseEnvelope(raw, 'locations', '');
			expect(g.ok && g.value.data.coverage_radius_km).toBe(25);
		}
		const custom = fixture('locations');
		custom.data.coverage_radius_km = 40;
		const g = parseEnvelope(custom, 'locations', '');
		expect(g.ok && g.value.data.coverage_radius_km).toBe(40);
	});
});
