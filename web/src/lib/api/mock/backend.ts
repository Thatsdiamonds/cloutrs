/**
 * Pengganti `fetch` untuk mode mock. Mengembalikan objek Response sungguhan, sehingga
 * seluruh jalur asli (batas waktu, coba ulang, parse, validasi, cache) ikut teruji.
 * Setiap skenario terburuk bisa dinyalakan lewat `faults`.
 */
import type { GetKind } from '../types';
import { buildFixture, mockAnswer } from './fixtures';

export const FAULTS = [
	'timeout',
	'http500',
	'http404',
	'ratelimit',
	'notready',
	'html',
	'truncated',
	'wrongkind',
	'schema',
	'nulls',
	'stale',
	'empty',
	'degraded',
	'alertsfail',
	'frozen',
	'offline',
	'slow',
	'flaky',
	'ai_off',
	'ai_fail',
	'ai_slow',
	'nomap',
	'notiles'
] as const;
export type Fault = (typeof FAULTS)[number];

export const FAULT_LABELS: Record<Fault, string> = {
	timeout: 'Server tidak menjawab (timeout)',
	http500: 'HTTP 500',
	http404: 'HTTP 404 lokasi tidak dikenal',
	ratelimit: 'HTTP 429 + Retry-After',
	notready: 'HTTP 503 payload belum dibuat',
	html: 'Balasan HTML dari proxy',
	truncated: 'JSON terpotong',
	wrongkind: 'kind salah',
	schema: 'schema_version tak dikenal',
	nulls: 'null di deret + panjang array tidak sama',
	stale: 'Payload basi (6 jam)',
	empty: 'Belum ada data (health empty)',
	degraded: 'BMKG gagal (HTTP 403)',
	alertsfail: 'Umpan peringatan dini gagal (HTTP 503)',
	frozen: 'Prakiraan GFS macet 50 jam, keluar dari gabungan',
	offline: 'Jaringan putus',
	slow: 'Jaringan lambat (3–5 dtk)',
	flaky: 'Gagal selang-seling',
	ai_off: 'AI belum dipasang',
	ai_fail: 'Penyedia AI gagal (502)',
	ai_slow: 'AI lambat (6 dtk)',
	nomap: 'WebGL / MapLibre tidak tersedia',
	notiles: 'Gaya / ubin peta gagal dimuat'
};

export interface MockState {
	faults: ReadonlySet<Fault>;
	/** batasi galat ke kind tertentu; null = semua */
	only: ReadonlySet<string> | null;
}

export interface MockOptions {
	base: string;
	/** epoch detik */
	now: () => number;
	state: () => MockState;
	/** jeda dasar [min, maks] ms; uji memakai [0, 0] */
	latencyMs?: [number, number];
	random?: () => number;
}

const KIND_BY_PATH: Record<string, GetKind> = {
	'/locations': 'locations',
	'/map': 'map',
	'/forecast': 'forecast',
	'/compare': 'compare',
	'/scores': 'scores',
	'/history': 'history',
	'/alerts': 'alerts',
	'/insights': 'insights',
	'/ai/context': 'ai_context',
	'/analysis': 'analysis'
};

function abortError(): DOMException {
	return new DOMException('The operation was aborted.', 'AbortError');
}

function wait(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(abortError());
		const t = ms === Infinity ? null : setTimeout(done, ms);
		function done() {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}
		function onAbort() {
			if (t !== null) clearTimeout(t);
			reject(abortError());
		}
		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', ...headers }
	});
}

function errorBody(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
	return json(status, { schema_version: 1, kind: 'error', error: { code, message } }, headers);
}

function etagOf(s: string): string {
	let h = 5381;
	for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) | 0;
	return `W/"${(h >>> 0).toString(16)}-${s.length}"`;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** menaburkan null dan memendekkan sebagian kolom */
function sprinkleNulls(v: unknown, key: string, seed: { n: number }): unknown {
	if (Array.isArray(v)) {
		if (['times', 'bbox', 'polygons', 'sectors', 'edges_kmh', 't_err_q'].includes(key)) return v;
		if (v.length > 3 && v.every((x) => x === null || typeof x === 'number')) {
			const out = v.map((x) => ((seed.n = (seed.n * 1103515245 + 12345) & 0x7fffffff) % 100 < 22 ? null : x));
			return key === 't' || key === 'rain_prob' ? out.slice(0, Math.max(1, out.length - 4)) : out;
		}
		return v.map((x) => sprinkleNulls(x, key, seed));
	}
	if (isObj(v)) {
		const out: Obj = {};
		for (const k of Object.keys(v)) out[k] = sprinkleNulls(v[k], k, seed);
		return out;
	}
	return v;
}

