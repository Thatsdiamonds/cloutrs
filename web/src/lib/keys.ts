/**
 * Perutean papan ketik dan daftar pintasan.
 *
 * Satu tombol hanya boleh punya satu pemilik pada satu saat. Pemiliknya ditentukan per `keydown`
 * dari dua hal: elemen yang berfokus, dan di mana interaksi terakhir (klik atau fokus) terjadi.
 *
 *   'map'      kamera peta: panah, + dan -, Alt+panah, Home (kembalikan tampilan)
 *   'slider'   waktu: Spasi, [ ] , . N L di mana pun; panah/Home/End/PageUp/PageDown saat slider berfokus
 *   'timeline' kursor timeline: kiri/kanan, Home, Escape saat lajur atau grafik berfokus
 *   'global'   pintasan aplikasi lain yang berupa satu karakter, mis. "?"
 *   'native'   peramban atau widget yang berfokus; tidak ada yang boleh mengambilnya
 *
 * Aturan tetap: tidak ada pintasan yang berjalan selama pengguna mengetik (input, textarea, select,
 * contenteditable), di dalam popover/dialog/laci percakapan yang terbuka, bila Ctrl atau Meta ditekan,
 * atau bila tombolnya sudah ditangani (`defaultPrevented`).
 *
 * Penanda di DOM (opsional, mengalahkan tebakan dari struktur halaman):
 *   data-keyzone="map" | "panel" | "topbar"   wilayah halaman
 *   data-keys="timeline"                      elemen ini menangani kiri/kanan/Home/Escape sendiri
 *   data-keys="native"                        semua tombol di dalam elemen ini dibiarkan
 */

export type KeyOwner = 'map' | 'slider' | 'timeline' | 'global' | 'native';

/** Wilayah halaman tempat interaksi terjadi. */
export type KeyZone = 'map' | 'panel' | 'topbar' | 'other';

/** Jenis elemen yang berfokus, sejauh yang menentukan nasib sebuah tombol. */
export type FocusKind =
	/** tidak ada yang berfokus (body) */
	| 'none'
	/** kolom teks, select, atau contenteditable */
	| 'typing'
	/** di dalam popover, dialog, laci percakapan, atau elemen bertanda data-keys="native" */
	| 'overlay'
	/** slider (input range) */
	| 'range'
	/** lajur timeline atau grafik yang punya kursor papan ketik */
	| 'timeline'
	/** widget yang memakai panah sendiri: tab, radio, menu, daftar pilihan */
	| 'widget'
	/** tombol, tautan, kotak centang: panah tidak berarti apa-apa di sini */
	| 'control';

export interface KeyInput {
	/** `KeyboardEvent.key` */
	key: string;
	alt: boolean;
	ctrl: boolean;
	meta: boolean;
	shift: boolean;
	defaultPrevented?: boolean;
	/** sedang menyusun teks lewat IME */
	composing?: boolean;
}

export interface KeyContext {
	focus: FocusKind;
	/** wilayah elemen yang berfokus; bila tidak ada yang berfokus, wilayah interaksi terakhir (null = belum ada interaksi) */
	zone: KeyZone | null;
	/** elemen yang berfokus menanggapi Spasi sendiri (tombol, tautan, kotak centang) */
	activates: boolean;
	/** peta interaktif sedang terpasang */
	mapActive: boolean;
}

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const ZOOM = new Set(['+', '-', '=']);
const PLAYBACK = new Set(['[', ']', ',', '.', 'n', 'l']);
const PAGING = new Set(['End', 'PageUp', 'PageDown']);

/** Wilayah yang membuat panah polos menjadi milik peta. null = belum ada interaksi sama sekali. */
const zoneGivesArrowsToMap = (zone: KeyZone | null): boolean => zone === null || zone === 'map' || zone === 'topbar';

/**
 * Menentukan pemilik sebuah tombol. Fungsi murni: semua yang perlu diketahui ada di argumennya.
 * Hasil selain 'native' berarti pemilik itu boleh mengambil tombolnya; yang benar-benar mengambil
 * memanggil `preventDefault()`.
 */
