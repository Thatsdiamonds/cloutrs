import { afterEach, describe, expect, it } from 'vitest';
import {
	describeTarget,
	findShortcut,
	installKeyRouter,
	isTypingTarget,
	keyCaps,
	keyContext,
	matchesKey,
	noteInteraction,
	registerShortcut,
	registerShortcuts,
	routeKey,
	setMapKeysActive,
	shortcutGroups,
	zoneOf,
	type ElementLike,
	type FocusKind,
	type KeyContext,
	type KeyInput,
	type KeyZone
} from '../src/lib/keys';

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({ key: k, alt: false, ctrl: false, meta: false, shift: false, ...mods });
const ctx = (focus: FocusKind, zone: KeyZone | null, more: Partial<KeyContext> = {}): KeyContext => ({ focus, zone, activates: false, mapActive: true, ...more });

/** Elemen tiruan: cukup untuk penelusuran ke atas yang dipakai router. */
function el(tag: string, o: { attrs?: Record<string, string>; classes?: string[]; id?: string; parent?: ElementLike | null; editable?: boolean } = {}): ElementLike {
	const attrs = o.attrs ?? {};
	const classes = o.classes ?? [];
	return {
		tagName: tag.toUpperCase(),
		parentElement: o.parent ?? null,
		getAttribute: (n) => (n in attrs ? attrs[n] : null),
		classList: { contains: (c) => classes.includes(c) },
		id: o.id ?? '',
		isContentEditable: o.editable ?? false
	};
}

const body = el('body');
const mapcol = el('section', { classes: ['mapcol'], parent: body });
const side = el('aside', { classes: ['side'], parent: body });
const topbar = el('header', { classes: ['bar'], parent: body });