function emptyData(kind: GetKind, d: Obj): Obj {
	switch (kind) {
		case 'map':
			return { ...d, times: [], now_index: 0, points: (d.points as Obj[]).map((p) => ({ ...p, rain_prob: [], precip: [], t: [], ws: [], wd: [], confidence: [], skill: { t_mae: null, rain_bss: null, label: null, by_var: null } })) };
		case 'forecast': {
			const s = d.summary as Obj;
			return {
				...d,
				observed_now: null,
				summary: { ...s, text: '', confidence: null, confidence_label: null, sources: [], bmkg_text: null },
				hourly: { times: [], t: [], rh: [], precip: [], ws: [], wd: [], tcc: [], rain_prob: [], confidence: [], t_spread: [], n_models: [] },
				blocks_3h: { times: [], rain_prob: [], precip: [], confidence: [], bmkg_rain: [], bmkg_desc: [] },
				daily: [],
				weights: { basis: 'equal', window_days: 30, n_days: 0, t: {}, rain: {} }
			};
		}
		case 'compare':
			return { ...d, times: [], now_index: 0, series: [], rain_strip: { threshold_mm: 0.5, times: [], rows: [] } };
		case 'scores':
			return { ...d, basis: 'none', window_from: null, window_to: null, rain_base_rate: null, buckets: [], notes: [] };
		case 'history':
			return { ...d, totals: { n_days: 0, t_mae_blend: null, t_mae_best_single: null, best_single_id: null, brier_blend: null, brier_climatology: null, brier_best_single: null, csi_blend: null, csi_best_single: null }, days: [], hourly: { times: [], t_obs: [], t_blend: [] }, confidence_check: [] };
		case 'alerts':
			return { alerts: [] };
		case 'insights':
			return { insights: [] };
		case 'analysis':
			return { ...d, runs: [], verification: null, station: null, notes: { verification: null, station: null } };
		default:
			return d;
	}
}

