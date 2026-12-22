/**
 * Keadaan tampilan yang ikut di URL, supaya tautan bisa dibagikan dan muat ulang kembali ke tempat yang sama:
 *
 *   ?loc=semarang            lokasi terpilih; perbandingannya tertutup dan tidak diambil
 *   &cmp=1                   perbandingan lokasi itu terbuka
 *   &t=1798020000            waktu terpilih (epoch detik); tidak ada = mengikuti "sekarang"
 *   &tap=-7.1234,110.4321    tempat yang diklik di peta (lintang,bujur)
 *
 * Parameter lain di URL (mis. `fault` dan `only` pada mode simulasi) tidak disentuh.
 */

export interface UrlState {
	loc: string | null;
	/** perbandingan terbuka; hanya bila tautannya menyebutkannya terang-terangan */
	compare: boolean;
	t: number | null;
	tap: { lat: number; lon: number } | null;
}

/** Nilai parameter yang akan ditulis; null = hapus parameter itu dari URL. */
export type UrlParams = Record<string, string | null>;

export const URL_KEYS = ['loc', 'cmp', 't', 'tap'] as const;

const LOC_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const TAP_DECIMALS = 4; // sekitar 11 m

/** Waktu dari tautan hanya dipakai bila masih di dalam jendela data: 24 jam lalu sampai 72 jam ke depan. */
export const URL_TIME_BACK_S = 25 * 3600;
export const URL_TIME_AHEAD_S = 73 * 3600;

export function isUsableTime(t: number | null, nowS: number): t is number {
	return t !== null && Number.isFinite(t) && t >= nowS - URL_TIME_BACK_S && t <= nowS + URL_TIME_AHEAD_S;
}

function parseTap(v: string | null): UrlState['tap'] {
	if (!v) return null;
	const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(v.trim());
	if (!m) return null;
	const lat = Number(m[1]);
	const lon = Number(m[2]);
	if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
	return { lat, lon };
}

/** Membaca keadaan dari string query (`location.search`). Nilai yang tidak sah diabaikan, bukan diperbaiki. */
export function decodeUrlState(search: string): UrlState {
	const q = new URLSearchParams(search);
	const rawLoc = q.get('loc');
	const loc = rawLoc !== null && LOC_RE.test(rawLoc) ? rawLoc : null;
	const rawT = q.get('t');
	const t = rawT !== null && /^\d{9,11}$/.test(rawT) ? Number(rawT) : null;
	return { loc, compare: q.get('cmp') === '1', t, tap: parseTap(q.get('tap')) };
}

/** Parameter yang mewakili sebuah keadaan. Bawaan (tanpa lokasi, mengikuti sekarang) menghasilkan semua null. */
export function encodeUrlState(s: UrlState): UrlParams {
	const loc = s.loc !== null && LOC_RE.test(s.loc) ? s.loc : null;
	const t = s.t !== null && Number.isFinite(s.t) && s.t > 0 ? String(Math.round(s.t)) : null;
	const tap = loc !== null && s.tap ? `${s.tap.lat.toFixed(TAP_DECIMALS)},${s.tap.lon.toFixed(TAP_DECIMALS)}` : null;
	return { loc, cmp: loc !== null && s.compare ? '1' : null, t, tap };
}

/**
 * Menerapkan `params` ke string query yang ada dan mengembalikan query baru ('' atau diawali '?').
 * Parameter yang tidak disebut dipertahankan beserta urutannya.
 */
export function mergeSearch(search: string, params: UrlParams): string {
	const q = new URLSearchParams(search);
	for (const [k, v] of Object.entries(params)) {
		if (v === null || v === '') q.delete(k);
		else q.set(k, v);
	}
	// koma aman di dalam query dan membuat tautan lebih mudah dibaca
	const out = q.toString().replace(/%2C/gi, ',');
	return out ? `?${out}` : '';
}
