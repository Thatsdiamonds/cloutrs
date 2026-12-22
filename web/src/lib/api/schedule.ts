/**
 * Kebijakan kapan sebuah payload boleh diambil lagi. Fungsi murni supaya bisa diuji.
 *
 *  - sukses, payload masih segar : tepat setelah `next_update_at` (+ jitter agar klien tidak serentak)
 *  - sukses, payload terlambat   : polling melambat 2 mnt -> 15 mnt
 *  - gagal                       : 30 dtk, 1 mnt, 2 mnt, ... maks 15 mnt (pemutus arus terbuka
 *                                  mulai kegagalan ke-3); Retry-After dihormati
 */

export const BREAKER_THRESHOLD = 3;
const MIN_GAP_S = 60;
const MAX_FAIL_DELAY_S = 900;
const MAX_FRESH_WAIT_S = 2 * 3600;

export interface ScheduleInput {
	/** epoch detik percobaan terakhir; null = belum pernah */
	lastAttemptAt: number | null;
	/** kegagalan beruntun */
	failCount: number;
	/** `next_update_at` payload yang dipegang; null = tidak ada payload */
	nextUpdateAt: number | null;
	/** Retry-After dari kegagalan terakhir, detik */
	retryAfterS: number | null;
	/** berapa kali beruntun server mengembalikan payload yang sudah lewat jadwal */
	lateCount: number;
	/** angka acak 0..1 */
	jitter: number;
}

export function failDelayS(failCount: number, jitter: number, retryAfterS: number | null): number {
	const base = Math.min(MAX_FAIL_DELAY_S, 30 * 2 ** Math.max(0, failCount - 1));
	const d = base * (0.85 + 0.3 * jitter);
	return retryAfterS !== null ? Math.min(3600, Math.max(d, retryAfterS)) : d;
}

export function nextDueAt(i: ScheduleInput): number {
	if (i.lastAttemptAt === null) return 0;
	if (i.failCount > 0) return i.lastAttemptAt + failDelayS(i.failCount, i.jitter, i.retryAfterS);
	if (i.nextUpdateAt !== null && i.nextUpdateAt > i.lastAttemptAt) {
		const due = i.nextUpdateAt + 15 + 45 * i.jitter;
		return Math.min(i.lastAttemptAt + MAX_FRESH_WAIT_S, Math.max(i.lastAttemptAt + MIN_GAP_S, due));
	}
	// payload yang diterima sudah lewat jadwal: server terlambat, jangan dibombardir
	return i.lastAttemptAt + Math.min(MAX_FAIL_DELAY_S, 120 * 1.5 ** i.lateCount);
}

export function breakerOpen(failCount: number): boolean {
	return failCount >= BREAKER_THRESHOLD;
}
