/**
 * Mesin pemutar waktu.
 *
 * Pemutaran menggerakkan satu posisi waktu kontinu (epoch detik, boleh di antara dua jam data)
 * sepanjang jendela slider. Lajunya tidak pernah melompat:
 *
 *   mulai, ganti kecepatan  laju mendekati sasaran secara eksponensial (`RAMP_MS`)
 *   jeda                    meluncur ke jam data terdekat dengan kecepatan awal yang sama (`SETTLE_MS`)
 *   akhir rentang           melambat sampai tepat di jam terakhir; lalu berhenti, atau bila ulang
 *                           menyala: diam sebentar (`HOLD_MS`) dan kembali ke awal (`REWIND_MS`)
 *
 * Posisi di antara dua jam hanya untuk menggambar gerak. Saat diam posisinya selalu tepat di
 * sebuah jam data, dan label waktu selalu menyebut jam data terdekat.
 *
 * Bila gerak dikurangi (`reduced`), pemutaran menjadi langkah per jam tanpa peluncuran.
 *
 * Bagian atas berkas ini fungsi murni (`begin`, `settle`, `tick`); `createPlayer` di bawah
 * menjalankannya dengan requestAnimationFrame terhadap keadaan milik pemanggil.
 */
import { ease } from './motion';
import { advancePlayhead, HOUR_S, locate, nearestSample, PLAY_HOURS_PER_S } from './util/timepos';

/** Tetapan waktu pendekatan laju ke sasaran, milidetik. Setelah 3 × nilai ini laju sudah 95% sasaran. */
export const RAMP_MS = 140;
/** Lama peluncuran ke jam data terdekat setelah jeda. */
export const SETTLE_MS = 320;
/** Lama perlambatan menjelang akhir rentang, pada laju penuh. */
export const BRAKE_MS = 450;
/** Diam di akhir rentang sebelum kembali ke awal (hanya bila ulang menyala). */
export const HOLD_MS = 800;
/** Lama gerak kembali dari akhir ke awal rentang. */
export const REWIND_MS = 700;
/** Milidetik nyata per jam data pada kecepatan 1×. */
export const STEP_MS = 1000 / PLAY_HOURS_PER_S;
/** Batas selisih waktu antarbingkai; bingkai yang terlambat tidak membuat posisi melompat. */
export const MAX_FRAME_MS = 100;

/**
 * Tahap mesin:
 *   idle    diam di sebuah jam data
 *   run     maju
 *   settle  baru dijeda, meluncur ke jam data terdekat
 *   brake   melambat menuju akhir rentang
 *   hold    diam di akhir rentang sebelum mengulang
 *   rewind  kembali ke awal rentang
 */
export type PlayPhase = 'idle' | 'run' | 'settle' | 'brake' | 'hold' | 'rewind';

/** Lintasan dari satu posisi ke posisi lain dalam waktu tertentu. */
export interface Glide {
	from: number;
	to: number;
	/** kecepatan saat lintasan dimulai, detik data per detik nyata */
	v0: number;
	/** lama lintasan, milidetik */
	dur: number;
	/** milidetik yang sudah berjalan */
	at: number;
	/** 'match' meneruskan kecepatan awal lalu berhenti di tujuan; 'inout' berangkat dan tiba dengan kecepatan nol */
	curve: 'match' | 'inout';
}

export interface Playhead {
	phase: PlayPhase;
	/** posisi waktu, epoch detik */
	t: number;
	/** laju saat ini, jam data per detik nyata (hanya berarti pada tahap 'run') */
	rate: number;
	glide: Glide | null;
	/** 'hold': sisa milidetik; langkah per jam: milidetik sejak langkah terakhir */
	wait: number;
	/** pemutaran berhenti sendiri di akhir rentang */
	ended: boolean;
}

