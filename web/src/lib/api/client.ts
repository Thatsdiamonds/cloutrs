/**
 * Klien bertipe: satu-satunya pintu UI ke payload.
 * jaringan (http.ts) -> validasi (guards.ts) -> simpan (cache.ts)
 */
import { CACHE_FORMAT, type PayloadCache } from './cache';
import type { Failure } from './failure';
import { parseAiAnswer, parseEnvelope } from './guards';
import type { Http } from './http';
import { PER_LOCATION_KINDS, type AiAnswer, type AiAskRequest, type EnvelopeOf, type GetKind } from './types';

export type SnapshotSource =
	| 'network' // baru saja dipastikan ke server (200 atau 304)
	| 'cache' // dari cache lokal, belum dipastikan ulang
	| 'sw-cache'; // service worker menjawab dari cadangan karena jaringan gagal

export interface Snapshot<K extends GetKind> {
	env: EnvelopeOf<K>;
	etag: string | null;
	/** epoch detik terakhir kali isi ini dipastikan ke server */
	fetchedAt: number;
	/** perbaikan yang dilakukan validasi; tidak kosong = sebagian data tidak lengkap */
	issues: string[];
	source: SnapshotSource;
}

export type FetchOutcome<K extends GetKind> =
	| { ok: true; snap: Snapshot<K>; notModified: boolean }
	| { ok: false; failure: Failure };

export type AskOutcome = { ok: true; answer: AiAnswer } | { ok: false; failure: Failure };

export interface ClientDeps {
	http: Http;
	cache: PayloadCache;
	/** mis. '/v1' */
	base: string;
	/** epoch detik */
	now: () => number;
}

export interface Client {
	urlFor(kind: GetKind, key: string): string;
	readCached<K extends GetKind>(kind: K, key: string): Promise<Snapshot<K> | null>;
	fetchFresh<K extends GetKind>(
		kind: K,
		key: string,
		opts?: { signal?: AbortSignal; cached?: Snapshot<K> | null }
	): Promise<FetchOutcome<K>>;
	ask(req: AiAskRequest, opts?: { signal?: AbortSignal }): Promise<AskOutcome>;
	clearCache(): Promise<void>;
	cacheBackend(): 'idb' | 'memory';
}

const PATHS: Record<GetKind, string> = {
	locations: '/locations',
	map: '/map',
	forecast: '/forecast',
	compare: '/compare',
	scores: '/scores',
	history: '/history',
	alerts: '/alerts',
	insights: '/insights',
	ai_context: '/ai/context',
	analysis: '/analysis'
};

const AI_TIMEOUT_MS = 30_000;
export const INSIGHTS_LIMIT = 30;

export function cacheId(kind: GetKind, key: string): string {
	return `${kind}:${key}`;
}

export function createClient(deps: ClientDeps): Client {
	const { http, cache, now } = deps;
	const base = deps.base.replace(/\/+$/, '');

	function urlFor(kind: GetKind, key: string): string {
		let url = base + PATHS[kind];
		if (PER_LOCATION_KINDS.has(kind) && key) {
			url += `?loc=${encodeURIComponent(key)}`;
			if (kind === 'insights') url += `&limit=${INSIGHTS_LIMIT}`;
		}
		return url;
	}

	async function readCached<K extends GetKind>(kind: K, key: string): Promise<Snapshot<K> | null> {
		const rec = await cache.get(cacheId(kind, key));
		if (!rec) return null;
		// Cache juga tidak dipercaya: bisa ditulis versi aplikasi lama atau rusak.
		const g = parseEnvelope(rec.payload, kind, key);
		if (!g.ok) {
			void cache.delete(rec.id);
			return null;
		}
		return {
			env: g.value,
			etag: rec.etag,
			fetchedAt: rec.fetchedAt,
			issues: [...new Set([...rec.issues, ...g.issues])].filter((x) => typeof x === 'string'),
			source: 'cache'
		};
	}

	async function persist<K extends GetKind>(kind: K, key: string, s: Snapshot<K>): Promise<void> {
		await cache.put({
			id: cacheId(kind, key),
			v: CACHE_FORMAT,
			etag: s.etag,
			fetchedAt: s.fetchedAt,
			issues: s.issues,
			payload: s.env
		});
	}

	async function fetchFresh<K extends GetKind>(
		kind: K,
		key: string,
		opts: { signal?: AbortSignal; cached?: Snapshot<K> | null } = {}
	): Promise<FetchOutcome<K>> {
		const cached = opts.cached ?? null;
		const url = urlFor(kind, key);
		let r = await http.request(url, { signal: opts.signal, etag: cached?.etag ?? null });

		if (r.ok && r.notModified) {
			if (cached) {
				const snap: Snapshot<K> = { ...cached, fetchedAt: now(), source: 'network' };
				void persist(kind, key, snap);
				return { ok: true, snap, notModified: true };
			}
			// 304 tanpa salinan lokal tidak bisa dipakai: minta penuh
			r = await http.request(url, { signal: opts.signal, etag: null });
		}
		if (!r.ok) return { ok: false, failure: r.failure };
		if (r.notModified) {
			return {
				ok: false,
				failure: { type: 'invalid', reason: 'empty_body', message: '304 tanpa salinan lokal' }
			};
		}

		const g = parseEnvelope(r.json, kind, key);
		if (!g.ok) return { ok: false, failure: g.failure };

		if (r.swFallback) {
			// Jaringan gagal dan service worker memberi salinan lama: pakai isinya,
			// tetapi jangan dicatat sebagai "sudah dipastikan ke server".
			const keep = cached && cached.env.generated_at >= g.value.generated_at ? cached : null;
			const snap: Snapshot<K> = keep
				? { ...keep, source: 'sw-cache' }
				: {
						env: g.value,
						etag: null,
						fetchedAt: cached?.fetchedAt ?? g.value.generated_at,
						issues: g.issues,
						source: 'sw-cache'
					};
			return { ok: true, snap, notModified: false };
		}

		// Server (mis. cadangan disk / CDN basi) bisa memberi payload lebih tua dari yang
		// sudah dipegang. Yang lebih baru tetap dipakai.
		if (cached && cached.env.generated_at > g.value.generated_at) {
			const snap: Snapshot<K> = { ...cached, fetchedAt: now(), source: 'network' };
			void persist(kind, key, snap);
			return { ok: true, snap, notModified: true };
		}

		const snap: Snapshot<K> = {
			env: g.value,
			etag: r.etag,
			fetchedAt: now(),
			issues: g.issues,
			source: 'network'
		};
		void persist(kind, key, snap);
		return { ok: true, snap, notModified: false };
	}

	async function ask(req: AiAskRequest, opts: { signal?: AbortSignal } = {}): Promise<AskOutcome> {
		const r = await http.request(`${base}/ai/ask`, {
			method: 'POST',
			body: req,
			signal: opts.signal,
			timeoutMs: AI_TIMEOUT_MS,
			retries: 0
		});
		if (!r.ok) return { ok: false, failure: r.failure };
		if (r.notModified) {
			return { ok: false, failure: { type: 'invalid', reason: 'empty_body', message: '304' } };
		}
		const g = parseAiAnswer(r.json);
		if (!g.ok) return { ok: false, failure: g.failure };
		return { ok: true, answer: g.value };
	}

	return {
		urlFor,
		readCached,
		fetchFresh,
		ask,
		clearCache: () => cache.clear(),
		cacheBackend: () => cache.backend()
	};
}
