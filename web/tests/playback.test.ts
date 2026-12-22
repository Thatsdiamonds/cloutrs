import { describe, expect, it } from 'vitest';
import {
	begin,
	BRAKE_MS,
	createPlayer,
	HOLD_MS,
	rest,
	settle,
	STEP_MS,
	tick,
	velocity,
	type Playhead,
	type PlayEnv,
	type PlayPhase
} from '../src/lib/playback';
import { indexWindow } from '../src/lib/util/timepos';

const H = 3600;
const T0 = 1_798_000_000 - (1_798_000_000 % H);
const times = Array.from({ length: 80 }, (_, i) => T0 + i * H);
const env = (over: Partial<PlayEnv> = {}): PlayEnv => ({ times, lo: 0, hi: 24, speed: 1, loop: false, reduced: false, ...over });
const hour = (p: Playhead): number => (p.t - T0) / H;

function run(p: Playhead, ms: number, e: PlayEnv, dt = 16): Playhead {
	for (let left = ms; left > 1e-9; left -= dt) p = tick(p, Math.min(dt, left), e);
	return p;
}

describe('laju', () => {
	it('berangkat dari diam, bergerak sejak bingkai pertama, lalu mencapai laju penuh', () => {
		let p = begin(rest(T0), env());
		expect(velocity(p)).toBe(0);
		p = tick(p, 16, env());
		expect(p.t).toBeGreaterThan(T0);
		const early = p.rate;
		p = run(p, 1000, env());
		expect(early).toBeLessThan(p.rate / 5);
		expect(p.rate).toBeCloseTo(1000 / STEP_MS, 2);
	});
	it('tidak bergantung pada jumlah bingkai per detik', () => {
		const a = run(begin(rest(T0), env()), 2000, env(), 8);
		const b = run(begin(rest(T0), env()), 2000, env(), 50);
		expect(hour(a)).toBeCloseTo(hour(b), 6);
	});
	it.each([0.5, 1, 2, 4])('pada %s× satu jam data memerlukan STEP_MS / kecepatan', (speed) => {
		const e = env({ speed, hi: 72 });
		const p = run(begin(rest(T0), e), 1500, e);
		const q = run(p, 1000, e);
		expect(hour(q) - hour(p)).toBeCloseTo((1000 / STEP_MS) * speed, 1);
	});
	it('ganti kecepatan mengubah laju berangsur, tanpa lompatan posisi', () => {
		let p = run(begin(rest(T0), env()), 1500, env());
		const before = p.rate;
		const fast = env({ speed: 4 });
		p = tick(p, 16, fast);
		expect(p.rate).toBeGreaterThan(before);
		expect(p.rate).toBeLessThan(before * 2);
		expect(run(p, 1000, fast).rate).toBeCloseTo((4 * 1000) / STEP_MS, 1);
	});
	it('selisih waktu yang tidak wajar tidak memundurkan posisi', () => {
		const p = run(begin(rest(T0), env()), 500, env());
		expect(tick(p, -50, env()).t).toBe(p.t);
		expect(tick(p, NaN, env()).t).toBe(p.t);
	});
});

describe('jeda', () => {
	it('meluncur dengan kecepatan awal yang sama lalu diam tepat di jam data', () => {
		const p = run(begin(rest(T0), env()), 2100, env());
		const s = settle(p, env());
		expect(s.phase).toBe('settle');
		expect(velocity(s) / velocity(p)).toBeCloseTo(1, 1);
		const end = run(s, 400, env());
		expect(end.phase).toBe('idle');
		expect(times).toContain(end.t);
		expect(Math.abs(end.t - p.t)).toBeLessThan(H);
	});
	it('dilanjutkan sebelum diam: laju yang tersisa diteruskan', () => {
		const s = tick(settle(run(begin(rest(T0), env()), 2000, env()), env()), 30, env());
		expect(begin(s, env()).rate).toBeGreaterThan(0);
	});
});