export interface PlayEnv {
	/** sumbu waktu menaik, epoch detik */
	times: readonly number[];
	/** jendela indeks yang diputar, kedua ujung termasuk */
	lo: number;
	hi: number;
	/** pengali kecepatan (0,5 / 1 / 2 / 4) */
	speed: number;
	loop: boolean;
	/** gerak dikurangi: langkah per jam tanpa peluncuran */
	reduced: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

interface Bounds {
	lo: number;
	hi: number;
	from: number;
	to: number;
}

function bounds(env: PlayEnv): Bounds {
	const last = env.times.length - 1;
	if (last < 0) return { lo: 0, hi: 0, from: 0, to: 0 };
	const lo = clamp(Math.round(env.lo), 0, last);
	const hi = clamp(Math.round(env.hi), lo, last);
	return { lo, hi, from: env.times[lo], to: env.times[hi] };
}

/** Indeks jam data terdekat dengan `t`, di dalam jendela. */
export function snapIndex(env: PlayEnv, t: number): number {
	const b = bounds(env);
	const pos = locate(env.times, t);
	return pos ? clamp(nearestSample(pos, env.times.length), b.lo, b.hi) : b.lo;
}

/** Jam data terdekat dengan `t`, di dalam jendela. */
export function snapTime(env: PlayEnv, t: number): number {
	return env.times.length ? env.times[snapIndex(env, t)] : t;
}

/** Keadaan diam di posisi `t`. */
export function rest(t: number, ended = false): Playhead {
	return { phase: 'idle', t, rate: 0, glide: null, wait: 0, ended };
}

/** Tahap yang berarti pemutaran sedang berjalan (bukan diam dan bukan sedang berhenti). */
export function isAdvancing(phase: PlayPhase): boolean {
	return phase === 'run' || phase === 'brake' || phase === 'hold' || phase === 'rewind';
}

/** Posisi pada lintasan setelah `at` milidetik. */
export function glideAt(g: Glide, at: number): number {
	const s = g.dur > 0 ? clamp(at / g.dur, 0, 1) : 1;
	if (s >= 1) return g.to;
	if (g.curve === 'inout') return g.from + (g.to - g.from) * ease.power2InOut(s);
	// Hermite kubik: kecepatan awal v0, kecepatan akhir nol
	const s2 = s * s;
	const s3 = s2 * s;
	return g.from + g.v0 * (g.dur / 1000) * (s - 2 * s2 + s3) + (g.to - g.from) * (3 * s2 - 2 * s3);
}

/** Kecepatan saat ini, detik data per detik nyata. */
export function velocity(p: Playhead): number {
	if (p.phase === 'run') return p.rate * HOUR_S;
	if (p.glide && p.glide.at < p.glide.dur) return (glideAt(p.glide, p.glide.at + 1) - glideAt(p.glide, p.glide.at)) * 1000;
	return 0;
}

function rewind(from: number, to: number): Playhead {
	return { phase: 'rewind', t: from, rate: 0, glide: { from, to, v0: 0, dur: REWIND_MS, at: 0, curve: 'inout' }, wait: 0, ended: false };
}

/** Tiba di akhir rentang: menunggu untuk mengulang, atau berhenti. */
function arrive(to: number, env: PlayEnv): Playhead {
	if (env.loop) return { phase: 'hold', t: to, rate: 0, glide: null, wait: HOLD_MS, ended: false };
	return rest(to, true);
}

/**
 * Mulai memutar dari posisi `p`. Dari akhir rentang pemutaran kembali ke awal lebih dulu.
 * Rentang kosong menghasilkan keadaan diam.
 */
export function begin(p: Playhead, env: PlayEnv): Playhead {
	if (isAdvancing(p.phase)) return p;
	const b = bounds(env);
	if (!(b.to > b.from)) return rest(b.from);
	const t = clamp(p.t, b.from, b.to);
	if (env.reduced) {
		const at = snapTime(env, t);
		// langkah pertama terjadi pada bingkai pertama; dari akhir rentang, awal rentang tampil dulu selama satu langkah
		return at >= b.to
			? { phase: 'run', t: b.from, rate: 0, glide: null, wait: 0, ended: false }
			: { phase: 'run', t: at, rate: 0, glide: null, wait: STEP_MS / env.speed, ended: false };
	}
	if (t >= b.to) return rewind(t, b.from);
	// dilanjutkan sebelum sempat berhenti: laju yang tersisa diteruskan
	const carry = p.phase === 'settle' ? clamp(velocity(p) / HOUR_S, 0, PLAY_HOURS_PER_S * env.speed) : 0;
	return { phase: 'run', t, rate: carry, glide: null, wait: 0, ended: false };
}

/**
 * Menjeda: dari kecepatan saat ini meluncur ke sebuah jam data dan berhenti di sana.
 * Tujuannya jam data terdekat dengan titik henti alami, sehingga posisi hampir tidak pernah mundur.
 */
export function settle(p: Playhead, env: PlayEnv): Playhead {
	if (p.phase === 'idle' || p.phase === 'settle') return p;
	const b = bounds(env);
	if (env.reduced || p.phase === 'hold') return rest(snapTime(env, p.t));
	const v0 = velocity(p);
	const t = clamp(p.t, b.from, b.to);
	const target = snapTime(env, clamp(t + (v0 * (SETTLE_MS / 1000)) / 3, b.from, b.to));
	if (target === t && v0 === 0) return rest(target);
	return { phase: 'settle', t, rate: 0, glide: { from: t, to: target, v0, dur: SETTLE_MS, at: 0, curve: 'match' }, wait: 0, ended: false };
}

/** Pemutaran per jam tanpa peluncuran: satu jam data tiap `STEP_MS / speed`. */
function tickSteps(p: Playhead, dt: number, env: PlayEnv, b: Bounds): Playhead {
	let i = snapIndex(env, p.t);
	if (p.phase === 'settle') return rest(env.times[i]);
	const interval = STEP_MS / env.speed;
	let acc = (p.phase === 'run' ? p.wait : 0) + dt;
	for (let guard = 0; acc >= interval && guard < 10_000; guard++) {
		acc -= interval;
		// di akhir rentang: jam terakhir tampil selama satu langkah, lalu kembali ke awal
		i = i >= b.hi ? b.lo : i + 1;
		if (i >= b.hi && !env.loop) return rest(b.to, true);
	}
	if (i >= b.hi && !env.loop) return rest(b.to, true);
	return { phase: 'run', t: env.times[i], rate: 0, glide: null, wait: acc, ended: false };
}

/**
 * Memajukan mesin sebesar `dtMs` milidetik nyata. Posisi yang dihasilkan selalu di dalam jendela
 * `env`; kecepatan dan ulang dibaca tiap panggilan, jadi boleh berubah selama pemutaran.
 */
export function tick(p: Playhead, dtMs: number, env: PlayEnv): Playhead {
	if (p.phase === 'idle') return p;
	const dt = Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
	const b = bounds(env);
	if (!(b.to > b.from)) return rest(b.from);
	if (env.reduced) return tickSteps(p, dt, env, b);

	if (p.phase === 'run') {
		const target = PLAY_HOURS_PER_S * env.speed;
		// laju mendekati sasaran secara eksponensial; jarak dihitung dari integralnya, jadi tidak
		// bergantung pada jumlah bingkai per detik
		const k = Math.exp(-dt / RAMP_MS);
		const rate = target + (p.rate - target) * k;
		const hours = target * (dt / 1000) + (p.rate - target) * (RAMP_MS / 1000) * (1 - k);
		const mean = dt > 0 ? hours / (dt / 1000) : 0;
		const step = advancePlayhead(p.t, dt, mean / PLAY_HOURS_PER_S, b.from, b.to, false);
		if (step.ended) return arrive(b.to, env);
		const left = b.to - step.t;
		const v = rate * HOUR_S;
		// jarak henti pada perlambatan tetap selama BRAKE_MS
		if (v > 0 && left <= (v * (BRAKE_MS / 1000)) / 2) {
			return { phase: 'brake', t: step.t, rate, glide: { from: step.t, to: b.to, v0: v, dur: ((2 * left) / v) * 1000, at: 0, curve: 'match' }, wait: 0, ended: false };
		}
		return { phase: 'run', t: step.t, rate, glide: null, wait: 0, ended: false };
	}

	// akhir rentang berpindah selagi melambat atau menunggu di akhir yang lama: teruskan maju dari sini
	if ((p.phase === 'brake' && p.glide?.to !== b.to) || (p.phase === 'hold' && p.t < b.to)) {
		return tick({ phase: 'run', t: p.t, rate: Math.max(0, velocity(p) / HOUR_S), glide: null, wait: 0, ended: false }, dt, env);
	}

	if (p.phase === 'hold') {
		const wait = p.wait - dt;
		if (wait > 0) return { ...p, t: b.to, wait };
		return env.loop ? rewind(b.to, b.from) : rest(b.to, true);
	}

	const g = p.glide;
	if (!g) return rest(snapTime(env, p.t));
	const at = g.at + dt;
	if (at < g.dur) return { ...p, t: clamp(glideAt(g, at), b.from, b.to), glide: { ...g, at } };
	if (p.phase === 'brake') return arrive(b.to, env);
	if (p.phase === 'rewind') return { phase: 'run', t: clamp(g.to, b.from, b.to), rate: 0, glide: null, wait: 0, ended: false };
	return rest(snapTime(env, g.to));
}

/* ---------- pemutar: menjalankan mesin terhadap keadaan milik pemanggil ---------- */

export interface PlayerHost {
	/** Sumbu, jendela, kecepatan, ulang, dan preferensi gerak saat ini; null bila belum ada yang bisa diputar. */
	env(): PlayEnv | null;
	/** Waktu terpilih saat ini; null = mengikuti "sekarang". */
	read(): number | null;
	/** Posisi mulai bila `read()` null (jam data "sekarang"). */
	origin(): number | null;
	write(t: number): void;
	playing(): boolean;
	setPlaying(on: boolean): void;
	/** Dipanggil tiap kali tahap mesin berganti. */
	onPhase?(phase: PlayPhase): void;
	/** pengganti untuk pengujian */
	raf?: (cb: (now: number) => void) => number;
	caf?: (handle: number) => void;
	now?: () => number;
}

export interface Player {
	readonly phase: PlayPhase;
	/** Sedang ditahan karena slider digeser, dan akan dilanjutkan setelah dilepas. */
	readonly holding: boolean;
	play(): void;
	/** Jeda dengan peluncuran ke jam data terdekat. */
	pause(): void;
	toggle(): void;
	/** Berhenti seketika di jam data terdekat (tab disembunyikan, slider dilepas dari halaman). */
	stop(): void;
	/** Slider mulai digeser: pemutaran ditahan tanpa mengubah `playing`. */
	beginScrub(): void;
	/** Posisi baru selama digeser. Hanya berlaku selama `holding`. */
	scrubTo(t: number): void;
	/** Slider dilepas: pemutaran dilanjutkan bila tadinya berjalan. */
	endScrub(): void;
	/** Menyesuaikan diri setelah `playing` diubah dari luar: mulai bila diminta dan belum berjalan. */
	sync(): void;
}

/**
 * Membuat pemutar. Pemutar menulis waktu terpilih tiap bingkai selama berjalan. Bila pihak lain
 * menulis waktu terpilih (pengguna memilih jam, menekan "Sekarang", mengganti rentang), pemutar
 * melepaskan diri tanpa menimpa pilihan itu.
 */
export function createPlayer(host: PlayerHost): Player {
	let head = rest(0);
	let handle: number | null = null;
	let last = 0;
	/** nilai terakhir yang ditulis pemutar; berbeda dari `host.read()` berarti pihak lain sudah menulis */
	let wrote: number | null = null;
	let scrub = false;

	const now = (): number => (host.now ? host.now() : typeof performance !== 'undefined' ? performance.now() : Date.now());
	const raf = (cb: (t: number) => void): number | null => {
		if (host.raf) return host.raf(cb);
		return typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : null;
	};
	const caf = (h: number): void => {
		if (host.caf) host.caf(h);
		else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(h);
	};

	function cancel(): void {
		if (handle !== null) caf(handle);
		handle = null;
	}

	/** Dibaca lewat fungsi karena `commit` mengganti `head`. */
	const idle = (): boolean => head.phase === 'idle';

	function schedule(): void {
		if (handle === null) handle = raf(frame);
	}

	function commit(next: Playhead): void {
		const prev = head.phase;
		head = next;
		wrote = next.t;
		if (host.read() !== next.t) host.write(next.t);
		if (next.phase !== prev) host.onPhase?.(next.phase);
	}

	function setPlaying(on: boolean): void {
		if (host.playing() !== on) host.setPlaying(on);
	}

	/** Pihak lain mengambil alih waktu terpilih: berhenti tanpa menulis apa pun. */
	function release(): void {
		cancel();
		const prev = head.phase;
		head = rest(head.t);
		wrote = null;
		scrub = false;
		setPlaying(false);
		if (prev !== 'idle') host.onPhase?.('idle');
	}

	function frame(): void {
		handle = null;
		if (idle()) return;
		const env = host.env();
		if (!env || host.read() !== wrote) return release();
		// dihentikan dari luar tanpa memindahkan waktu: berhenti dengan peluncuran yang sama seperti jeda
		if (!host.playing() && isAdvancing(head.phase)) {
			commit(settle(head, env));
			if (idle()) return;
		}
		const t = now();
		const dt = clamp(t - last, 0, MAX_FRAME_MS);
		last = t;
		commit(tick(head, dt, env));
		if (idle()) setPlaying(false);
		else schedule();
	}

	function play(): void {
		const env = host.env();
		if (!env) return setPlaying(false);
		scrub = false;
		const mine = head.phase !== 'idle' && host.read() === wrote;
		const base = mine ? head : rest(host.read() ?? host.origin() ?? env.times[clamp(env.lo, 0, env.times.length - 1)]);
		const next = begin(base, env);
		if (next.phase === 'idle') return setPlaying(false);
		cancel();
		last = now();
		setPlaying(true);
		commit(next);
		schedule();
		// tanpa requestAnimationFrame tidak ada yang bisa memajukan waktu
		if (handle === null) stop();
	}

	function stop(): void {
		cancel();
		scrub = false;
		if (head.phase !== 'idle') {
			const env = host.env();
			const mine = host.read() === wrote;
			if (env && mine) commit(rest(snapTime(env, head.t)));
			else {
				head = rest(head.t);
				wrote = null;
				host.onPhase?.('idle');
			}
		} else if (wrote !== null && host.read() === wrote) {
			// ditahan di antara dua jam (slider dipegang tanpa digeser): rapikan ke jam data
			const env = host.env();
			if (env) commit(rest(snapTime(env, head.t)));
		}
		setPlaying(false);
	}

	function pause(): void {
		if (scrub || !isAdvancing(head.phase)) return stop();
		const env = host.env();
		if (!env) return stop();
		setPlaying(false);
		commit(settle(head, env));
		if (idle()) cancel();
		else schedule();
	}

	return {
		get phase() {
			return head.phase;
		},
		get holding() {
			return scrub;
		},
		play,
		pause,
		stop,
		toggle() {
			if (host.playing()) pause();
			else play();
		},
		beginScrub() {
			if (!host.playing() || !isAdvancing(head.phase) || host.read() !== wrote) return stop();
			cancel();
			head = rest(head.t);
			scrub = true;
			host.onPhase?.('idle');
		},
		scrubTo(t: number) {
			if (!scrub || !Number.isFinite(t)) return;
			head = rest(t);
			wrote = t;
			host.write(t);
		},
		endScrub() {
			if (!scrub) return;
			scrub = false;
			if (host.playing() && host.read() === wrote) play();
			else stop();
		},
		sync() {
			if (host.playing() && idle() && !scrub) play();
		}
	};
}
