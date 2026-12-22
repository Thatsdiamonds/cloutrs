/**
 * Sistem gerak: satu set kurva dan durasi untuk seluruh aplikasi.
 *
 * Nilainya sama dengan token CSS di app.css (`--ease-*`, `--dur-*`). CSS memakai token;
 * kode yang menggerakkan sesuatu sendiri (kamera peta, kanvas, gulir) memakai modul ini.
 *
 * Aturan pakai:
 *  - muncul atau menanggapi tindakan : kurva "out" (`power2Out`; permukaan besar `power3Out`; `expoOut` untuk yang menyentak lalu tenang)
 *  - berpindah dari A ke B di layar   : `power2InOut`
 *  - menghilang                       : `power2In`, kira-kira 0,6 × durasi masuk
 *  - sengaja linear                   : putaran pemuat, kilau kerangka, dan laju pemutaran waktu
 */

export type Easing = (t: number) => number;

const clamp01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t);

/** Kurva polinomial yang setara dengan power2/power3/expo milik GSAP; `t` dan hasil dalam 0..1. */
export const ease = {
	linear: (t: number): number => clamp01(t),
	/** --ease-out */
	power2Out: (t: number): number => 1 - (1 - clamp01(t)) ** 3,
	/** --ease-out-strong */
	power3Out: (t: number): number => 1 - (1 - clamp01(t)) ** 4,
	/** --ease-in-out */
	power2InOut: (t: number): number => {
		const x = clamp01(t);
		return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
	},
	/** --ease-out-expo */
	expoOut: (t: number): number => {
		const x = clamp01(t);
		return x >= 1 ? 1 : 1 - 2 ** (-10 * x);
	},
	/** --ease-in */
	power2In: (t: number): number => clamp01(t) ** 3
} as const satisfies Record<string, Easing>;

/** Durasi dalam milidetik; pasangan `--dur-1` .. `--dur-4` dan `--dur-map`. */
export const DUR = {
	/** hover, tekan */
	fast: 120,
	/** pertukaran warna dan opasitas, cip, popover */
	base: 200,
	/** lipat lajur, laci, isi yang masuk */
	slow: 320,
	/** gulir panel, geser jendela timeline */
	move: 520,
	/** gerak peta yang dipicu program */
	map: 700
} as const;

const QUERY = '(prefers-reduced-motion: reduce)';
let media: MediaQueryList | null | undefined;

function mediaList(): MediaQueryList | null {
	if (media === undefined) {
		media = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null;
	}
	return media;
}

/** Pengguna meminta gerak dikurangi. Dibaca langsung dari sistem setiap kali dipanggil, jadi ikut berubah tanpa muat ulang. */
export function reducedMotion(): boolean {
	return mediaList()?.matches ?? false;
}

/** Memanggil `fn` setiap kali preferensi gerak berubah. Mengembalikan fungsi untuk berhenti mendengarkan. */
export function onReducedMotionChange(fn: (reduced: boolean) => void): () => void {
	const m = mediaList();
	if (!m) return () => {};
	const handler = (e: MediaQueryListEvent): void => fn(e.matches);
	m.addEventListener('change', handler);
	return () => m.removeEventListener('change', handler);
}

/** Durasi yang menghormati preferensi gerak: 0 bila gerak dikurangi. Untuk API yang menerima durasi, mis. `map.easeTo`. */
export function motionMs(ms: number): number {
	return reducedMotion() ? 0 : ms;
}

export interface TweenOptions {
	from?: number;
	to?: number;
	/** milidetik */
	duration: number;
	easing?: Easing;
	/** dipanggil tiap bingkai dengan nilai sekarang dan kemajuan 0..1 (sebelum kurva) */
	onUpdate: (value: number, progress: number) => void;
	/** dipanggil sekali setelah nilai akhir dikirim; tidak dipanggil bila dibatalkan */
	onDone?: () => void;
	/** pengganti untuk pengujian */
	raf?: (cb: (now: number) => void) => number;
	caf?: (handle: number) => void;
	now?: () => number;
	/** paksa abaikan atau patuhi preferensi gerak; bawaan mengikuti sistem */
	reduced?: boolean;
}

/**
 * Menggerakkan satu angka dari `from` ke `to` dengan requestAnimationFrame.
 * Bila gerak dikurangi (atau durasi 0, atau tidak ada requestAnimationFrame) nilai akhir langsung
 * dikirim pada panggilan ini juga. Mengembalikan fungsi pembatal; membatalkan tidak mengirim nilai akhir.
 */
export function tween(o: TweenOptions): () => void {
	const from = o.from ?? 0;
	const to = o.to ?? 1;
	const easing = o.easing ?? ease.power2Out;
	const raf = o.raf ?? (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
	const caf = o.caf ?? (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);
	const now = o.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
	const reduced = o.reduced ?? reducedMotion();

	if (reduced || !(o.duration > 0) || !raf) {
		o.onUpdate(to, 1);
		o.onDone?.();
		return () => {};
	}

	let handle: number | null = null;
	let cancelled = false;
	const start = now();
	const frame = (): void => {
		if (cancelled) return;
		const p = clamp01((now() - start) / o.duration);
		o.onUpdate(from + (to - from) * easing(p), p);
		if (p >= 1) {
			handle = null;
			o.onDone?.();
		} else {
			handle = raf(frame);
		}
	};
	handle = raf(frame);
	return () => {
		cancelled = true;
		if (handle !== null) caf?.(handle);
		handle = null;
	};
}
