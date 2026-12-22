import { describe, expect, it } from 'vitest';
import { DUR, ease, motionMs, reducedMotion, tween } from '../src/lib/motion';

/** requestAnimationFrame tiruan dengan jam yang dimajukan dari uji. */
function fakeClock() {
	let now = 0;
	let next = 1;
	const queue = new Map<number, (t: number) => void>();
	return {
		now: () => now,
		raf: (cb: (t: number) => void) => {
			queue.set(next, cb);
			return next++;
		},
		caf: (h: number) => {
			queue.delete(h);
		},
		advance(ms: number) {
			now += ms;
			const due = [...queue.entries()];
			queue.clear();
			for (const [, cb] of due) cb(now);
		},
		pending: () => queue.size
	};
}

describe('gerak: kurva', () => {
	it('semua kurva mulai di 0, berakhir di 1, dan dijepit di luar 0..1', () => {
		for (const f of Object.values(ease)) {
			expect(f(0)).toBe(0);
			expect(f(1)).toBe(1);
			expect(f(-3)).toBe(0);
			expect(f(3)).toBe(1);
		}
	});

	it('bentuknya sesuai nama', () => {
		expect(ease.power2Out(0.5)).toBeCloseTo(0.875, 10);
		expect(ease.power3Out(0.5)).toBeCloseTo(0.9375, 10);
		expect(ease.power2InOut(0.5)).toBeCloseTo(0.5, 10);
		expect(ease.power2InOut(0.25)).toBeCloseTo(0.0625, 10);
		expect(ease.power2In(0.5)).toBeCloseTo(0.125, 10);
		expect(ease.expoOut(0.5)).toBeCloseTo(1 - 2 ** -5, 10);
		expect(ease.linear(0.3)).toBe(0.3);
		// kurva "out" selalu di depan linear, "in" di belakang
		for (const t of [0.1, 0.4, 0.8]) {
			expect(ease.power2Out(t)).toBeGreaterThan(t);
			expect(ease.power3Out(t)).toBeGreaterThan(ease.power2Out(t));
			expect(ease.power2In(t)).toBeLessThan(t);
		}
	});

	it('durasi naik dari tanggapan cepat ke gerak peta', () => {
		expect([DUR.fast, DUR.base, DUR.slow, DUR.move, DUR.map]).toEqual([120, 200, 320, 520, 700]);
	});
});

describe('gerak: tween', () => {
	it('bergerak dari awal ke akhir lalu memanggil onDone satu kali', () => {
		const c = fakeClock();
		const seen: number[] = [];
		let done = 0;
		tween({ from: 10, to: 20, duration: 100, easing: ease.linear, onUpdate: (v) => seen.push(v), onDone: () => done++, raf: c.raf, caf: c.caf, now: c.now, reduced: false });
		expect(seen).toEqual([]);
		c.advance(50);
		expect(seen).toEqual([15]);
		expect(done).toBe(0);
		c.advance(50);
		expect(seen).toEqual([15, 20]);
		expect(done).toBe(1);
		expect(c.pending()).toBe(0);
		c.advance(100);
		expect(done).toBe(1);
	});

	it('pembatalan menghentikan pembaruan dan tidak mengirim nilai akhir', () => {
		const c = fakeClock();
		const seen: number[] = [];
		let done = 0;
		const cancel = tween({ duration: 100, easing: ease.linear, onUpdate: (v) => seen.push(v), onDone: () => done++, raf: c.raf, caf: c.caf, now: c.now, reduced: false });
		c.advance(40);
		cancel();
		c.advance(100);
		expect(seen).toEqual([0.4]);
		expect(done).toBe(0);
		expect(c.pending()).toBe(0);
		cancel(); // aman dipanggil dua kali
	});

	it('gerak dikurangi atau durasi nol: langsung ke nilai akhir', () => {
		const c = fakeClock();
		const seen: Array<[number, number]> = [];
		let done = 0;
		tween({ from: 3, to: 9, duration: 500, onUpdate: (v, p) => seen.push([v, p]), onDone: () => done++, raf: c.raf, caf: c.caf, now: c.now, reduced: true });
		tween({ from: 3, to: 9, duration: 0, onUpdate: (v, p) => seen.push([v, p]), onDone: () => done++, raf: c.raf, caf: c.caf, now: c.now, reduced: false });
		expect(seen).toEqual([
			[9, 1],
			[9, 1]
		]);
		expect(done).toBe(2);
		expect(c.pending()).toBe(0);
	});

	it('tanpa matchMedia (di luar peramban) gerak tidak dianggap dikurangi', () => {
		expect(reducedMotion()).toBe(false);
		expect(motionMs(320)).toBe(320);
	});
});
