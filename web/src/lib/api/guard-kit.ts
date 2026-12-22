/**
 * Alat dasar validasi: mengubah nilai yang belum dipercaya menjadi bentuk aman dan mencatat perbaikannya.
 * Dipakai `guards.ts` (semua payload) dan `guards-analysis.ts` (rincian halaman Analisis).
 */
import type { Bit, N } from './types';

const MAX_ISSUES = 40;

export class ShapeError extends Error {
	constructor(
		public path: string,
		detail: string
	) {
		super(`${path}: ${detail}`);
	}
}

export class Ctx {
	issues: string[] = [];
	note(path: string, detail: string) {
		if (this.issues.length < MAX_ISSUES) this.issues.push(`${path}: ${detail}`);
	}
}

export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const num = (v: unknown): N => (isNum(v) ? v : null);
/** arah 0..360 derajat */
export const deg = (v: unknown): N => (isNum(v) && v >= 0 && v <= 360 ? v : null);
/** peluang / keyakinan 0..1: sedikit di luar rentang dijepit, jauh di luar dianggap rusak */
export const unit01 = (v: unknown): N => (isNum(v) && v >= -0.001 && v <= 1.001 ? Math.min(1, Math.max(0, v)) : null);
export const bit = (v: unknown): Bit => (v === 0 || v === 1 ? v : v === true ? 1 : v === false ? 0 : null);
export const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
export const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
export const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
export const int = (v: unknown, fallback = 0): number => (isNum(v) ? Math.max(0, Math.round(v)) : fallback);

export function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null {
	return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

export function obj(v: unknown, path: string): Obj {
	if (!isObj(v)) throw new ShapeError(path, 'bukan objek');
	return v;
}

export function list(ctx: Ctx, v: unknown, path: string): unknown[] {
	if (Array.isArray(v)) return v;
	if (v !== undefined && v !== null) ctx.note(path, 'bukan array');
	else ctx.note(path, 'tidak ada');
	return [];
}

/** Hanya http/https yang boleh menjadi href. */
export function safeUrl(v: unknown): string | null {
	if (typeof v !== 'string') return null;
	try {
		const u = new URL(v);
		return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Deret kolumnar

export interface Axis {
	times: number[];
	/** indeks sumber untuk tiap baris yang dipertahankan */
	src: number[];
	rawLen: number;
}

/** `times` wajib array. Entri yang bukan angka dibuang; urutan dipaksa naik tanpa duplikat. */
export function axis(ctx: Ctx, raw: unknown, path: string): Axis {
	if (!Array.isArray(raw)) throw new ShapeError(path, 'bukan array');
	const pairs: Array<[number, number]> = [];
	for (let i = 0; i < raw.length; i++) {
		const t = raw[i];
		if (isNum(t)) pairs.push([t, i]);
	}
	if (pairs.length !== raw.length) ctx.note(path, 'ada waktu yang bukan angka, baris dibuang');
	let sorted = true;
	for (let i = 1; i < pairs.length; i++) {
		if (pairs[i]![0] <= pairs[i - 1]![0]) {
			sorted = false;
			break;
		}
	}
	if (!sorted) {
		ctx.note(path, 'waktu tidak urut atau ganda, diurutkan ulang');
		pairs.sort((a, b) => a[0] - b[0]);
		let w = 0;
		for (let i = 0; i < pairs.length; i++) {
			if (i === 0 || pairs[i]![0] !== pairs[w - 1]![0]) pairs[w++] = pairs[i]!;
		}
		pairs.length = w;
	}
	return { times: pairs.map((p) => p[0]), src: pairs.map((p) => p[1]), rawLen: raw.length };
}

/** Menyelaraskan satu kolom ke sumbu: kurang → diisi null, lebih → dipotong. */
export function col<T>(ctx: Ctx, ax: Axis, raw: unknown, path: string, coerce: (v: unknown) => T): T[] {
	if (!Array.isArray(raw)) {
		ctx.note(path, raw === undefined ? 'tidak ada' : 'bukan array');
		return ax.src.map(() => coerce(undefined));
	}
	if (raw.length !== ax.rawLen) {
		ctx.note(path, `panjang ${raw.length}, seharusnya ${ax.rawLen}`);
	}
	return ax.src.map((i) => coerce(i < raw.length ? raw[i] : undefined));
}