describe('akhir rentang', () => {
	it('melambat dan berhenti tepat di jam terakhir bila tidak berulang', () => {
		const e = env({ hi: 5 });
		let p = begin(rest(T0), e);
		const phases = new Set<PlayPhase>();
		let prev = p.t;
		for (let i = 0; i < 1000 && p.phase !== 'idle'; i++) {
			p = tick(p, 16, e);
			phases.add(p.phase);
			expect(p.t).toBeGreaterThanOrEqual(prev);
			expect(p.t).toBeLessThanOrEqual(times[5]);
			prev = p.t;
		}
		expect(phases.has('brake')).toBe(true);
		expect(p).toMatchObject({ phase: 'idle', t: times[5], ended: true });
	});
	it('berulang: diam sebentar, kembali ke awal berangsur, lalu maju lagi', () => {
		const e = env({ hi: 5, loop: true });
		let p = begin(rest(times[4]), e);
		const seen: PlayPhase[] = [];
		let maxStep = 0;
		for (let i = 0; i < 260; i++) {
			const next = tick(p, 16, e);
			maxStep = Math.max(maxStep, Math.abs(next.t - p.t));
			if (seen[seen.length - 1] !== next.phase) seen.push(next.phase);
			p = next;
		}
		expect(seen.slice(0, 5)).toEqual(['run', 'brake', 'hold', 'rewind', 'run']);
		expect(maxStep).toBeLessThan(H / 2);
	});
	it.each(['brake', 'hold'] as const)('rentang dilebarkan pada tahap %s: maju terus tanpa lompatan', (phase) => {
		const loop = phase === 'hold';
		let p = begin(rest(times[22]), env({ loop }));
		while (p.phase !== phase) p = tick(p, 16, env({ loop }));
		const wide = env({ hi: 72, loop });
		const speed = velocity(p);
		const first = tick(p, 16, wide);
		expect(first.phase).toBe('run');
		if (phase === 'brake') expect(velocity(first)).toBeGreaterThanOrEqual(speed * 0.9);
		p = first;
		for (let i = 0; i < 200; i++) {
			const next = tick(p, 16, wide);
			expect(next.t).toBeGreaterThanOrEqual(p.t);
			expect(next.t - p.t).toBeLessThan(H / 10);
			p = next;
		}
		expect(hour(p)).toBeGreaterThan(24);
		expect(hour(p)).toBeLessThan(32);
	});
	it('ulang dimatikan selama menunggu: berhenti di akhir', () => {
		const on = env({ hi: 5, loop: true });
		let p = begin(rest(times[4]), on);
		while (p.phase !== 'hold') p = tick(p, 16, on);
		p = run(p, HOLD_MS + 20, env({ hi: 5 }));
		expect(p).toMatchObject({ phase: 'idle', t: times[5], ended: true });
	});
	it('memutar dari akhir rentang kembali ke awal lebih dulu', () => {
		expect(begin(rest(times[24]), env()).phase).toBe('rewind');
	});
	it('jarak henti lebih panjang dari satu bingkai terlambat pada 4×', () => {
		expect(BRAKE_MS / 2).toBeGreaterThan(100);
	});
});

describe('rentang 24/48/72 jam', () => {
	it.each([24, 48, 72])('posisi tidak keluar dari jendela %i jam', (rangeH) => {
		const w = indexWindow(times, 6, rangeH);
		const e = env({ ...w, speed: 4 });
		let p = begin(rest(times[6]), e);
		for (let i = 0; i < 3000 && p.phase !== 'idle'; i++) p = tick(p, 16, e);
		expect(p.t).toBe(times[6 + rangeH]);
	});
	it('mulai di luar jendela dijepit; jendela kosong tetap diam', () => {
		expect(begin(rest(T0 - 99 * H), env({ lo: 3 })).t).toBe(times[3]);
		expect(begin(rest(T0), env({ lo: 4, hi: 4 })).phase).toBe('idle');
		expect(begin(rest(T0), env({ times: [] })).phase).toBe('idle');
	});
});

describe('gerak dikurangi', () => {
	it('melangkah per jam data, tidak pernah di antaranya', () => {
		const e = env({ hi: 4, reduced: true });
		let p = begin(rest(T0), e);
		const visited = new Set<number>();
		for (let i = 0; i < 400 && p.phase !== 'idle'; i++) {
			p = tick(p, 16, e);
			visited.add(hour(p));
		}
		expect([...visited]).toEqual([1, 2, 3, 4]);
		expect(p.ended).toBe(true);
	});
});

