import { describe, expect, it } from 'vitest';
import { decodeUrlState, encodeUrlState, isUsableTime, mergeSearch } from '../src/lib/util/urlstate';

const NOW = 1_798_000_000;

describe('URL: membaca keadaan', () => {
	it('tanpa parameter: tidak ada lokasi, mengikuti sekarang', () => {
		expect(decodeUrlState('')).toEqual({ loc: null, compare: false, t: null, tap: null });
		expect(decodeUrlState('?fault=http500')).toEqual({ loc: null, compare: false, t: null, tap: null });
	});

	it('lokasi, waktu, dan tempat yang diklik', () => {
		expect(decodeUrlState('?loc=semarang&t=1798020000&tap=-7.1234,110.4321')).toEqual({ loc: 'semarang', compare: false, t: 1798020000, tap: { lat: -7.1234, lon: 110.4321 } });
		// perbandingan hanya terbuka bila tautannya menyebutkannya
		expect(decodeUrlState('?loc=semarang&cmp=1').compare).toBe(true);
		for (const v of ['0', '', 'true']) expect(decodeUrlState(`?loc=semarang&cmp=${v}`).compare).toBe(false);
		// koma yang di-escape sama saja
		expect(decodeUrlState('?tap=-7.1234%2C110.4321').tap).toEqual({ lat: -7.1234, lon: 110.4321 });
	});

	it('nilai yang tidak sah diabaikan', () => {
		expect(decodeUrlState('?loc=<script>').loc).toBeNull();
		expect(decodeUrlState('?loc=').loc).toBeNull();
		expect(decodeUrlState('?loc=a b').loc).toBeNull();
		expect(decodeUrlState('?t=besok').t).toBeNull();
		expect(decodeUrlState('?t=-5').t).toBeNull();
		expect(decodeUrlState('?t=1798020000.5').t).toBeNull();
		expect(decodeUrlState('?tap=abc').tap).toBeNull();
		expect(decodeUrlState('?tap=-7.1').tap).toBeNull();
		expect(decodeUrlState('?tap=-97.1,110').tap).toBeNull();
		expect(decodeUrlState('?tap=-7.1,190').tap).toBeNull();
		expect(decodeUrlState('?tap=-7.1,110,5').tap).toBeNull();
	});

	it('waktu dari tautan hanya dipakai di dalam jendela data', () => {
		expect(isUsableTime(NOW, NOW)).toBe(true);
		expect(isUsableTime(NOW - 24 * 3600, NOW)).toBe(true);
		expect(isUsableTime(NOW + 72 * 3600, NOW)).toBe(true);
		expect(isUsableTime(NOW - 26 * 3600, NOW)).toBe(false);
		expect(isUsableTime(NOW + 74 * 3600, NOW)).toBe(false);
		expect(isUsableTime(null, NOW)).toBe(false);
		expect(isUsableTime(Number.NaN, NOW)).toBe(false);
	});
});

describe('URL: menulis keadaan', () => {
	it('keadaan bawaan tidak menulis apa pun', () => {
		expect(encodeUrlState({ loc: null, compare: false, t: null, tap: null })).toEqual({ loc: null, cmp: null, t: null, tap: null });
		expect(mergeSearch('', encodeUrlState({ loc: null, compare: false, t: null, tap: null }))).toBe('');
	});

	it('lokasi dengan perbandingan terbuka, tertutup, waktu, dan tempat yang diklik', () => {
		expect(encodeUrlState({ loc: 'semarang', compare: true, t: null, tap: null })).toEqual({ loc: 'semarang', cmp: '1', t: null, tap: null });
		expect(encodeUrlState({ loc: 'semarang', compare: false, t: null, tap: null }).cmp).toBeNull();
		expect(encodeUrlState({ loc: 'semarang', compare: true, t: 1798020000.4, tap: { lat: -7.12345678, lon: 110.4 } })).toEqual({ loc: 'semarang', cmp: '1', t: '1798020000', tap: '-7.1235,110.4000' });
		// tempat yang diklik tidak bergantung pada perbandingan, tetapi hanya bermakna bersama lokasinya
		expect(encodeUrlState({ loc: 'semarang', compare: false, t: null, tap: { lat: -7, lon: 110 } }).tap).toBe('-7.0000,110.0000');
		expect(encodeUrlState({ loc: null, compare: true, t: null, tap: { lat: -7, lon: 110 } }).tap).toBeNull();
	});

	it('bolak-balik menghasilkan keadaan yang sama', () => {
		const states = [
			{ loc: 'banyuwangi', compare: true, t: 1798020000, tap: { lat: -8.2192, lon: 114.3691 } },
			{ loc: 'kulonprogo', compare: false, t: null, tap: null },
			{ loc: null, compare: false, t: 1798027200, tap: null }
		];
		for (const s of states) expect(decodeUrlState(mergeSearch('', encodeUrlState(s)))).toEqual(s);
	});

	it('parameter lain dipertahankan; pilihan baru menimpa ?loc= lama', () => {
		const next = mergeSearch('?fault=http500,slow&loc=semarang&only=compare', encodeUrlState({ loc: 'banyuwangi', compare: true, t: null, tap: null }));
		expect(next).toBe('?fault=http500,slow&loc=banyuwangi&only=compare&cmp=1');
		const cleared = mergeSearch('?loc=semarang&t=1798020000&tap=-7.1,110.4&fault=slow', encodeUrlState({ loc: null, compare: false, t: null, tap: null }));
		expect(cleared).toBe('?fault=slow');
		expect(mergeSearch('?loc=semarang', { loc: null })).toBe('');
		expect(mergeSearch('?loc=semarang', { tap: '-7.1000,110.4000' })).toBe('?loc=semarang&tap=-7.1000,110.4000');
	});
});