describe('papan ketik: pemilik tombol', () => {
	it('tanpa fokus: panah milik peta kecuali interaksi terakhir ada di panel', () => {
		for (const zone of [null, 'map', 'topbar'] as const) {
			expect(routeKey(key('ArrowUp'), ctx('none', zone))).toBe('map');
			expect(routeKey(key('ArrowLeft', { shift: true }), ctx('none', zone))).toBe('map');
			expect(routeKey(key('Home'), ctx('none', zone))).toBe('map');
		}
		for (const zone of ['panel', 'other'] as const) {
			expect(routeKey(key('ArrowDown'), ctx('none', zone))).toBe('native');
			expect(routeKey(key('Home'), ctx('none', zone))).toBe('native');
			// perbesar/perkecil dan Alt+panah tetap milik peta
			expect(routeKey(key('+', { shift: true }), ctx('none', zone))).toBe('map');
			expect(routeKey(key('-'), ctx('none', zone))).toBe('map');
			expect(routeKey(key('='), ctx('none', zone))).toBe('map');
			expect(routeKey(key('ArrowDown', { alt: true }), ctx('none', zone))).toBe('map');
		}
	});

	it('tombol dan tautan di kolom peta atau bilah atas: panah tetap milik peta', () => {
		expect(routeKey(key('ArrowRight'), ctx('control', 'map', { activates: true }))).toBe('map');
		expect(routeKey(key('ArrowRight'), ctx('control', 'topbar', { activates: true }))).toBe('map');
		expect(routeKey(key('ArrowRight'), ctx('control', 'panel', { activates: true }))).toBe('native');
	});

	it('slider berfokus: panah dan tombol halaman milik slider, perbesar dan Alt+panah milik peta', () => {
		const c = ctx('range', 'map');
		for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']) expect(routeKey(key(k), c)).toBe('slider');
		expect(routeKey(key('+'), c)).toBe('map');
		expect(routeKey(key('ArrowLeft', { alt: true }), c)).toBe('map');
		expect(routeKey(key(' '), c)).toBe('slider');
	});

	it('timeline berfokus: kiri/kanan/Home/Escape milik timeline, atas/bawah tetap menggulung panel', () => {
		const c = ctx('timeline', 'panel');
		expect(routeKey(key('ArrowLeft'), c)).toBe('timeline');
		expect(routeKey(key('ArrowRight', { shift: true }), c)).toBe('timeline');
		expect(routeKey(key('Home'), c)).toBe('timeline');
		expect(routeKey(key('Escape'), c)).toBe('timeline');
		expect(routeKey(key('ArrowUp'), c)).toBe('native');
		expect(routeKey(key('-'), c)).toBe('map');
		expect(routeKey(key('ArrowUp', { alt: true }), c)).toBe('map');
	});

	it('widget yang memakai panah sendiri (tab, radio) tidak diganggu', () => {
		const c = ctx('widget', 'map', { activates: true });
		expect(routeKey(key('ArrowRight'), c)).toBe('native');
		expect(routeKey(key('Home'), c)).toBe('native');
		expect(routeKey(key(' '), c)).toBe('native');
		expect(routeKey(key('+'), c)).toBe('map');
	});

	it('selama mengetik atau di dalam popover/dialog tidak ada yang diambil', () => {
		for (const focus of ['typing', 'overlay'] as const) {
			for (const k of ['ArrowLeft', '+', '-', ' ', '[', ']', ',', '.', 'n', 'N', 'l', '?', 'Home', 'Escape']) {
				expect(routeKey(key(k), ctx(focus, 'map'))).toBe('native');
				expect(routeKey(key(k, { alt: true }), ctx(focus, 'map'))).toBe('native');
			}
		}
	});

	it('Ctrl atau Meta menjadikannya pintasan peramban; tombol yang sudah ditangani dibiarkan', () => {
		for (const k of ['ArrowLeft', '+', '-', ' ', 'l', 'n', '?', '[']) {
			expect(routeKey(key(k, { ctrl: true }), ctx('none', 'map'))).toBe('native');
			expect(routeKey(key(k, { meta: true }), ctx('none', 'map'))).toBe('native');
			expect(routeKey(key(k, { defaultPrevented: true }), ctx('none', 'map'))).toBe('native');
			expect(routeKey(key(k, { composing: true }), ctx('none', 'map'))).toBe('native');
		}
		// Alt hanya berarti bersama panah dan perbesar/perkecil
		expect(routeKey(key('Home', { alt: true }), ctx('none', 'map'))).toBe('native');
		expect(routeKey(key('n', { alt: true }), ctx('none', 'map'))).toBe('native');
	});

	it('tombol pemutaran berlaku di mana pun di luar kolom teks; Spasi tetap milik tombol yang berfokus', () => {
		for (const k of ['[', ']', ',', '.', 'n', 'N', 'l', 'L']) {
			expect(routeKey(key(k), ctx('none', 'panel'))).toBe('slider');
			expect(routeKey(key(k), ctx('control', 'topbar', { activates: true }))).toBe('slider');
		}
		expect(routeKey(key(' '), ctx('none', null))).toBe('slider');
		expect(routeKey(key(' '), ctx('timeline', 'panel'))).toBe('slider');
		expect(routeKey(key(' '), ctx('control', 'map', { activates: true }))).toBe('native');
	});

	it('tanpa peta terpasang tidak ada tombol yang dirutekan ke peta', () => {
		const off = { mapActive: false };
		expect(routeKey(key('ArrowLeft'), ctx('none', null, off))).toBe('native');
		expect(routeKey(key('+'), ctx('none', null, off))).toBe('native');
		expect(routeKey(key('ArrowLeft', { alt: true }), ctx('none', null, off))).toBe('native');
		expect(routeKey(key('Home'), ctx('none', null, off))).toBe('native');
		expect(routeKey(key(' '), ctx('none', null, off))).toBe('slider');
	});

	it('karakter lain menjadi pintasan aplikasi; tombol bernama lain dibiarkan', () => {
		expect(routeKey(key('?', { shift: true }), ctx('none', 'map'))).toBe('global');
		expect(routeKey(key('g'), ctx('control', 'panel', { activates: true }))).toBe('global');
		expect(routeKey(key('Tab'), ctx('none', 'map'))).toBe('native');
		expect(routeKey(key('Enter'), ctx('control', 'map', { activates: true }))).toBe('native');
		expect(routeKey(key('F5'), ctx('none', 'map'))).toBe('native');
		expect(routeKey(key('Escape'), ctx('none', 'map'))).toBe('native');
	});
});

