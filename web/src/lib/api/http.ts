import { asErrorCode, isRetryable, type Failure } from './failure';

/**
 * Satu jalur fetch untuk semua payload:
 *  - batas waktu per percobaan (AbortController)
 *  - coba ulang terbatas dengan backoff eksponensial + jitter (jaringan/5xx/429, hormati Retry-After)
 *  - tidak pernah coba ulang 4xx
 *  - permintaan GET yang sama dan masih berjalan digabung (de-duplikasi)
 *  - bisa dibatalkan lewat AbortSignal; pembatalan satu pemanggil tidak mengganggu pemanggil lain
 * Fungsi ini tidak pernah melempar: hasilnya selalu HttpResult.
 */

export interface HttpDeps {
	fetch: (input: string, init?: RequestInit) => Promise<Response>;
	/** Jeda yang bisa dibatalkan. Diinjeksi supaya uji tidak menunggu sungguhan. */
	sleep: (ms: number, signal: AbortSignal) => Promise<void>;
	/** 0..1 */
	random: () => number;
}

export interface RequestOptions {
	method?: 'GET' | 'POST';
	/** Akan di-JSON.stringify. */
	body?: unknown;
	etag?: string | null;
	signal?: AbortSignal;
	timeoutMs?: number;
	/** Jumlah percobaan ulang setelah percobaan pertama. */
	retries?: number;
}

export type HttpSuccess =
	| {
			ok: true;
			notModified: false;
			status: number;
			json: unknown;
			etag: string | null;
			/** true bila service worker menyajikan salinan lama karena jaringan gagal */
			swFallback: boolean;
			attempts: number;
	  }
	| { ok: true; notModified: true; status: 304; attempts: number };

export type HttpResult = HttpSuccess | { ok: false; failure: Failure; attempts: number };

export const DEFAULT_TIMEOUT_MS = 8000;
export const DEFAULT_RETRIES = 2;
const BACKOFF_BASE_MS = 400;
const BACKOFF_CAP_MS = 4000;
/** Retry-After lebih lama dari ini tidak ditunggu di dalam permintaan; penjadwal yang menundanya. */
const MAX_INLINE_RETRY_AFTER_S = 5;
export const SW_FALLBACK_HEADER = 'x-clout-sw-fallback';

export function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const t = setTimeout(done, ms);
		function done() {
			clearTimeout(t);
			signal.removeEventListener('abort', done);
			resolve();
		}
		signal.addEventListener('abort', done, { once: true });
	});
}

export function parseRetryAfter(value: string | null, nowMs = Date.now()): number | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (/^\d+(\.\d+)?$/.test(trimmed)) {
		const s = Number(trimmed);
		return Number.isFinite(s) ? Math.min(s, 86400) : null;
	}
	const at = Date.parse(trimmed);
	if (Number.isNaN(at)) return null;
	return Math.min(Math.max(0, Math.round((at - nowMs) / 1000)), 86400);
}

/** Jeda sebelum percobaan ke-(n+1); n mulai dari 1. "Equal jitter": separuh tetap, separuh acak. */
export function backoffMs(n: number, random: number): number {
	const exp = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (n - 1));
	return Math.round(exp / 2 + (exp / 2) * random);
}

export type BodyParse = { ok: true; json: unknown } | { ok: false; failure: Failure };

/** Membaca body sebagai JSON tanpa percaya pada header Content-Type. */
export function parseBody(text: string): BodyParse {
	const t = text.replace(/^\uFEFF/, '').trim();
	if (t === '') {
		return { ok: false, failure: { type: 'invalid', reason: 'empty_body', message: 'body kosong' } };
	}
	try {
		return { ok: true, json: JSON.parse(t) };
	} catch (e) {
		const first = t[0];
		const reason = first === '<' ? 'html' : first === '{' || first === '[' ? 'truncated' : 'not_json';
		return {
			ok: false,
			failure: {
				type: 'invalid',
				reason,
				message: e instanceof Error ? e.message : 'JSON tidak valid'
			}
		};
	}
}