export function routeKey(k: KeyInput, ctx: KeyContext): KeyOwner {
	if (k.defaultPrevented || k.composing) return 'native';
	if (k.ctrl || k.meta) return 'native';
	if (ctx.focus === 'typing' || ctx.focus === 'overlay') return 'native';

	const map: KeyOwner = ctx.mapActive ? 'map' : 'native';
	const key = k.key.length === 1 ? k.key.toLowerCase() : k.key;

	// perbesar/perkecil dan Alt+panah milik peta dari mana pun di luar kolom teks
	if (ZOOM.has(key)) return map;
	if (ARROWS.has(key) && k.alt) return map;
	if (k.alt) return 'native';

	if (ARROWS.has(key)) {
		if (ctx.focus === 'range') return 'slider';
		if (ctx.focus === 'timeline') return key === 'ArrowLeft' || key === 'ArrowRight' ? 'timeline' : 'native';
		if (ctx.focus === 'widget') return 'native';
		// panah atas/bawah tetap menggulung panel bila interaksi terakhir ada di sana
		return zoneGivesArrowsToMap(ctx.zone) ? map : 'native';
	}
	if (key === 'Home') {
		if (ctx.focus === 'range') return 'slider';
		if (ctx.focus === 'timeline') return 'timeline';
		if (ctx.focus === 'widget') return 'native';
		return zoneGivesArrowsToMap(ctx.zone) ? map : 'native';
	}
	if (PAGING.has(key)) return ctx.focus === 'range' ? 'slider' : 'native';
	if (key === 'Escape') return ctx.focus === 'timeline' ? 'timeline' : 'native';

	if (key === ' ') return ctx.activates ? 'native' : 'slider';
	if (PLAYBACK.has(key)) return 'slider';

	// sisanya: hanya satu karakter tercetak yang boleh menjadi pintasan aplikasi
	return k.key.length === 1 ? 'global' : 'native';
}

/* ---------- membaca DOM ---------- */

/** Bagian Element yang dipakai di sini; cukup kecil supaya bisa ditiru dalam pengujian. */
export interface ElementLike {
	tagName: string;
	parentElement: ElementLike | null;
	getAttribute(name: string): string | null;
	classList: { contains(name: string): boolean };
	id?: string;
	isContentEditable?: boolean;
}

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color', 'image']);
const ARROW_ROLES = new Set(['tab', 'tablist', 'radio', 'radiogroup', 'menu', 'menubar', 'menuitem', 'listbox', 'option', 'grid', 'tree', 'treeitem', 'spinbutton', 'combobox']);
const ACTIVATING_ROLES = new Set(['button', 'link', 'checkbox', 'switch', 'tab', 'menuitem', 'option', 'radio']);
const ZONES = new Set<KeyZone>(['map', 'panel', 'topbar', 'other']);

/** Akhir penelusuran ke atas: tidak ada elemen, bukan elemen (mis. document), atau akar halaman. */
function isRoot(el: ElementLike | null): boolean {
	if (!el || typeof el.tagName !== 'string') return true;
	const tag = el.tagName.toUpperCase();
	return tag === 'BODY' || tag === 'HTML';
}

function inputType(el: ElementLike): string {
	return (el.getAttribute('type') ?? 'text').toLowerCase();
}

/** Pengguna sedang mengetik di elemen ini: pintasan satu tombol tidak boleh berjalan. */
export function isTypingTarget(el: ElementLike | null): boolean {
	if (!el || isRoot(el)) return false;
	const tag = el.tagName.toUpperCase();
	if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(inputType(el));
	if (el.isContentEditable === true) return true;
	const ce = el.getAttribute('contenteditable');
	return ce === '' || ce === 'true' || ce === 'plaintext-only';
}

/** Wilayah halaman sebuah elemen: penanda `data-keyzone` lebih dulu, lalu struktur halaman. */
export function zoneOf(el: ElementLike | null): KeyZone {
	for (let n = el; n && !isRoot(n); n = n.parentElement) {
		const marked = n.getAttribute('data-keyzone');
		if (marked && ZONES.has(marked as KeyZone)) return marked as KeyZone;
		const tag = n.tagName.toUpperCase();
		if (n.classList.contains('mapcol')) return 'map';
		if (tag === 'ASIDE' && n.classList.contains('side')) return 'panel';
		if (tag === 'HEADER' && n.classList.contains('bar')) return 'topbar';
	}
	return 'other';
}

