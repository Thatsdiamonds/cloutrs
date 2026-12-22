import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

// Uji TypeScript murni: tidak perlu plugin SvelteKit. Plugin Svelte hanya untuk rune di berkas .svelte.ts.
export default defineConfig({
	plugins: [svelte()],
	define: { __API_BASE__: JSON.stringify('/v1'), __API_MOCK__: 'false' },
	test: { environment: 'node', include: ['tests/**/*.test.ts'] }
});
