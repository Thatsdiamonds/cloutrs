import { describe, expect, it } from 'vitest';
import {
	advancePlayhead,
	angleDelta,
	blockLabel,
	blockOf,
	clampPos,
	coversNow,
	droppedByAxis,
	hourSpanLabel,
	indexWindow,
	isPlaySpeed,
	lerp,
	lerpAngle,
	locate,
	nearestHourLabel,
	nearestSample,
	nearestTime,
	nowIndex,
	PLAY_HOURS_PER_S,
	sampleAngleAt,
	sampleAt,
	stepSpeed,
	unwrapAngle
} from '../src/lib/util/timepos';

const H = 3600;
const WIB = 25200;
// Selasa 22 Des 2026 15.00 WIB
const T0 = Date.UTC(2026, 11, 22, 8, 0, 0) / 1000;
const TIMES = [0, 1, 2, 3, 4, 5].map((k) => T0 + k * H);

describe('waktu: "sekarang" dari jam perangkat', () => {
	it('jam yang sedang berjalan: cap pertama sesudah jam perangkat, dijepit ke sumbu', () => {
		expect(nowIndex(TIMES, T0 + 2 * H)).toBe(3);
		expect(nowIndex(TIMES, T0 + 2 * H + 3599)).toBe(3);
		expect(nowIndex(TIMES, T0 + 3 * H)).toBe(4);
		expect(nowIndex(TIMES, T0 - 10)).toBe(0);
		expect(nowIndex(TIMES, T0 + 99 * H)).toBe(5);
		expect(nowIndex([], T0)).toBe(0);
	});

	it('blok "sekarang" adalah blok yang sedang berjalan, juga pada jam pertamanya', () => {
		const day = T0 - 15 * H; // Sel 00.00
		const axis = Array.from({ length: 60 }, (_, k) => day + k * H);
		const at = (nowS: number) => blockLabel(axis[nowIndex(axis, nowS)], WIB);
		expect(at(day + 12.5 * H)).toBe('Sel 12.00–15.00');
		expect(at(day + 14.99 * H)).toBe('Sel 12.00–15.00');
		expect(at(day + 15 * H + 1)).toBe('Sel 15.00–18.00');
		expect(at(day + 24 * H + 1200)).toBe('Rab 00.00–03.00');
		expect(hourSpanLabel(axis[nowIndex(axis, day + 23.5 * H)], WIB)).toBe('Sel 23.00–24.00');
	});

	it('data yang sudah lewat tidak memuat "sekarang"', () => {
		expect(coversNow(TIMES, T0)).toBe(true);
		expect(coversNow(TIMES, T0 - 1800)).toBe(true);
		expect(coversNow(TIMES, T0 + 5 * H)).toBe(false);
		expect(coversNow(TIMES, T0 - 2 * H)).toBe(false);
		expect(coversNow([], T0)).toBe(false);
	});

	it('jam terpilih dilepas hanya bila tadinya ada di sumbu lalu hilang', () => {
		expect(droppedByAxis(T0, T0, T0 + H)).toBe(true);
		expect(droppedByAxis(T0 + H, T0, T0 + H)).toBe(false);
		expect(droppedByAxis(T0 - 5 * H, T0, T0 + H)).toBe(false);
		expect(droppedByAxis(T0, null, T0 + H)).toBe(false);
	});
});

