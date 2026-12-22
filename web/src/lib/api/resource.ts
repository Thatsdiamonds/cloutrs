/**
 * Satu payload yang hidup: memegang salinan terakhir yang baik, status pengambilan,
 * dan jadwal percobaan berikutnya. TypeScript murni (tanpa Svelte) supaya bisa diuji;
 * UI berlangganan lewat `subscribe`.
 *
 * Jaminan:
 *  - salinan baik tidak pernah dibuang karena pengambilan gagal
 *  - tidak ada dua pengambilan bertumpuk untuk sumber yang sama
 *  - ganti kunci (lokasi) membatalkan permintaan lama; hasil yang datang terlambat diabaikan
 *  - sumber yang dijeda (panelnya tidak terlihat) tetap memegang datanya tetapi tidak dijadwalkan
 */
import type { Client, Snapshot } from './client';
import type { Failure } from './failure';
import { isOverdue } from './freshness';
import { breakerOpen, nextDueAt } from './schedule';
import type { GetKind } from './types';

export interface ResourceView<K extends GetKind> {
	kind: K;
	/** null = tidak aktif */
	key: string | null;
	snap: Snapshot<K> | null;
	/** kegagalan pengambilan terakhir; null setelah sukses */
	failure: Failure | null;
	busy: boolean;
	failCount: number;
	/** cache lokal sudah diperiksa untuk kunci ini */
	cacheChecked: boolean;
	lastAttemptAt: number | null;
	/** epoch detik percobaan otomatis berikutnya */
	dueAt: number;
	breakerOpen: boolean;
}

export interface ResourceDeps {
	client: Client;
	now: () => number;
	random: () => number;
}

const MEMO_LIMIT = 8;

export class Resource<K extends GetKind> {
	readonly kind: K;
	#deps: ResourceDeps;
	#view: ResourceView<K>;
	#listeners = new Set<() => void>();
	#gen = 0;
	#ctrl: AbortController | null = null;
	#retryAfterS: number | null = null;
	#lateCount = 0;
	#memo = new Map<string, Snapshot<K>>();
	#paused = false;

	constructor(kind: K, deps: ResourceDeps) {
		this.kind = kind;
		this.#deps = deps;
		this.#view = {
			kind,
			key: null,
			snap: null,
			failure: null,
			busy: false,
			failCount: 0,
			cacheChecked: false,
			lastAttemptAt: null,
			dueAt: 0,
			breakerOpen: false
		};
	}

	get view(): ResourceView<K> {
		return this.#view;
	}

	subscribe(fn: () => void): () => void {
		this.#listeners.add(fn);
		return () => this.#listeners.delete(fn);
	}

	#set(patch: Partial<ResourceView<K>>): void {
		this.#view = { ...this.#view, ...patch };
		for (const fn of [...this.#listeners]) {
			try {
				fn();
			} catch {
				/* pendengar yang rusak tidak boleh menghentikan yang lain */
			}
		}
	}

	/** Mengaktifkan sumber untuk sebuah kunci ('' = payload global), atau null untuk mematikan. */
	setKey(key: string | null): void {
		if (key === this.#view.key) return;
		this.#gen++;
		this.#ctrl?.abort();
		this.#ctrl = null;
		this.#retryAfterS = null;
		this.#lateCount = 0;
		const memo = key !== null ? (this.#memo.get(key) ?? null) : null;
		this.#set({
			key,
			snap: memo,
			failure: null,
			busy: false,
			failCount: 0,
			cacheChecked: memo !== null,
			lastAttemptAt: null,
			dueAt: 0,
			breakerOpen: false
		});
		if (key !== null) void this.refresh();
	}

	isDue(nowS: number): boolean {
		const v = this.#view;
		return !this.#paused && v.key !== null && !v.busy && nowS >= v.dueAt;
	}

	/**
	 * Menjeda atau melanjutkan penjadwalan tanpa membuang data. Dipakai untuk payload yang
	 * panelnya sedang tidak terlihat. Pengambilan yang sudah berjalan dibiarkan selesai;
	 * `refresh()` manual (tombol "Coba lagi") tetap berfungsi.
	 */
	setPaused(paused: boolean): void {
		this.#paused = paused;
	}

	get paused(): boolean {
		return this.#paused;
	}

	/** Majukan jadwal (mis. jaringan baru kembali), tanpa melanggar jeda minimum. */
	hasten(nowS: number, minGapS: number): void {
		const v = this.#view;
		if (v.key === null || v.busy || v.failCount === 0) return;
		const earliest = (v.lastAttemptAt ?? 0) + minGapS;
		if (v.dueAt > earliest) this.#set({ dueAt: Math.max(earliest, nowS) });
	}

	/** Mengambil ulang. Aman dipanggil kapan saja: panggilan saat masih sibuk diabaikan. */
	async refresh(): Promise<void> {
		const key = this.#view.key;
		if (key === null || this.#view.busy) return;
		const gen = ++this.#gen;
		const ctrl = new AbortController();
		this.#ctrl = ctrl;
		const { client, now, random } = this.#deps;
		this.#set({ busy: true });

		try {
			let snap = this.#view.snap;
			if (!snap && !this.#view.cacheChecked) {
				const cached = await client.readCached(this.kind, key).catch(() => null);
				if (gen !== this.#gen) return;
				snap = cached;
				if (cached) this.#remember(key, cached);
				this.#set({ snap: cached, cacheChecked: true });
			}

			const out = await client.fetchFresh(this.kind, key, { signal: ctrl.signal, cached: snap });
			if (gen !== this.#gen) return;

			const t = now();
			if (out.ok) {
				const offlineCopy = out.snap.source === 'sw-cache';
				const failCount = offlineCopy ? this.#view.failCount + 1 : 0;
				this.#retryAfterS = null;
				this.#lateCount = !offlineCopy && isOverdue(out.snap.env, t) ? this.#lateCount + 1 : 0;
				this.#remember(key, out.snap);
				this.#set({
					snap: out.snap,
					failure: offlineCopy
						? { type: 'network', message: 'dijawab dari cadangan luring' }
						: null,
					busy: false,
					failCount,
					lastAttemptAt: t,
					breakerOpen: breakerOpen(failCount),
					dueAt: nextDueAt({
						lastAttemptAt: t,
						failCount,
						nextUpdateAt: out.snap.env.next_update_at,
						retryAfterS: null,
						lateCount: this.#lateCount,
						jitter: random()
					})
				});
				return;
			}

			if (out.failure.type === 'aborted') {
				this.#set({ busy: false });
				return;
			}
			const failCount = this.#view.failCount + 1;
			this.#retryAfterS = out.failure.type === 'http' ? out.failure.retryAfterS : null;
			this.#set({
				failure: out.failure,
				busy: false,
				failCount,
				lastAttemptAt: t,
				breakerOpen: breakerOpen(failCount),
				dueAt: nextDueAt({
					lastAttemptAt: t,
					failCount,
					nextUpdateAt: this.#view.snap?.env.next_update_at ?? null,
					retryAfterS: this.#retryAfterS,
					lateCount: this.#lateCount,
					jitter: random()
				})
			});
		} catch (e) {
			// Tidak seharusnya terjadi (semua lapisan mengembalikan hasil bertipe), tetapi
			// sumber tidak boleh terkunci dalam keadaan sibuk.
			if (gen !== this.#gen) return;
			const t = now();
			const failCount = this.#view.failCount + 1;
			this.#set({
				failure: { type: 'network', message: e instanceof Error ? e.message : String(e) },
				busy: false,
				failCount,
				lastAttemptAt: t,
				breakerOpen: breakerOpen(failCount),
				dueAt: nextDueAt({
					lastAttemptAt: t,
					failCount,
					nextUpdateAt: this.#view.snap?.env.next_update_at ?? null,
					retryAfterS: null,
					lateCount: this.#lateCount,
					jitter: random()
				})
			});
		} finally {
			if (this.#ctrl === ctrl) this.#ctrl = null;
		}
	}

	/** Lupakan semua salinan di memori (dipakai setelah cache dikosongkan). */
	reset(): void {
		const key = this.#view.key;
		this.#memo.clear();
		this.#gen++;
		this.#ctrl?.abort();
		this.#ctrl = null;
		this.#view = { ...this.#view, key: null };
		this.setKey(key);
	}

	#remember(key: string, snap: Snapshot<K>): void {
		this.#memo.delete(key);
		this.#memo.set(key, snap);
		if (this.#memo.size > MEMO_LIMIT) {
			const oldest = this.#memo.keys().next().value;
			if (oldest !== undefined) this.#memo.delete(oldest);
		}
	}
}

