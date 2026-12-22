import type { ErrorCode } from './types';

export type InvalidReason =
	| 'empty_body'
	| 'html'
	| 'not_json'
	| 'truncated'
	| 'wrong_kind'
	| 'wrong_key'
	| 'schema_version'
	| 'shape';

/** Semua cara sebuah permintaan bisa gagal. Tidak ada `throw` yang lolos dari lapisan data. */
export type Failure =
	| { type: 'timeout'; message: string }
	| { type: 'network'; message: string }
	| { type: 'aborted'; message: string }
	| {
			type: 'http';
			status: number;
			code: ErrorCode | null;
			message: string;
			retryAfterS: number | null;
	  }
	| { type: 'invalid'; reason: InvalidReason; message: string };

export type Result<T> = { ok: true; value: T } | { ok: false; failure: Failure };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = <T = never>(failure: Failure): Result<T> => ({ ok: false, failure });

const KNOWN_CODES: ReadonlySet<string> = new Set([
	'bad_request',
	'not_found',
	'rate_limited',
	'internal',
	'ai_failed',
	'not_ready',
	'ai_not_configured'
]);

export function asErrorCode(v: unknown): ErrorCode | null {
	return typeof v === 'string' && KNOWN_CODES.has(v) ? (v as ErrorCode) : null;
}

/** Layak dicoba ulang otomatis? 4xx (selain 408/429) tidak pernah. */
export function isRetryable(f: Failure): boolean {
	switch (f.type) {
		case 'timeout':
		case 'network':
			return true;
		case 'aborted':
			return false;
		case 'http':
			if (f.code === 'ai_not_configured') return false;
			return f.status >= 500 || f.status === 429 || f.status === 408;
		case 'invalid':
			// Body rusak bisa sementara (koneksi terputus, proxy); bentuk/versi salah tidak.
			return (
				f.reason === 'truncated' ||
				f.reason === 'html' ||
				f.reason === 'not_json' ||
				f.reason === 'empty_body'
			);
	}
}

/** Kalimat pendek Bahasa Indonesia untuk ditampilkan apa adanya. */
export function describeFailure(f: Failure): string {
	switch (f.type) {
		case 'timeout':
			return 'Server terlalu lama merespons.';
		case 'network':
			return 'Tidak bisa terhubung ke server.';
		case 'aborted':
			return 'Permintaan dibatalkan.';
		case 'http':
			switch (f.code) {
				case 'not_found':
					return 'Data untuk lokasi ini tidak ditemukan.';
				case 'rate_limited':
					return 'Terlalu banyak permintaan. Coba lagi sebentar lagi.';
				case 'not_ready':
					return 'Data belum pernah dibuat di server. Tunggu pembaruan berikutnya.';
				case 'ai_not_configured':
					return 'Layanan AI belum dipasang di server.';
				case 'ai_failed':
					return 'Penyedia AI gagal menjawab.';
				case 'bad_request':
					return 'Permintaan ditolak server (parameter salah).';
				default:
					return f.status >= 500
						? `Server bermasalah (HTTP ${f.status}).`
						: `Permintaan ditolak (HTTP ${f.status}).`;
			}
		case 'invalid':
			switch (f.reason) {
				case 'html':
					return 'Server membalas dengan halaman web, bukan data.';
				case 'truncated':
					return 'Data dari server terpotong di tengah jalan.';
				case 'schema_version':
					return 'Versi format data tidak dikenali. Muat ulang aplikasi untuk memperbarui.';
				case 'wrong_kind':
				case 'wrong_key':
					return 'Server mengirim data yang tidak sesuai permintaan.';
				case 'empty_body':
					return 'Server membalas tanpa isi.';
				default:
					return 'Data dari server tidak bisa dibaca.';
			}
	}
}
