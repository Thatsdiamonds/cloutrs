/**
 * Pendaftaran service worker dengan alur pembaruan yang tidak bisa menjebak pengguna:
 *  - SW baru langsung aktif (skipWaiting + clients.claim di sisi SW)
 *  - halaman dimuat ulang satu kali ketika SW baru mengambil alih, kecuali pengguna sedang mengetik
 *  - bila sebuah chunk gagal dimuat (cangkang lama menunjuk berkas yang sudah tidak ada),
 *    cache dibuang dan halaman dimuat ulang satu kali
 */
import { resolve } from '$app/paths';

const RELOAD_FLAG = 'clout:reloaded-for';

function reloadOnce(reason: string): void {
	try {
		if (sessionStorage.getItem(RELOAD_FLAG) === reason) return;
		sessionStorage.setItem(RELOAD_FLAG, reason);
	} catch {
		return; // tanpa penanda kita tidak bisa menjamin "satu kali"; lebih baik tidak memuat ulang
	}
	location.reload();
}

async function dropCaches(): Promise<void> {
	try {
		const keys = await caches.keys();
		await Promise.all(keys.filter((k) => k.startsWith('clout-')).map((k) => caches.delete(k)));
	} catch {
		/* abaikan */
	}
}

export function registerServiceWorker(): void {
	// Chunk yang hilang setelah deploy baru: pulihkan diri.
	window.addEventListener('vite:preloadError', (e) => {
		e.preventDefault();
		void dropCaches().then(() => reloadOnce('preload-error'));
	});

	if (!('serviceWorker' in navigator)) return;
	const hadController = !!navigator.serviceWorker.controller;
	navigator.serviceWorker.addEventListener('controllerchange', () => {
		if (!hadController) return; // pemasangan pertama: tidak perlu memuat ulang
		const el = document.activeElement;
		const typing = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
		if (typing) return; // jangan membuang ketikan; versi baru dipakai pada pemuatan berikutnya
		reloadOnce('sw-update:' + Date.now().toString(36).slice(0, 5));
	});

	const url = resolve('/') + 'service-worker.js';
	navigator.serviceWorker
		.register(url, { type: 'module', updateViaCache: 'none' })
		.then((reg) => {
			// periksa versi baru saat tab kembali terlihat
			document.addEventListener('visibilitychange', () => {
				if (document.visibilityState === 'visible') void reg.update().catch(() => {});
			});
		})
		.catch((err) => console.warn('[sw] pendaftaran gagal', err));
}