/** Pemutar dengan jam dan bingkai buatan. */
function rig(over: Partial<PlayEnv> = {}, start: number | null = null) {
	const st = { cursor: start, playing: false, clock: 0, env: env(over) as PlayEnv | null };
	const queue = new Map<number, () => void>();
	let id = 0;
	const player = createPlayer({
		env: () => st.env,
		read: () => st.cursor,
		origin: () => times[6],
		write: (t) => (st.cursor = t),
		playing: () => st.playing,
		setPlaying: (on) => (st.playing = on),
		raf: (cb) => (queue.set(++id, () => cb(st.clock)), id),
		caf: (h) => void queue.delete(h),
		now: () => st.clock
	});
	const advance = (ms: number, dt = 16) => {
		for (let at = 0; at < ms; at += dt) {
			st.clock += dt;
			const due = [...queue.values()];
			queue.clear();
			due.forEach((fn) => fn());
		}
	};
	return { st, player, advance, pending: () => queue.size };
}

describe('pemutar', () => {
	it('mulai dari "sekarang" dan jeda berakhir di jam data tanpa bingkai tersisa', () => {
		const r = rig();
		r.player.play();
		r.advance(1000);
		expect(r.st.playing).toBe(true);
		expect(r.st.cursor!).toBeGreaterThan(times[6]);
		r.player.pause();
		expect(r.st.playing).toBe(false);
		r.advance(500);
		expect(times).toContain(r.st.cursor);
		expect(r.pending()).toBe(0);
	});
	it('bisa diputar lagi setelah kembali ke "sekarang" di jam yang sama dengan posisi terakhirnya', () => {
		const r = rig({ hi: 6 }, times[4]);
		r.player.play();
		r.advance(4000);
		expect(r.st).toMatchObject({ cursor: times[6], playing: false });
		r.st.cursor = null;
		r.st.env = env();
		r.player.play();
		r.advance(500);
		expect(r.st.playing).toBe(true);
		expect(r.st.cursor!).toBeGreaterThan(times[6]);
	});
	it('pilihan waktu dari luar menghentikan pemutaran dan tidak ditimpa', () => {
		const r = rig();
		r.player.play();
		r.advance(500);
		r.st.cursor = times[20];
		r.st.playing = false;
		r.advance(500);
		expect(r.st).toMatchObject({ cursor: times[20], playing: false });
		expect(r.player.phase).toBe('idle');
	});
	it('ditahan selama slider digeser dan dilanjutkan dari tempat dilepas', () => {
		const r = rig();
		r.player.play();
		r.advance(500);
		r.player.beginScrub();
		r.player.scrubTo(times[15]);
		r.advance(1000);
		expect(r.st).toMatchObject({ cursor: times[15], playing: true });
		r.player.endScrub();
		r.advance(500);
		expect(r.st.cursor!).toBeGreaterThan(times[15]);
	});
	it('slider digeser saat diam tidak memulai pemutaran', () => {
		const r = rig({}, times[3]);
		r.player.beginScrub();
		expect(r.player.holding).toBe(false);
		r.player.endScrub();
		expect(r.st.playing).toBe(false);
	});
	it('berhenti seketika di jam data', () => {
		const r = rig();
		r.player.play();
		r.advance(700);
		r.player.stop();
		expect(times).toContain(r.st.cursor);
		expect(r.pending()).toBe(0);
	});
	it('mengikuti `playing` yang dinyalakan dan dimatikan dari luar', () => {
		const r = rig();
		r.st.playing = true;
		r.player.sync();
		r.advance(700);
		expect(r.player.phase).toBe('run');
		r.st.playing = false;
		r.advance(500);
		expect(r.player.phase).toBe('idle');
		expect(times).toContain(r.st.cursor);
	});
	it('tanpa data tidak menyala', () => {
		const r = rig();
		r.st.env = null;
		r.player.toggle();
		expect(r.st.playing).toBe(false);
	});
});