/** Jenis fokus, wilayah, dan apakah Spasi milik elemen itu sendiri. Wilayah null bila tidak ada yang berfokus. */
export function describeTarget(el: ElementLike | null): { focus: FocusKind; zone: KeyZone | null; activates: boolean } {
	if (!el || isRoot(el)) return { focus: 'none', zone: null, activates: false };
	const zone = zoneOf(el);
	if (isTypingTarget(el)) return { focus: 'typing', zone, activates: true };

	let timeline = false;
	for (let n: ElementLike | null = el; n && !isRoot(n); n = n.parentElement) {
		const keys = n.getAttribute('data-keys');
		const tag = n.tagName.toUpperCase();
		if (keys === 'native' || n.id === 'chat' || n.getAttribute('popover') !== null || n.getAttribute('aria-modal') === 'true' || (tag === 'DIALOG' && n.getAttribute('open') !== null)) {
			return { focus: 'overlay', zone, activates: true };
		}
		if (keys === 'timeline' || n.classList.contains('lanes')) timeline = true;
	}

	const tag = el.tagName.toUpperCase();
	const role = (el.getAttribute('role') ?? '').toLowerCase();
	const type = tag === 'INPUT' ? inputType(el) : '';
	const activates = tag === 'BUTTON' || tag === 'SUMMARY' || (tag === 'A' && el.getAttribute('href') !== null) || (tag === 'INPUT' && type !== 'range') || ACTIVATING_ROLES.has(role);

	if (type === 'range' || role === 'slider') return { focus: 'range', zone, activates: false };
	// grafik dengan kursor papan ketik: wadahnya sendiri yang berfokus
	if (timeline || (el.classList.contains('host') && el.getAttribute('tabindex') !== null)) return { focus: 'timeline', zone, activates };
	if (type === 'radio' || ARROW_ROLES.has(role)) return { focus: 'widget', zone, activates };
	return { focus: 'control', zone, activates };
}

/** Membaca tombol dari sebuah KeyboardEvent. AltGr (Ctrl+Alt di Windows) dianggap mengetik karakter, bukan pintasan. */
export function keyInput(e: KeyboardEvent): KeyInput {
	const altGr = typeof e.getModifierState === 'function' && e.getModifierState('AltGraph');
	return {
		key: e.key,
		alt: e.altKey && !altGr,
		ctrl: e.ctrlKey && !altGr,
		meta: e.metaKey,
		shift: e.shiftKey,
		defaultPrevented: e.defaultPrevented,
		composing: e.isComposing
	};
}

/* ---------- keadaan hidup ---------- */

let lastZone: KeyZone | null = null;
let mapActive = false;

/** Dipanggil komponen peta saat peta interaktif terpasang (true) dan dilepas (false). Tanpa ini tidak ada tombol yang dirutekan ke peta. */
export function setMapKeysActive(active: boolean): void {
	mapActive = active;
}

/** Wilayah interaksi terakhir (klik atau fokus); null = belum ada interaksi. */
export function lastInteractionZone(): KeyZone | null {
	return lastZone;
}

/** Mencatat interaksi secara manual; router melakukannya sendiri untuk pointerdown dan focusin. */
export function noteInteraction(zone: KeyZone | null): void {
	lastZone = zone;
}

/** Konteks perutean untuk elemen yang menerima tombol (biasanya `e.target`). */
export function keyContext(target: EventTarget | ElementLike | null): KeyContext {
	const el = target && typeof (target as ElementLike).tagName === 'string' ? (target as ElementLike) : null;
	const d = describeTarget(el);
	return { focus: d.focus, zone: d.focus === 'none' ? lastZone : d.zone, activates: d.activates, mapActive };
}