describe('papan ketik: membaca elemen yang berfokus', () => {
	it('wilayah dari struktur halaman dan dari penanda data-keyzone', () => {
		expect(zoneOf(el('canvas', { parent: el('div', { parent: mapcol }) }))).toBe('map');
		expect(zoneOf(el('p', { parent: side }))).toBe('panel');
		expect(zoneOf(el('button', { parent: topbar }))).toBe('topbar');
		expect(zoneOf(el('a', { parent: el('footer', { parent: body }) }))).toBe('other');
		expect(zoneOf(el('div', { parent: el('div', { attrs: { 'data-keyzone': 'panel' }, parent: mapcol }) }))).toBe('panel');
		expect(zoneOf(null)).toBe('other');
	});

	it('kolom teks dikenali, tombol dan slider tidak', () => {
		expect(isTypingTarget(el('textarea'))).toBe(true);
		expect(isTypingTarget(el('select'))).toBe(true);
		expect(isTypingTarget(el('input'))).toBe(true);
		expect(isTypingTarget(el('input', { attrs: { type: 'search' } }))).toBe(true);
		expect(isTypingTarget(el('div', { editable: true }))).toBe(true);
		expect(isTypingTarget(el('div', { attrs: { contenteditable: '' } }))).toBe(true);
		expect(isTypingTarget(el('input', { attrs: { type: 'range' } }))).toBe(false);
		expect(isTypingTarget(el('input', { attrs: { type: 'checkbox' } }))).toBe(false);
		expect(isTypingTarget(el('button'))).toBe(false);
		expect(isTypingTarget(body)).toBe(false);
		expect(isTypingTarget(null)).toBe(false);
	});

	it('jenis fokus', () => {
		expect(describeTarget(null)).toEqual({ focus: 'none', zone: null, activates: false });
		expect(describeTarget(body).focus).toBe('none');
		expect(describeTarget(el('textarea', { parent: el('div', { id: 'chat', parent: body }) })).focus).toBe('typing');
		expect(describeTarget(el('input', { attrs: { type: 'range' }, parent: mapcol }))).toEqual({ focus: 'range', zone: 'map', activates: false });
		expect(describeTarget(el('button', { parent: mapcol }))).toEqual({ focus: 'control', zone: 'map', activates: true });
		expect(describeTarget(el('input', { attrs: { type: 'checkbox' }, parent: mapcol })).activates).toBe(true);
		expect(describeTarget(el('div', { classes: ['lanes'], attrs: { tabindex: '0' }, parent: side }))).toEqual({ focus: 'timeline', zone: 'panel', activates: false });
		expect(describeTarget(el('div', { classes: ['host'], attrs: { tabindex: '0' }, parent: body })).focus).toBe('timeline');
		expect(describeTarget(el('div', { attrs: { 'data-keys': 'timeline', tabindex: '0' }, parent: side })).focus).toBe('timeline');
		expect(describeTarget(el('button', { attrs: { role: 'tab' }, parent: side }))).toEqual({ focus: 'widget', zone: 'panel', activates: true });
		expect(describeTarget(el('input', { attrs: { type: 'radio' }, parent: mapcol })).focus).toBe('widget');
	});

	it('popover, dialog, laci percakapan, dan data-keys="native" menutup semua pintasan', () => {
		expect(describeTarget(el('button', { parent: el('div', { attrs: { popover: '' }, parent: topbar }) })).focus).toBe('overlay');
		expect(describeTarget(el('button', { parent: el('dialog', { attrs: { open: '' }, parent: body }) })).focus).toBe('overlay');
		expect(describeTarget(el('button', { parent: el('div', { attrs: { 'aria-modal': 'true' }, parent: body }) })).focus).toBe('overlay');
		expect(describeTarget(el('button', { parent: el('aside', { id: 'chat', parent: body }) })).focus).toBe('overlay');
		expect(describeTarget(el('div', { attrs: { tabindex: '0' }, parent: el('div', { attrs: { 'data-keys': 'native' }, parent: mapcol }) })).focus).toBe('overlay');
		expect(describeTarget(el('button', { parent: el('dialog', { parent: body }) })).focus).toBe('control');
	});

	it('tanpa fokus, wilayah diambil dari interaksi terakhir', () => {
		setMapKeysActive(true);
		noteInteraction('panel');
		expect(keyContext(body)).toEqual({ focus: 'none', zone: 'panel', activates: false, mapActive: true });
		expect(routeKey(key('ArrowDown'), keyContext(body))).toBe('native');
		noteInteraction('map');
		expect(routeKey(key('ArrowDown'), keyContext(null))).toBe('map');
		// elemen yang berfokus menentukan wilayahnya sendiri
		expect(keyContext(el('button', { parent: side })).zone).toBe('panel');
		setMapKeysActive(false);
		expect(routeKey(key('ArrowDown'), keyContext(null))).toBe('native');
		noteInteraction(null);
	});

	it('membuka panel bantuan, laci, atau tombol di kaki halaman tidak mengubah pemilik panah', () => {
		const on = new Map<string, (e: unknown) => void>();
		const win = { addEventListener: (t: string, fn: (e: unknown) => void) => on.set(t, fn), removeEventListener: (t: string) => on.delete(t) };
		const undo = installKeyRouter(win as unknown as Window);
		const zone = () => keyContext(body).zone;
		noteInteraction(null);
		on.get('pointerdown')!({ target: el('canvas', { parent: mapcol }) });
		expect(zone()).toBe('map');
		on.get('pointerdown')!({ target: el('button', { parent: el('footer', { parent: body }) }) });
		on.get('focusin')!({ target: el('button', { parent: el('dialog', { attrs: { open: '' }, parent: body }) }) });
		on.get('focusin')!({ target: el('textarea', { parent: el('aside', { id: 'chat', parent: body }) }) });
		on.get('focusin')!({ target: el('button', { parent: el('div', { attrs: { popover: '' }, parent: side }) }) });
		expect(zone()).toBe('map');
		on.get('focusin')!({ target: el('button', { parent: side }) });
		expect(zone()).toBe('panel');
		undo();
		expect(on.size).toBe(0);
		noteInteraction(null);
	});
});

