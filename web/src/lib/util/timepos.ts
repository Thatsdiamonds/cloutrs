/**
 * Satu model waktu untuk slider peta, kursor timeline, dan kartu kesimpulan.
 *
 * Waktu terpilih disimpan sebagai epoch detik, bukan indeks, karena tiap payload punya sumbu
 * waktunya sendiri (peta mulai beberapa jam lalu, perbandingan 24 jam lalu, blok per 3 jam).
 * Fungsi di sini menempatkan satu epoch pada sumbu mana pun dan membaca nilai di posisi itu.
 * Semua fungsi murni.
 */
import type { N } from '../api/types';
import { dayName, fmtClock, fmtDayClock, localParts, zoneLabel } from './time';

export const HOUR_S = 3600;

/** Posisi satu waktu pada sebuah sumbu waktu menaik. */
export interface AxisPos {
	/** indeks sampel pada atau tepat sebelum waktu itu, dijepit ke rentang sumbu */
	i: number;
	/** 0..<1: seberapa jauh menuju sampel berikutnya; 0 tepat di sampel, di ujung, atau di luar sumbu */
	frac: number;
	/** waktu yang ditempatkan, epoch detik (tidak dijepit) */
	t: number;
	/** -1 = sebelum sampel pertama, 1 = sesudah sampel terakhir, 0 = di dalam sumbu */
	outside: -1 | 0 | 1;
}