/* ---------- penjadwal ---------- */

export interface TickerEnv {
	now: () => number;
	isVisible: () => boolean;
	isOnline: () => boolean;
	setInterval: (fn: () => void, ms: number) => unknown;
	clearInterval: (h: unknown) => void;
}

interface Refreshable {
	isDue(nowS: number): boolean;
	hasten(nowS: number, minGapS: number): void;
	refresh(): Promise<void>;
}

/**
 * Satu pewaktu untuk semua sumber: berhenti saat tab tersembunyi, tidak meminta apa pun
 * saat luring, dan hanya menyentuh sumber yang jadwalnya sudah tiba.
 */
export class Ticker {
	#env: TickerEnv;
	#items = new Set<Refreshable>();
	#handle: unknown = null;
	#onTick: (() => void) | null;
	readonly periodMs: number;

	constructor(env: TickerEnv, opts: { periodMs?: number; onTick?: () => void } = {}) {
		this.#env = env;
		this.periodMs = opts.periodMs ?? 15_000;
		this.#onTick = opts.onTick ?? null;
	}

	add(r: Refreshable): void {
		this.#items.add(r);
	}

	get running(): boolean {
		return this.#handle !== null;
	}

	/** Panggil saat mulai dan setiap kali visibilitas berubah. */
	sync(): void {
		if (this.#env.isVisible()) {
			if (this.#handle === null) {
				this.#handle = this.#env.setInterval(() => this.tick(), this.periodMs);
			}
			this.tick();
		} else if (this.#handle !== null) {
			this.#env.clearInterval(this.#handle);
			this.#handle = null;
		}
	}

	/** Jaringan kembali: sumber yang sedang gagal boleh dicoba lebih cepat. */
	networkRestored(): void {
		const t = this.#env.now();
		for (const r of this.#items) r.hasten(t, 5);
		this.tick();
	}

	tick(): void {
		this.#onTick?.();
		if (!this.#env.isVisible() || !this.#env.isOnline()) return;
		const t = this.#env.now();
		for (const r of this.#items) {
			if (r.isDue(t)) void r.refresh();
		}
	}

	stop(): void {
		if (this.#handle !== null) this.#env.clearInterval(this.#handle);
		this.#handle = null;
	}
}
