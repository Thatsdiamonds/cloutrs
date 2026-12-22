/**
 * Cache "terakhir yang diketahui baik": setiap payload yang lolos validasi disimpan.
 * IndexedDB bila ada; bila tidak ada / diblokir / kuota habis / macet, diam-diam
 * turun ke memori. Tidak ada operasi di sini yang boleh melempar ke pemanggil.
 */

export const CACHE_FORMAT = 1;

export interface CacheRecord {
	/** `${kind}:${key}` */
	id: string;
	/** versi format normalisasi; catatan dengan versi lain dibuang */
	v: number;
	etag: string | null;
	/** epoch detik saat payload ini terakhir dipastikan ke server (200 atau 304) */
	fetchedAt: number;
	/** catatan perbaikan dari validasi saat payload diterima */
	issues: string[];
	payload: unknown;
}

export interface PayloadCache {
	get(id: string): Promise<CacheRecord | null>;
	put(rec: CacheRecord): Promise<void>;
	delete(id: string): Promise<void>;
	clear(): Promise<void>;
	backend(): 'idb' | 'memory';
}

export interface CacheOptions {
	name: string;
	/** undefined = pakai globalThis.indexedDB; null = paksa memori */
	idb?: IDBFactory | null;
	openTimeoutMs?: number;
}

const STORE = 'payloads';

function getFactory(opt: IDBFactory | null | undefined): IDBFactory | null {
	if (opt !== undefined) return opt;
	try {
		// Mengakses indexedDB bisa melempar di beberapa mode privat / iframe terkunci.
		return typeof indexedDB !== 'undefined' && indexedDB ? indexedDB : null;
	} catch {
		return null;
	}
}

function openDb(factory: IDBFactory, name: string, timeoutMs: number): Promise<IDBDatabase | null> {
	return new Promise((resolve) => {
		let done = false;
		const finish = (db: IDBDatabase | null) => {
			if (done) {
				// terbuka setelah kita menyerah: tutup supaya tidak menggantung
				try {
					db?.close();
				} catch {
					/* abaikan */
				}
				return;
			}
			done = true;
			clearTimeout(timer);
			resolve(db);
		};
		// open() bisa tidak pernah memanggil callback (Firefox privat lama, tab lain memblokir).
		const timer = setTimeout(() => finish(null), timeoutMs);
		try {
			const req = factory.open(name, 1);
			req.onupgradeneeded = () => {
				try {
					if (!req.result.objectStoreNames.contains(STORE)) {
						req.result.createObjectStore(STORE, { keyPath: 'id' });
					}
				} catch {
					/* ditangani oleh onerror */
				}
			};
			req.onsuccess = () => finish(req.result);
			req.onerror = () => finish(null);
			req.onblocked = () => finish(null);
		} catch {
			finish(null);
		}
	});
}

function tx<T>(
	db: IDBDatabase,
	mode: IDBTransactionMode,
	run: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
	return new Promise((resolve, reject) => {
		try {
			const t = db.transaction(STORE, mode);
			const req = run(t.objectStore(STORE));
			let value: T;
			req.onsuccess = () => {
				value = req.result;
				if (mode === 'readonly') resolve(value);
			};
			req.onerror = () => reject(req.error ?? new Error('idb request error'));
			t.oncomplete = () => resolve(value);
			t.onerror = () => reject(t.error ?? new Error('idb tx error'));
			t.onabort = () => reject(t.error ?? new Error('idb tx abort'));
		} catch (e) {
			reject(e);
		}
	});
}

function validRecord(r: unknown): r is CacheRecord {
	if (typeof r !== 'object' || r === null) return false;
	const o = r as Record<string, unknown>;
	return (
		typeof o.id === 'string' &&
		o.v === CACHE_FORMAT &&
		typeof o.fetchedAt === 'number' &&
		Number.isFinite(o.fetchedAt) &&
		(o.etag === null || typeof o.etag === 'string') &&
		Array.isArray(o.issues) &&
		typeof o.payload === 'object' &&
		o.payload !== null
	);
}

export function createCache(opts: CacheOptions): PayloadCache {
	const mem = new Map<string, CacheRecord>();
	const factory = getFactory(opts.idb);
	let mode: 'idb' | 'memory' = factory ? 'idb' : 'memory';
	let dbp: Promise<IDBDatabase | null> | null = null;

	function db(): Promise<IDBDatabase | null> {
		if (mode === 'memory' || !factory) return Promise.resolve(null);
		if (!dbp) {
			dbp = openDb(factory, opts.name, opts.openTimeoutMs ?? 1500).then((d) => {
				if (!d) {
					mode = 'memory';
					return null;
				}
				d.onversionchange = () => {
					try {
						d.close();
					} catch {
						/* abaikan */
					}
					dbp = null;
				};
				d.onclose = () => {
					dbp = null;
				};
				return d;
			});
		}
		return dbp;
	}

	function giveUp(): void {
		mode = 'memory';
		dbp = null;
	}

	return {
		backend: () => mode,

		async get(id) {
			const hit = mem.get(id);
			if (hit) return hit;
			try {
				const d = await db();
				if (!d) return null;
				const r = await tx<unknown>(d, 'readonly', (s) => s.get(id));
				if (validRecord(r)) {
					mem.set(id, r);
					return r;
				}
				if (r !== undefined) void tx(d, 'readwrite', (s) => s.delete(id)).catch(() => {});
				return null;
			} catch {
				return null;
			}
		},

		async put(rec) {
			mem.set(rec.id, rec);
			try {
				const d = await db();
				if (!d) return;
				try {
					await tx(d, 'readwrite', (s) => s.put(rec));
				} catch (e) {
					const name = (e as { name?: string } | null)?.name;
					if (name === 'QuotaExceededError') {
						// buang semua lalu coba sekali lagi; memori tetap memegang salinan sesi ini
						await tx(d, 'readwrite', (s) => s.clear());
						await tx(d, 'readwrite', (s) => s.put(rec));
					} else {
						throw e;
					}
				}
			} catch {
				giveUp();
			}
		},

		async delete(id) {
			mem.delete(id);
			try {
				const d = await db();
				if (d) await tx(d, 'readwrite', (s) => s.delete(id));
			} catch {
				/* abaikan */
			}
		},

		async clear() {
			mem.clear();
			try {
				const d = await db();
				if (d) await tx(d, 'readwrite', (s) => s.clear());
			} catch {
				/* abaikan */
			}
		}
	};
}