describe('papan ketik: daftar pintasan', () => {
	const undo: Array<() => void> = [];
	afterEach(() => {
		for (const fn of undo.splice(0)) fn();
	});

	it('mencocokkan tombol: karakter tanpa melihat Shift, tombol bernama dengan Shift, Alt selalu', () => {
		expect(matchesKey('?', key('?', { shift: true }))).toBe(true);
		expect(matchesKey('n', key('N', { shift: true }))).toBe(true);
		expect(matchesKey('Plus', key('+', { shift: true }))).toBe(true);
		expect(matchesKey('+', key('+'))).toBe(true);
		expect(matchesKey('Minus', key('-'))).toBe(true);
		expect(matchesKey('Space', key(' '))).toBe(true);
		expect(matchesKey('ArrowLeft', key('ArrowLeft'))).toBe(true);
		expect(matchesKey('Left', key('ArrowLeft'))).toBe(true);
		expect(matchesKey('ArrowLeft', key('ArrowLeft', { shift: true }))).toBe(false);
		expect(matchesKey('Shift+ArrowLeft', key('ArrowLeft', { shift: true }))).toBe(true);
		expect(matchesKey('ArrowLeft', key('ArrowLeft', { alt: true }))).toBe(false);
		expect(matchesKey('Alt+ArrowLeft', key('ArrowLeft', { alt: true }))).toBe(true);
		expect(matchesKey('Alt+Plus', key('+', { alt: true, shift: true }))).toBe(true);
		expect(matchesKey('Esc', key('Escape'))).toBe(true);
	});

	it('tulisan tombol untuk panel bantuan', () => {
		expect(keyCaps('Alt+ArrowLeft')).toEqual(['Alt', '←']);
		expect(keyCaps('Shift+ArrowRight')).toEqual(['Shift', '→']);
		expect(keyCaps('Space')).toEqual(['Spasi']);
		expect(keyCaps('n')).toEqual(['N']);
		expect(keyCaps('Plus')).toEqual(['+']);
		expect(keyCaps('?')).toEqual(['?']);
		expect(keyCaps('Home')).toEqual(['Home']);
	});

	it('pintasan dijalankan hanya oleh pemiliknya, dan dicabut saat dilepas', () => {
		const ran: string[] = [];
		undo.push(
			registerShortcuts([
				{ id: 'waktu.putar', keys: 'Space', label: 'Putar atau jeda', group: 'waktu', run: () => ran.push('putar') },
				{ id: 'peta.reset', keys: 'Home', label: 'Kembalikan tampilan peta', group: 'peta', run: () => ran.push('reset') },
				{ id: 'peta.geser', keys: ['ArrowLeft', 'ArrowRight'], label: 'Geser peta', group: 'peta' },
				{ id: 'umum.bantuan', keys: '?', label: 'Bantuan', group: 'umum', run: () => ran.push('bantuan'), when: () => ran.length < 9 }
			])
		);
		expect(findShortcut(key(' '), 'slider')?.id).toBe('waktu.putar');
		expect(findShortcut(key(' '), 'map')).toBeNull();
		expect(findShortcut(key(' '), 'native')).toBeNull();
		expect(findShortcut(key('Home'), 'map')?.id).toBe('peta.reset');
		expect(findShortcut(key('Home'), 'timeline')).toBeNull();
		// entri tanpa `run` hanya untuk panel bantuan
		expect(findShortcut(key('ArrowLeft'), 'map')).toBeNull();
		expect(findShortcut(key('?', { shift: true }), 'global')?.id).toBe('umum.bantuan');

		const groups = shortcutGroups();
		expect(groups.map((g) => g.group)).toEqual(['peta', 'waktu', 'umum']);
		expect(groups[0].items.map((s) => s.id)).toEqual(['peta.reset', 'peta.geser']);

		for (const fn of undo.splice(0)) fn();
		expect(shortcutGroups()).toEqual([]);
		expect(findShortcut(key(' '), 'slider')).toBeNull();
	});

	it('id yang sama mengganti entri lama; pencabutan entri lama tidak menghapus penggantinya', () => {
		const first = registerShortcut({ id: 'waktu.sekarang', keys: 'n', label: 'lama', group: 'waktu', run: () => {} });
		undo.push(registerShortcut({ id: 'waktu.sekarang', keys: 'n', label: 'Kembali ke sekarang', group: 'waktu', run: () => {}, order: 2 }));
		undo.push(registerShortcut({ id: 'waktu.ulang', keys: 'l', label: 'Ulangi terus', group: 'waktu', run: () => {}, order: 1 }));
		first();
		const items = shortcutGroups()[0].items;
		expect(items.map((s) => s.label)).toEqual(['Ulangi terus', 'Kembali ke sekarang']);
		expect(findShortcut(key('N', { shift: true }), 'slider')?.label).toBe('Kembali ke sekarang');
	});

	it('`when` menonaktifkan pintasan tanpa mencabutnya', () => {
		let enabled = false;
		undo.push(registerShortcut({ id: 'waktu.maju', keys: '.', label: 'Maju satu jam', group: 'waktu', run: () => {}, when: () => enabled }));
		expect(findShortcut(key('.'), 'slider')).toBeNull();
		enabled = true;
		expect(findShortcut(key('.'), 'slider')?.id).toBe('waktu.maju');
	});
});