describe('waktu: menempatkan satu epoch pada sumbu', () => {
	it('tepat di sampel, di antara dua sampel, dan di luar sumbu', () => {
		expect(locate(TIMES, T0 + H)).toEqual({ i: 1, frac: 0, t: T0 + H, outside: 0 });
		expect(locate(TIMES, T0 + 1.25 * H)).toEqual({ i: 1, frac: 0.25, t: T0 + 1.25 * H, outside: 0 });
		expect(locate(TIMES, T0 + 5 * H)).toEqual({ i: 5, frac: 0, t: T0 + 5 * H, outside: 0 });
		expect(locate(TIMES, T0 - H)).toEqual({ i: 0, frac: 0, t: T0 - H, outside: -1 });
		expect(locate(TIMES, T0 + 9 * H)).toEqual({ i: 5, frac: 0, t: T0 + 9 * H, outside: 1 });
		expect(locate([], T0)).toBeNull();
		expect(locate(TIMES, Number.NaN)).toBeNull();
	});

	it('sumbu blok 3 jam: jam di dalam blok jatuh di blok yang memuatnya', () => {
		const blocks = [T0, T0 + 3 * H, T0 + 6 * H];
		expect(locate(blocks, T0 + 4 * H)!.i).toBe(1);
		expect(locate(blocks, T0 + 4 * H)!.frac).toBeCloseTo(1 / 3, 10);
	});

	it('menjepit ke jendela slider dan mencari sampel terdekat', () => {
		const pos = locate(TIMES, T0 + 4.5 * H)!;
		expect(clampPos(pos, 1, 3)).toEqual({ i: 3, frac: 0, t: pos.t, outside: 1 });
		expect(clampPos(locate(TIMES, T0)!, 1, 3)).toEqual({ i: 1, frac: 0, t: T0, outside: -1 });
		expect(clampPos(locate(TIMES, T0 + 3 * H)!, 1, 3).outside).toBe(0);
		expect(clampPos(locate(TIMES, T0 + 2.5 * H)!, 1, 3)).toEqual(locate(TIMES, T0 + 2.5 * H));
		expect(nearestSample({ i: 2, frac: 0.49 }, 6)).toBe(2);
		expect(nearestSample({ i: 2, frac: 0.5 }, 6)).toBe(3);
		expect(nearestSample({ i: 5, frac: 0.9 }, 6)).toBe(5);
	});
});

describe('waktu: nilai di antara dua jam', () => {
	it('skalar linear', () => {
		expect(lerp(10, 20, 0)).toBe(10);
		expect(lerp(10, 20, 1)).toBe(20);
		expect(lerp(10, 20, 0.25)).toBe(12.5);
		expect(lerp(10, 20, -1)).toBe(10);
		expect(lerp(10, 20, 7)).toBe(20);
	});

	it('sampel yang hilang tidak dikarang: dipakai sampel terdekat apa adanya', () => {
		expect(lerp(null, null, 0.5)).toBeNull();
		expect(lerp(10, null, 0.2)).toBe(10);
		expect(lerp(10, null, 0.8)).toBeNull();
		expect(lerp(null, 20, 0.2)).toBeNull();
		expect(lerp(null, 20, 0.8)).toBe(20);
	});

	it('arah angin lewat busur terpendek', () => {
		expect(lerpAngle(350, 10, 0.5)).toBe(0);
		expect(lerpAngle(350, 10, 0.25)).toBe(355);
		expect(lerpAngle(10, 350, 0.5)).toBe(0);
		expect(lerpAngle(10, 350, 0.75)).toBe(355);
		expect(lerpAngle(90, 180, 0.5)).toBe(135);
		expect(lerpAngle(0, 360, 0.5)).toBe(0);
		expect(lerpAngle(360, 90, 0)).toBe(0);
		expect(lerpAngle(null, 90, 0.9)).toBe(90);
		expect(lerpAngle(270, null, 0.9)).toBeNull();
		expect(angleDelta(350, 10)).toBe(20);
		expect(angleDelta(10, 350)).toBe(-20);
		expect(Math.abs(angleDelta(0, 180))).toBe(180);
	});

	it('membaca deret pada posisi pecahan', () => {
		const t = [28, 30, null, 26];
		expect(sampleAt(t, { i: 0, frac: 0 })).toBe(28);
		expect(sampleAt(t, { i: 0, frac: 0.5 })).toBe(29);
		expect(sampleAt(t, { i: 1, frac: 0.3 })).toBe(30);
		expect(sampleAt(t, { i: 1, frac: 0.7 })).toBeNull();
		expect(sampleAt(t, { i: 3, frac: 0.4 })).toBe(26);
		expect(sampleAt(t, { i: 9, frac: 0 })).toBeNull();
		const wd = [350, 10, null];
		expect(sampleAngleAt(wd, { i: 0, frac: 0.5 })).toBe(0);
		expect(sampleAngleAt(wd, { i: 1, frac: 0 })).toBe(10);
		expect(sampleAngleAt(wd, { i: 2, frac: 0 })).toBeNull();
	});

	it('sudut tampil melanjutkan putaran tanpa berbalik arah', () => {
		expect(unwrapAngle(350, 10)).toBe(370);
		expect(unwrapAngle(370, 350)).toBe(350);
		expect(unwrapAngle(10, 350)).toBe(-10);
		expect(unwrapAngle(725, 5)).toBe(725);
	});
});