/**
 * Pemilik tombol untuk sebuah `keydown` yang sedang berlangsung. Dipakai fitur yang mendengarkan
 * papan ketik sendiri (mis. kamera peta dengan tombol ditahan):
 * `if (ownerOf(e) !== 'map') return; e.preventDefault();`
 */
export function ownerOf(e: KeyboardEvent): KeyOwner {
	return routeKey(keyInput(e), keyContext(e.target));
}

/* ---------- daftar pintasan ---------- */

export type ShortcutGroup = 'peta' | 'waktu' | 'timeline' | 'umum';

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = ['peta', 'waktu', 'timeline', 'umum'];

const GROUP_OWNER: Record<ShortcutGroup, KeyOwner> = { peta: 'map', waktu: 'slider', timeline: 'timeline', umum: 'global' };

export interface Shortcut {
	/** unik; mendaftarkan id yang sama mengganti yang lama */
	id: string;
	/**
	 * Tombol pemicu: nama `KeyboardEvent.key`, dengan awalan `Alt+` atau `Shift+` bila perlu.
	 * Nama pendek yang dikenal: Space, Plus, Minus, Esc, Left, Right, Up, Down.
	 * Contoh: 'Space', ['ArrowLeft', 'ArrowRight'], 'Alt+ArrowUp', ['Plus', '='], '?', 'n'.
	 */
	keys: string | string[];
	/** keterangan di panel bantuan, mis. "Putar atau jeda" */
	label: string;
	group: ShortcutGroup;
	/** pemilik tombol; bawaan mengikuti kelompok (peta → 'map', waktu → 'slider', timeline → 'timeline', umum → 'global') */
	owner?: KeyOwner;
	/** dijalankan saat tombol ditekan dan pemiliknya cocok; tanpa ini entri hanya muncul di panel bantuan */
	run?: (e: KeyboardEvent | null) => void;
	/** pintasan hanya berlaku selama ini benar */
	when?: () => boolean;
	/** ikut berulang selama tombol ditahan; bawaan tidak */
	repeat?: boolean;
	/** tulisan tombol di panel bantuan bila berbeda dari `keys`, mis. ['←', '→', '↑', '↓'] */
	caps?: string[];
	/** teks tombol di panel bantuan yang menjalankan `run`, mis. "Kembalikan tampilan peta" */
	action?: string;
	/** urutan di dalam kelompok; kecil lebih dulu */
	order?: number;
}

const registry = new Map<string, Shortcut>();
const listeners = new Set<() => void>();

function changed(): void {
	for (const fn of listeners) fn();
}

/** Mendaftarkan satu pintasan. Mengembalikan fungsi untuk mencabutnya (panggil saat komponen dilepas). */
export function registerShortcut(s: Shortcut): () => void {
	registry.set(s.id, s);
	changed();
	return () => {
		if (registry.get(s.id) === s) {
			registry.delete(s.id);
			changed();
		}
	};
}

/** Mendaftarkan beberapa pintasan sekaligus; fungsi yang dikembalikan mencabut semuanya. */
export function registerShortcuts(list: readonly Shortcut[]): () => void {
	const undo = list.map(registerShortcut);
	return () => undo.forEach((fn) => fn());
}