/** Indeks sampel terakhir dengan `times[i] <= t`. Sebelum sampel pertama hasilnya 0; sumbu kosong juga 0. */
export function floorIndex(times: readonly number[], t: number): number {
	let lo = 0;
	let hi = times.length - 1;
	if (hi < 0 || t < times[0]) return 0;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (times[mid] <= t) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/**
 * Indeks "sekarang" menurut jam perangkat: jam yang sedang berjalan. Cap jam menandai akhir jamnya,
 * jadi pada 12.30 jam itu bercap 13.00 dan termasuk blok 12.00–15.00, bukan blok yang baru selesai.
 * Dijepit ke sumbu; `coversNow` memberi tahu apakah jepitan itu terjadi.
 */
export function nowIndex(times: readonly number[], nowS: number): number {
	if (times.length === 0 || nowS < times[0]) return 0;
	return Math.min(times.length - 1, floorIndex(times, nowS) + 1);
}

/** Sumbu memuat jam yang sedang berjalan. Tanpa ini tidak ada nilai yang boleh disebut "sekarang". */
export function coversNow(times: readonly number[], nowS: number): boolean {
	return times.length > 0 && nowS >= times[0] - HOUR_S && nowS < times[times.length - 1];
}

/**
 * Jam terpilih `t` ikut hilang ketika awal sumbu maju dari `prevFrom` ke `from`: tadinya ada di
 * sumbu, sekarang tidak. Jam yang sejak awal di luar sumbu (dikunci di timeline) tidak termasuk.
 */
export function droppedByAxis(t: number, prevFrom: number | null, from: number): boolean {
	return prevFrom !== null && t >= prevFrom && t < from;
}

/** Menempatkan waktu `t` pada sumbu `times`. null bila sumbu kosong. */
export function locate(times: readonly number[], t: number): AxisPos | null {
	const last = times.length - 1;
	if (last < 0 || !Number.isFinite(t)) return null;
	if (t < times[0]) return { i: 0, frac: 0, t, outside: -1 };
	if (t > times[last]) return { i: last, frac: 0, t, outside: 1 };
	const i = floorIndex(times, t);
	if (i >= last) return { i: last, frac: 0, t, outside: 0 };
	const span = times[i + 1] - times[i];
	const frac = span > 0 ? Math.min(1, Math.max(0, (t - times[i]) / span)) : 0;
	// tepat di sampel berikutnya hanya terjadi karena pembulatan; laporkan sebagai sampel itu
	return frac >= 1 ? { i: i + 1, frac: 0, t, outside: 0 } : { i, frac, t, outside: 0 };
}

/** Menjepit posisi ke jendela indeks [lo, hi] (mis. rentang slider peta). */
export function clampPos(pos: AxisPos, lo: number, hi: number): AxisPos {
	if (pos.i < lo) return { i: lo, frac: 0, t: pos.t, outside: -1 };
	if (pos.i > hi || (pos.i === hi && pos.frac > 0)) return { i: hi, frac: 0, t: pos.t, outside: 1 };
	return pos;
}

/** Indeks sampel terdekat dengan sebuah posisi. */
export function nearestSample(pos: Pick<AxisPos, 'i' | 'frac'>, length: number): number {
	const i = pos.frac >= 0.5 ? pos.i + 1 : pos.i;
	return Math.min(Math.max(0, length - 1), Math.max(0, i));
}

/* ---------- nilai di antara dua sampel ---------- */

/**
 * Nilai di antara `a` (f = 0) dan `b` (f = 1), linear.
 * Bila salah satunya tidak ada, hasilnya sampel terdekat apa adanya (bisa null): tidak ada angka
 * yang dikarang dari satu sisi saja.
 */
export function lerp(a: N, b: N, f: number): N {
	if (a === null || b === null || !Number.isFinite(f)) return f >= 0.5 ? b : a;
	if (f <= 0) return a;
	if (f >= 1) return b;
	return a + (b - a) * f;
}

const norm360 = (d: number): number => ((d % 360) + 360) % 360;

/** Selisih bertanda terpendek dari arah `a` ke `b`, dalam -180..180 derajat. */
export function angleDelta(a: number, b: number): number {
	return ((((b - a) % 360) + 540) % 360) - 180;
}

/**
 * Arah di antara `a` dan `b` lewat busur terpendek (350° ke 10° melewati 0°, bukan 180°).
 * Hasil 0..<360. Aturan null sama dengan `lerp`.
 */
export function lerpAngle(a: N, b: N, f: number): N {
	if (a === null || b === null || !Number.isFinite(f)) {
		const v = f >= 0.5 ? b : a;
		return v === null ? null : norm360(v);
	}
	if (f <= 0) return norm360(a);
	if (f >= 1) return norm360(b);
	return norm360(a + angleDelta(a, b) * f);
}

/** Nilai skalar pada posisi pecahan sebuah deret per jam. */
export function sampleAt(values: readonly N[], pos: Pick<AxisPos, 'i' | 'frac'>): N {
	const a = values[pos.i] ?? null;
	if (!(pos.frac > 0)) return a;
	return lerp(a, values[pos.i + 1] ?? null, pos.frac);
}

/** Arah (derajat) pada posisi pecahan sebuah deret per jam, lewat busur terpendek. */
export function sampleAngleAt(values: readonly N[], pos: Pick<AxisPos, 'i' | 'frac'>): N {
	const a = values[pos.i] ?? null;
	if (!(pos.frac > 0)) return a === null ? null : norm360(a);
	return lerpAngle(a, values[pos.i + 1] ?? null, pos.frac);
}

/**
 * Sudut berikutnya untuk elemen yang diputar dengan transisi CSS: melanjutkan dari sudut yang
 * sedang tampil lewat busur terpendek, sehingga hasilnya boleh melewati 360 atau negatif.
 */
export function unwrapAngle(shownDeg: number, nextDeg: number): number {
	return shownDeg + angleDelta(shownDeg, nextDeg);
}

/* ---------- label ---------- */

/** Jam data terdekat dengan `t` pada sebuah sumbu; null bila sumbu kosong. */
export function nearestTime(times: readonly number[], t: number): number | null {
	const pos = locate(times, t);
	return pos ? times[nearestSample(pos, times.length)] : null;
}

/** Label jam data terdekat, mis. "Rab 15.00 WIB". String kosong bila sumbu kosong. */
export function nearestHourLabel(times: readonly number[], t: number, offsetS: number, withZone = true): string {
	const at = nearestTime(times, t);
	if (at === null) return '';
	return withZone ? `${fmtDayClock(at, offsetS)} ${zoneLabel(offsetS)}` : fmtDayClock(at, offsetS);
}

/**
 * Blok 3 jam (sejajar 00/03/06 … waktu lokal) yang memuat cap jam `t`.
 * Cap jam pada payload menandai akhir jamnya, jadi 18.00 termasuk blok 15.00–18.00 dan
 * 15.00 termasuk blok 12.00–15.00. Peluang hujan per jam adalah peluang blok ini.
 */
export function blockOf(t: number, offsetS: number): { from: number; to: number } {
	const BLOCK = 3 * HOUR_S;
	const from = Math.floor((t - 1 + offsetS) / BLOCK) * BLOCK - offsetS;
	return { from, to: from + BLOCK };
}

/** "Sel 15.00–18.00" untuk blok 3 jam yang memuat cap jam `t`. */
export function blockLabel(t: number, offsetS: number): string {
	const b = blockOf(t, offsetS);
	return spanLabel(b.from, b.to, offsetS);
}

/** "Sel 15.00–16.00" untuk jam yang berakhir di cap `t`. */
export function hourSpanLabel(t: number, offsetS: number): string {
	return spanLabel(t - HOUR_S, t, offsetS);
}

function spanLabel(from: number, to: number, offsetS: number): string {
	// selang terakhir sebuah hari berakhir pukul 00.00 hari berikutnya; tulis sebagai 24.00 hari yang sama
	const end = localParts(to, offsetS).h === 0 ? '24.00' : fmtClock(to, offsetS);
	return `${dayName(from, offsetS)} ${fmtClock(from, offsetS)}–${end}`;
}

/* ---------- rentang dan pemutaran ---------- */

/** Jam ke belakang yang tetap bisa dipilih pada slider peta. */
export const MAP_BACK_H = 6;

/**
 * Jendela indeks slider peta: `backH` jam ke belakang dari indeks "sekarang", lalu `rangeH` jam ke depan.
 * Kedua ujung termasuk.
 */
export function indexWindow(times: readonly number[], nowIdx: number, rangeH: number, backH = MAP_BACK_H): { lo: number; hi: number } {
	const last = times.length - 1;
	if (last < 0) return { lo: 0, hi: 0 };
	const at = Math.min(last, Math.max(0, nowIdx));
	const now = times[at];
	let lo = at;
	while (lo > 0 && times[lo - 1] >= now - backH * HOUR_S) lo--;
	let hi = at;
	while (hi < last && times[hi + 1] <= now + rangeH * HOUR_S) hi++;
	return { lo, hi };
}

export const PLAY_SPEEDS = [0.5, 1, 2, 4] as const;
export type PlaySpeed = (typeof PLAY_SPEEDS)[number];

/** Jam prakiraan yang dilewati per detik nyata pada kecepatan 1×. */
export const PLAY_HOURS_PER_S = 1 / 0.65;

export function isPlaySpeed(v: unknown): v is PlaySpeed {
	return (PLAY_SPEEDS as readonly unknown[]).includes(v);
}

/** Kecepatan berikutnya (naik) atau sebelumnya (turun) pada daftar kecepatan; berhenti di ujung. */
export function stepSpeed(speed: PlaySpeed, dir: 1 | -1): PlaySpeed {
	const i = PLAY_SPEEDS.indexOf(speed);
	return PLAY_SPEEDS[Math.min(PLAY_SPEEDS.length - 1, Math.max(0, i + dir))];
}

/**
 * Satu langkah pemutaran: memajukan waktu `t` (epoch detik) sebesar `dtMs` milidetik nyata.
 * Laju tetap (linear) dengan sengaja. Di ujung rentang: `loop` kembali ke awal, selain itu berhenti
 * tepat di `to` dengan `ended: true`.
 */
export function advancePlayhead(t: number, dtMs: number, speed: number, from: number, to: number, loop: boolean): { t: number; ended: boolean } {
	if (!(to > from)) return { t: from, ended: true };
	const start = Math.min(to, Math.max(from, t));
	const next = start + (Math.max(0, dtMs) / 1000) * PLAY_HOURS_PER_S * speed * HOUR_S;
	if (next < to) return { t: next, ended: false };
	if (!loop) return { t: to, ended: true };
	return { t: from + ((next - to) % (to - from)), ended: false };
}