export function createMockFetch(opts: MockOptions): (input: string, init?: RequestInit) => Promise<Response> {
	const random = opts.random ?? Math.random;
	const [latMin, latMax] = opts.latencyMs ?? [60, 220];
	const base = opts.base.replace(/\/+$/, '');
	const counters = new Map<string, number>();

	return async function mockFetch(input: string, init: RequestInit = {}): Promise<Response> {
		const signal = init.signal;
		const url = new URL(input, 'http://mock.local');
		const basePath = new URL(base, 'http://mock.local').pathname.replace(/\/+$/, '');
		const path = url.pathname.startsWith(basePath) ? url.pathname.slice(basePath.length) : url.pathname;
		const method = (init.method ?? 'GET').toUpperCase();
		const isAsk = path === '/ai/ask';
		const kind: GetKind | null = KIND_BY_PATH[path] ?? null;
		const scope = isAsk ? 'ai_ask' : (kind ?? 'unknown');
		const st = opts.state();
		const on = (f: Fault): boolean => st.faults.has(f) && (st.only === null || st.only.has(scope));

		if (on('offline')) {
			await wait(Math.min(latMin, 30), signal);
			throw new TypeError('Failed to fetch');
		}
		if (on('timeout')) await wait(Infinity, signal);

		let delay = latMin + (latMax - latMin) * random();
		if (on('slow')) delay = 3000 + 2000 * random();
		if (isAsk && on('ai_slow')) delay = 6000;
		if (isAsk && delay < 600 && latMax > 0) delay = 600 + 600 * random();
		await wait(delay, signal);

		if (on('flaky')) {
			const n = (counters.get(scope) ?? 0) + 1;
			counters.set(scope, n);
			if (n % 2 === 1) return errorBody(500, 'internal', 'Galat sementara (simulasi)');
		}
		if (on('http500')) return errorBody(500, 'internal', 'Galat internal (simulasi)');
		if (on('http404')) return errorBody(404, 'not_found', 'Lokasi tidak dikenal (simulasi)');
		if (on('ratelimit')) return errorBody(429, 'rate_limited', 'Terlalu banyak permintaan (simulasi)', { 'retry-after': '30' });
		if (on('notready')) return errorBody(503, 'not_ready', 'Payload belum pernah dibuat (simulasi)', { 'retry-after': '60' });
		if (on('html')) {
			return new Response('<!doctype html><html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1><p>proxy error</p></body></html>', {
				status: 200,
				headers: { 'content-type': 'text/html; charset=utf-8' }
			});
		}

		const now = opts.now();

		if (isAsk) {
			if (method !== 'POST') return errorBody(400, 'bad_request', 'Gunakan POST');
			if (on('ai_off')) return errorBody(503, 'ai_not_configured', 'AI Gateway belum dipasang');
			if (on('ai_fail')) return errorBody(502, 'ai_failed', 'Penyedia AI gagal (simulasi)');
			let req: Obj = {};
			try {
				req = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Obj;
			} catch {
				return errorBody(400, 'bad_request', 'Body bukan JSON');
			}
			const q = typeof req.question === 'string' ? req.question : '';
			if (!q.trim() || q.length > 1000) return errorBody(400, 'bad_request', 'Pertanyaan kosong atau terlalu panjang');
			const a = mockAnswer(String(req.location_id ?? ''), q, { now, bmkgDown: on('degraded'), frozen: on('frozen') });
			if (!a) return errorBody(404, 'not_found', 'Lokasi tidak dikenal');
			return json(200, {
				schema_version: 1,
				kind: 'ai_answer',
				data: { answer: a.answer, model: 'simulasi/clout-dev', chips: a.chips, insight_id: null, generated_at: now }
			});
		}

		if (!kind) return errorBody(404, 'not_found', 'Endpoint tidak dikenal');

		const built = buildFixture(kind, url.searchParams.get('loc') ?? '', {
			now,
			bmkgDown: on('degraded'),
			alertsDown: on('alertsfail'),
			frozen: on('frozen'),
			aiConfigured: !st.faults.has('ai_off')
		});
		if (!built.ok) return errorBody(404, 'not_found', 'Lokasi tidak dikenal');

		let env = built.env as unknown as Obj;
		if (on('stale')) {
			env = {
				...env,
				generated_at: (env.generated_at as number) - 6 * 3600,
				next_update_at: (env.next_update_at as number) - 6 * 3600,
				health: { ...(env.health as Obj), state: 'stale', message: 'Semua sumber prakiraan gagal diperbarui. Menampilkan data lama.' }
			};
		}
		if (on('empty') && kind !== 'locations' && kind !== 'ai_context') {
			env = {
				...env,
				health: { ...(env.health as Obj), state: 'empty', message: 'Belum ada data. Pengambilan pertama sedang berjalan.' },
				data: emptyData(kind, env.data as Obj)
			};
		}
		if (on('nulls')) env = { ...env, data: sprinkleNulls(env.data, '', { n: 7 }) };
		if (on('wrongkind')) env = { ...env, kind: kind === 'map' ? 'forecast' : 'map' };
		if (on('schema')) env = { ...env, schema_version: 2 };

		const body = JSON.stringify(env);
		if (on('truncated')) {
			return new Response(body.slice(0, Math.floor(body.length * 0.6)), {
				status: 200,
				headers: { 'content-type': 'application/json; charset=utf-8' }
			});
		}
		const etag = etagOf(body);
		const inm = new Headers(init.headers).get('if-none-match');
		const age = String(Math.max(0, now - (env.generated_at as number)));
		if (inm && inm === etag) {
			return new Response(null, { status: 304, headers: { etag, 'x-clout-age': age } });
		}
		return new Response(body, {
			status: 200,
			headers: {
				'content-type': 'application/json; charset=utf-8',
				etag,
				'cache-control': 'public, max-age=60, stale-while-revalidate=600, stale-if-error=86400',
				'x-clout-age': age,
				'x-clout-served-from': 'mock'
			}
		});
	};
}

/** `?fault=a,b&only=forecast,compare` -> MockState */
export function parseFaultQuery(search: string): MockState {
	const q = new URLSearchParams(search);
	const faults = new Set<Fault>();
	for (const f of (q.get('fault') ?? '').split(',')) {
		const t = f.trim() as Fault;
		if ((FAULTS as readonly string[]).includes(t)) faults.add(t);
	}
	const only = (q.get('only') ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	return { faults, only: only.length ? new Set(only) : null };
}
