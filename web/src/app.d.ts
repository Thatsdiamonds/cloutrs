declare global {
	// Konstanta build dari vite.config.ts
	const __API_BASE__: string;
	const __API_MOCK__: boolean;

	interface Window {
		/** diset true setelah aplikasi berhasil terpasang; dipakai pengawas di app.html */
		__cloutBooted?: boolean;
	}
}

export {};

declare module '*?url' {
	const url: string;
	export default url;
}