describe('waktu: label', () => {
	it('label jam data terdekat', () => {
		expect(nearestHourLabel(TIMES, T0 + 1.4 * H, WIB)).toBe('Sel 16.00 WIB');
		expect(nearestHourLabel(TIMES, T0 + 1.6 * H, WIB)).toBe('Sel 17.00 WIB');
		expect(nearestHourLabel(TIMES, T0 + 1.6 * H, WIB, false)).toBe('Sel 17.00');
		expect(nearestHourLabel(TIMES, T0 - 5 * H, WIB)).toBe('Sel 15.00 WIB');
		expect(nearestHourLabel([], T0, WIB)).toBe('');
		expect(nearestTime(TIMES, T0 + 4.5 * H)).toBe(T0 + 5 * H);
		expect(nearestTime([], T0)).toBeNull();
	});

	it('blok 3 jam: cap jam menandai akhir jamnya', () => {
		// 17.00 dan 18.00 termasuk blok 15.00–18.00; 15.00 termasuk blok 12.00–15.00
		expect(blockOf(T0 + 2 * H, WIB)).toEqual({ from: T0, to: T0 + 3 * H });
		expect(blockOf(T0 + 3 * H, WIB)).toEqual({ from: T0, to: T0 + 3 * H });
		expect(blockOf(T0, WIB)).toEqual({ from: T0 - 3 * H, to: T0 });
		expect(blockLabel(T0 + 2 * H, WIB)).toBe('Sel 15.00–18.00');
		expect(blockLabel(T0 + 8 * H, WIB)).toBe('Sel 21.00–24.00');
		expect(blockLabel(T0 + 10 * H, WIB)).toBe('Rab 00.00–03.00');
	});
});

describe('waktu: jendela slider dan pemutaran', () => {
	const long = Array.from({ length: 79 }, (_, k) => T0 + (k - 6) * H);

	it('jendela: 6 jam ke belakang, lalu sejauh rentang terpilih', () => {
		expect(indexWindow(long, 6, 24)).toEqual({ lo: 0, hi: 30 });
		expect(indexWindow(long, 6, 72)).toEqual({ lo: 0, hi: 78 });
		expect(indexWindow(long, 10, 48)).toEqual({ lo: 4, hi: 58 });
		expect(indexWindow(long, 999, 24)).toEqual({ lo: 72, hi: 78 });
		expect(indexWindow([], 0, 24)).toEqual({ lo: 0, hi: 0 });
	});

	it('kecepatan yang dikenal', () => {
		expect([0.5, 1, 2, 4].every(isPlaySpeed)).toBe(true);
		expect(isPlaySpeed(3)).toBe(false);
		expect(isPlaySpeed('1')).toBe(false);
		expect(stepSpeed(1, 1)).toBe(2);
		expect(stepSpeed(4, 1)).toBe(4);
		expect(stepSpeed(0.5, -1)).toBe(0.5);
		expect(stepSpeed(2, -1)).toBe(1);
	});

	it('maju dengan laju tetap, berhenti di akhir atau mengulang', () => {
		const from = T0;
		const to = T0 + 10 * H;
		const step = advancePlayhead(from, 1000, 1, from, to, false);
		expect(step.ended).toBe(false);
		expect(step.t - from).toBeCloseTo(PLAY_HOURS_PER_S * H, 6);
		expect(advancePlayhead(from, 1000, 4, from, to, false).t - from).toBeCloseTo(4 * PLAY_HOURS_PER_S * H, 6);
		expect(advancePlayhead(from, 0, 1, from, to, false)).toEqual({ t: from, ended: false });

		expect(advancePlayhead(to - 60, 5000, 1, from, to, false)).toEqual({ t: to, ended: true });
		const looped = advancePlayhead(to - 60, 1000, 1, from, to, true);
		expect(looped.ended).toBe(false);
		expect(looped.t).toBeGreaterThan(from);
		expect(looped.t).toBeLessThan(from + 2 * H);

		// waktu di luar rentang ditarik masuk dulu; rentang kosong langsung selesai
		expect(advancePlayhead(from - 5 * H, 0, 1, from, to, false).t).toBe(from);
		expect(advancePlayhead(from, 1000, 1, from, from, true)).toEqual({ t: from, ended: true });
	});
});