/** Dipanggil setiap kali daftar pintasan berubah. */
export function onShortcutsChange(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

/** Pintasan terdaftar per kelompok, dalam urutan tampil. Kelompok kosong tidak disertakan. */
export function shortcutGroups(): Array<{ group: ShortcutGroup; items: Shortcut[] }> {
	const all = [...registry.values()];
	return SHORTCUT_GROUPS.map((group) => ({
		group,
		items: all.filter((s) => s.group === group).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
	})).filter((g) => g.items.length > 0);
}

const KEY_ALIASES: Record<string, string> = {
	space: ' ',
	spasi: ' ',
	plus: '+',
	minus: '-',
	esc: 'Escape',
	left: 'ArrowLeft',
	right: 'ArrowRight',
	up: 'ArrowUp',
	down: 'ArrowDown'
};

interface KeySpec {
	key: string;
	alt: boolean;
	shift: boolean;
}

function parseSpec(spec: string): KeySpec {
	// tombol "+" sendiri ditulis sebagai 'Plus', jadi '+' di sini selalu pemisah, kecuali spesifikasinya memang hanya '+'
	const parts = spec === '+' ? ['+'] : spec.split('+').map((p) => p.trim());
	const name = parts[parts.length - 1] ?? '';
	const mods = parts.slice(0, -1).map((m) => m.toLowerCase());
	return { key: KEY_ALIASES[name.toLowerCase()] ?? name, alt: mods.includes('alt'), shift: mods.includes('shift') };
}

/**
 * Apakah tombol yang ditekan cocok dengan satu spesifikasi. Karakter tunggal dicocokkan tanpa
 * membedakan huruf besar-kecil dan tanpa melihat Shift (karena "?" dan "+" memerlukannya);
 * tombol bernama (panah, Home, …) harus cocok keadaan Shift-nya. Alt selalu harus cocok.
 */
export function matchesKey(spec: string, k: KeyInput): boolean {
	const s = parseSpec(spec);
	if (s.alt !== k.alt) return false;
	if (s.key.length === 1) return s.key.toLowerCase() === k.key.toLowerCase();
	return s.key === k.key && s.shift === k.shift;
}

const CAP_NAMES: Record<string, string> = {
	' ': 'Spasi',
	ArrowLeft: '←',
	ArrowRight: '→',
	ArrowUp: '↑',
	ArrowDown: '↓',
	Escape: 'Esc',
	PageUp: 'PgUp',
	PageDown: 'PgDn'
};

/** Tulisan tombol untuk satu spesifikasi, mis. 'Alt+ArrowLeft' → ['Alt', '←']. */
export function keyCaps(spec: string): string[] {
	const s = parseSpec(spec);
	const cap = CAP_NAMES[s.key] ?? (s.key.length === 1 ? s.key.toUpperCase() : s.key);
	return [...(s.alt ? ['Alt'] : []), ...(s.shift ? ['Shift'] : []), cap];
}

/** Pintasan dengan `run` yang cocok dengan tombol dan pemiliknya; null bila tidak ada. */
export function findShortcut(k: KeyInput, owner: KeyOwner): Shortcut | null {
	if (owner === 'native') return null;
	for (const s of registry.values()) {
		if (!s.run || (s.owner ?? GROUP_OWNER[s.group]) !== owner) continue;
		const keys = Array.isArray(s.keys) ? s.keys : [s.keys];
		if (!keys.some((spec) => matchesKey(spec, k))) continue;
		if (s.when && !s.when()) continue;
		return s;
	}
	return null;
}

/**
 * Memasang router: mencatat wilayah interaksi terakhir dan menjalankan pintasan terdaftar.
 * Dipasang sekali oleh kerangka aplikasi. Mengembalikan fungsi untuk melepasnya.
 */
export function installKeyRouter(target: Window = window): () => void {
	// Panel bantuan, popover, laci, dan kaki halaman bukan wilayah kerja: membukanya tidak boleh
	// mengubah siapa yang memiliki tombol panah sesudah ditutup.
	const note = (e: Event): void => {
		const el = e.target as unknown as ElementLike | null;
		if (isRoot(el)) return;
		const zone = zoneOf(el);
		if (zone !== 'other' && describeTarget(el).focus !== 'overlay') lastZone = zone;
	};
	const onKey = (e: KeyboardEvent): void => {
		const input = keyInput(e);
		const owner = routeKey(input, keyContext(e.target));
		const hit = findShortcut(input, owner);
		if (!hit) return;
		// tombol yang ditahan tetap milik pintasannya, tetapi hanya pintasan berulang yang dijalankan lagi
		e.preventDefault();
		if (!e.repeat || hit.repeat) hit.run?.(e);
	};
	target.addEventListener('pointerdown', note, true);
	target.addEventListener('focusin', note, true);
	target.addEventListener('keydown', onKey);
	return () => {
		target.removeEventListener('pointerdown', note, true);
		target.removeEventListener('focusin', note, true);
		target.removeEventListener('keydown', onKey);
	};
}
