import { defineConfig } from 'vitest/config';

// Uji lapisan data murni TypeScript: tidak perlu plugin SvelteKit.
export default defineConfig({
	define: { __API_BASE__: JSON.stringify('/v1'), __API_MOCK__: 'false' },
	test: { environment: 'node', include: ['tests/**/*.test.ts'] }
});
