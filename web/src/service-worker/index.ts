/// <reference lib="webworker" />
/**
 * Service worker Clout.
 *  - cangkang aplikasi di-cache saat pasang; navigasi selalu mencoba jaringan dulu supaya
 *    deploy baru langsung terpakai, lalu jatuh ke cangkang tersimpan bila luring
 *  - GET API: jaringan dulu; bila jaringan gagal, salinan terakhir dikirim dengan header
 *    `x-clout-sw-fallback: 1` agar aplikasi tahu itu bukan data segar
 *  - versi baru langsung mengambil alih dan membuang cache versi lama
 */
import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self as sw } from '$app/service-worker';

const SHELL = `clout-shell-${version}`;
const API = 'clout-api-v1';
const API_CACHE_LIMIT = 40;
const NAV_TIMEOUT_MS = 4000;

const scope = sw.registration.scope;
const abs = (p: string): string => new URL(p.replace(/^\//, ''), scope).href;
const shellUrl = scope;
const apiPrefix = new URL(__API_BASE__.replace(/\/+$/, '') + '/', scope).href;

// Fon: hanya subset latin yang dipakai; subset lain diambil browser bila perlu.
const wanted = (p: string): boolean => !p.endsWith('.woff2') || p.includes('latin-wdth-normal');
const immutableUrls = new Set(immutable.map((f) => abs(f.path)));
const precache = [...immutable.map((f) => f.path).filter(wanted), ...assets.map((f) => f.path as string)].map(abs);

sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(SHELL);
			// Satu berkas gagal tidak boleh menggagalkan pemasangan: daring tetap jalan lewat jaringan.
			await Promise.allSettled([cache.add(new Request(shellUrl, { cache: 'reload' })), ...precache.map((u) => cache.add(u))]);
			await sw.skipWaiting();
		})()
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(keys.filter((k) => k.startsWith('clout-shell-') && k !== SHELL).map((k) => caches.delete(k)));
			await sw.clients.claim();
		})()
	);
});

async function trim(cache: Cache, limit: number): Promise<void> {
	const keys = await cache.keys();
	for (let i = 0; i < keys.length - limit; i++) await cache.delete(keys[i]);
}

async function apiFetch(request: Request): Promise<Response> {
	const cache = await caches.open(API);
	try {
		const res = await fetch(request);
		if (res.status === 200) {
			// kunci tanpa header kondisional supaya 304 berikutnya tidak menimpa salinan penuh
			void cache
				.put(request.url, res.clone())
				.then(() => trim(cache, API_CACHE_LIMIT))
				.catch(() => {});
		}
		return res;
	} catch (err) {
		const hit = await cache.match(request.url);
		if (!hit) throw err;
		const headers = new Headers(hit.headers);
		headers.set('x-clout-sw-fallback', '1');
		return new Response(hit.body, { status: 200, headers });
	}
}

async function navigate(request: Request): Promise<Response> {
	const cache = await caches.open(SHELL);
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), NAV_TIMEOUT_MS);
	try {
		const res = await fetch(request, { signal: ctrl.signal });
		// SPA: semua rute memakai cangkang yang sama
		if (res.ok && (res.headers.get('content-type') ?? '').includes('text/html')) {
			void cache.put(shellUrl, res.clone()).catch(() => {});
		}
		return res;
	} catch (err) {
		const hit = await cache.match(shellUrl);
		if (hit) return hit;
		throw err;
	} finally {
		clearTimeout(timer);
	}
}

async function staticFetch(request: Request, cacheFirst: boolean): Promise<Response> {
	const cache = await caches.open(SHELL);
	if (cacheFirst) {
		const hit = await cache.match(request.url);
		if (hit) return hit;
	}
	try {
		const res = await fetch(request);
		if (res.status === 200) void cache.put(request.url, res.clone()).catch(() => {});
		return res;
	} catch (err) {
		const hit = await cache.match(request.url);
		if (hit) return hit;
		throw err;
	}
}

sw.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = request.url;
	if (url.startsWith(apiPrefix)) {
		event.respondWith(apiFetch(request));
		return;
	}
	if (!url.startsWith(scope)) return; // asal lain (ubin peta dll.): biarkan browser
	if (request.mode === 'navigate') {
		event.respondWith(navigate(request));
		return;
	}
	if (request.headers.has('range')) return;
	event.respondWith(staticFetch(request, immutableUrls.has(url)));
});