function isObj(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function httpFailure(res: Response, text: string): Failure {
	let code = null;
	let message = `HTTP ${res.status}`;
	const parsed = parseBody(text);
	if (parsed.ok && isObj(parsed.json) && isObj(parsed.json.error)) {
		code = asErrorCode(parsed.json.error.code);
		if (typeof parsed.json.error.message === 'string' && parsed.json.error.message) {
			message = parsed.json.error.message.slice(0, 300);
		}
	}
	if (code === null) {
		if (res.status === 404) code = 'not_found' as const;
		else if (res.status === 429) code = 'rate_limited' as const;
	}
	return {
		type: 'http',
		status: res.status,
		code,
		message,
		retryAfterS: parseRetryAfter(res.headers.get('retry-after'))
	};
}

interface Shared {
	promise: Promise<HttpResult>;
	controller: AbortController;
	subscribers: number;
}

export interface Http {
	request(url: string, opts?: RequestOptions): Promise<HttpResult>;
	/** Jumlah permintaan GET yang sedang berjalan (untuk uji/diagnostik). */
	readonly inFlight: number;
}

export function createHttp(deps: HttpDeps): Http {
	const shared = new Map<string, Shared>();

	async function attempt(
		url: string,
		opts: RequestOptions,
		outer: AbortSignal,
		n: number
	): Promise<HttpResult> {
		if (outer.aborted) {
			return { ok: false, failure: { type: 'aborted', message: 'dibatalkan' }, attempts: n };
		}
		const ctrl = new AbortController();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			ctrl.abort();
		}, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		const onOuterAbort = () => ctrl.abort();
		outer.addEventListener('abort', onOuterAbort, { once: true });

		try {
			const headers: Record<string, string> = { accept: 'application/json' };
			if (opts.etag) headers['if-none-match'] = opts.etag;
			let body: string | undefined;
			if (opts.body !== undefined) {
				headers['content-type'] = 'application/json';
				body = JSON.stringify(opts.body);
			}
			const res = await deps.fetch(url, {
				method: opts.method ?? 'GET',
				headers,
				body,
				signal: ctrl.signal,
				credentials: 'omit'
			});

			if (res.status === 304) {
				return { ok: true, notModified: true, status: 304, attempts: n };
			}
			// Pembacaan body ikut dijaga batas waktu yang sama.
			const text = await res.text();

			if (res.status < 200 || res.status >= 300) {
				return { ok: false, failure: httpFailure(res, text), attempts: n };
			}
			const parsed = parseBody(text);
			if (!parsed.ok) return { ok: false, failure: parsed.failure, attempts: n };
			return {
				ok: true,
				notModified: false,
				status: res.status,
				json: parsed.json,
				etag: res.headers.get('etag'),
				swFallback: res.headers.get(SW_FALLBACK_HEADER) === '1',
				attempts: n
			};
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (outer.aborted) return { ok: false, failure: { type: 'aborted', message }, attempts: n };
			if (timedOut) {
				return { ok: false, failure: { type: 'timeout', message: 'batas waktu habis' }, attempts: n };
			}
			return { ok: false, failure: { type: 'network', message }, attempts: n };
		} finally {
			clearTimeout(timer);
			outer.removeEventListener('abort', onOuterAbort);
		}
	}

	async function run(url: string, opts: RequestOptions, outer: AbortSignal): Promise<HttpResult> {
		const method = opts.method ?? 'GET';
		// POST tidak dicoba ulang otomatis: tidak idempoten, pengguna yang memutuskan.
		const maxRetries = opts.retries ?? (method === 'GET' ? DEFAULT_RETRIES : 0);
		let n = 0;
		for (;;) {
			n += 1;
			const result = await attempt(url, opts, outer, n);
			if (result.ok) return result;
			const f = result.failure;
			if (n > maxRetries || !isRetryable(f)) return result;
			const retryAfter = f.type === 'http' ? f.retryAfterS : null;
			if (retryAfter !== null && retryAfter > MAX_INLINE_RETRY_AFTER_S) return result;
			const wait = Math.max(backoffMs(n, deps.random()), (retryAfter ?? 0) * 1000);
			await deps.sleep(wait, outer);
			if (outer.aborted) {
				return { ok: false, failure: { type: 'aborted', message: 'dibatalkan' }, attempts: n };
			}
		}
	}

	function request(url: string, opts: RequestOptions = {}): Promise<HttpResult> {
		const method = opts.method ?? 'GET';
		const caller = opts.signal;
		if (caller?.aborted) {
			return Promise.resolve({
				ok: false,
				failure: { type: 'aborted', message: 'dibatalkan' },
				attempts: 0
			});
		}

		if (method !== 'GET') {
			const ctrl = new AbortController();
			caller?.addEventListener('abort', () => ctrl.abort(), { once: true });
			return run(url, opts, ctrl.signal);
		}

		const key = `${url}\n${opts.etag ?? ''}`;
		let entry = shared.get(key);
		if (!entry) {
			const controller = new AbortController();
			const created: Shared = {
				controller,
				subscribers: 0,
				promise: run(url, opts, controller.signal).finally(() => {
					if (shared.get(key) === created) shared.delete(key);
				})
			};
			shared.set(key, created);
			entry = created;
		}
		const current = entry;
		current.subscribers += 1;

		if (!caller) return current.promise;

		return new Promise<HttpResult>((resolve) => {
			let settled = false;
			const onAbort = () => {
				if (settled) return;
				settled = true;
				current.subscribers -= 1;
				if (current.subscribers <= 0) {
					// Tidak ada lagi yang menunggu: batalkan permintaan jaringan yang sebenarnya.
					current.controller.abort();
					if (shared.get(key) === current) shared.delete(key);
				}
				resolve({ ok: false, failure: { type: 'aborted', message: 'dibatalkan' }, attempts: 0 });
			};
			caller.addEventListener('abort', onAbort, { once: true });
			void current.promise.then((r) => {
				if (settled) return;
				settled = true;
				caller.removeEventListener('abort', onAbort);
				resolve(r);
			});
		});
	}

	return {
		request,
		get inFlight() {
			return shared.size;
		}
	};
}
