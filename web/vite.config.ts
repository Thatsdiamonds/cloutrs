import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-static';
import { defineConfig, loadEnv } from 'vite';

/**
 * Variabel lingkungan (dibaca saat build / dev, bukan saat runtime):
 *   PUBLIC_API_BASE  basis API, bawaan '/v1'
 *   PUBLIC_API_MOCK  '1' = data simulasi tanpa backend (sama dengan `--mode mock`)
 *   CLOUT_API_PROXY  target proxy dev untuk '/v1', bawaan http://127.0.0.1:8787
 */
export default defineConfig(({ mode }) => {
	// loadEnv sudah menggabungkan berkas .env dan variabel proses yang berawalan ini
	const env = loadEnv(mode, '.', ['PUBLIC_', 'CLOUT_']);
	const apiBase = (env.PUBLIC_API_BASE || '/v1').replace(/\/+$/, '');
	const mock = mode === 'mock' || env.PUBLIC_API_MOCK === '1';
	const proxyTarget = env.CLOUT_API_PROXY || 'http://127.0.0.1:8787';

	return {
		plugins: [
			sveltekit({
				// SPA statis: satu halaman cadangan, cocok untuk Cloudflare Pages
				adapter: adapter({ fallback: 'index.html' }),
				// didaftarkan manual di src/lib/pwa.ts supaya alur pembaruan terkendali
				serviceWorker: { register: false },
				version: { pollInterval: 5 * 60_000 },
				compilerOptions: { runes: true }
			})
		],
		define: {
			__API_BASE__: JSON.stringify(apiBase),
			__API_MOCK__: JSON.stringify(mock)
		},
		server: {
			proxy: { '/v1': { target: proxyTarget, changeOrigin: true } }
		},
		preview: {
			proxy: { '/v1': { target: proxyTarget, changeOrigin: true } }
		},
		build: { target: 'es2022' }
	};
});
