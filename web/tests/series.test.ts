import { describe, expect, it } from 'vitest';
import { tickDigits } from '../src/lib/util/axis';
import { BLOCK_S, blockIndexOf, blockMeans, cloudClass, countPresent, modelSpread, rainMmClass, rainVotes, shortLabel, thinRanges, windStep } from '../src/lib/util/series';

const H = 3600;

describe('sebaran dan dukungan model', () => {
	it('satu model bukan sebaran', () => {
		expect(modelSpread([[1, 5, null], [3, null, null]], 3)).toEqual({ lo: [1, null, null], hi: [3, null, null] });
	});

	it('menghitung model yang punya nilai', () => {
		expect(countPresent([[1, null], [0, null], [2, 4]], 2)).toEqual([3, 1]);
	});

	it('rentang tipis menutup jam sebelum capnya dan tidak memuat jam tanpa data', () => {
		const times = [H, 2 * H, 3 * H, 4 * H, 5 * H];
		expect(thinRanges(times, [6, 4, 3, 6, 0], 6)).toEqual([{ from: H, to: 3 * H, n: 3 }]);
		expect(thinRanges(times, [6, 6, 6, 6, 0], 6)).toEqual([]);
	});
});

describe('blok 3 jam', () => {
	const starts = [0, BLOCK_S];

	it('cap jam menandai akhir jamnya', () => {
		expect(blockIndexOf(starts, 0, BLOCK_S)).toBe(-1);
		expect(blockIndexOf(starts, BLOCK_S, BLOCK_S)).toBe(0);
		expect(blockIndexOf(starts, BLOCK_S + H, BLOCK_S)).toBe(1);
		expect(blockIndexOf(starts, 2 * BLOCK_S + H, BLOCK_S)).toBe(-1);
	});

	it('rata-rata blok melewati nilai yang hilang', () => {
		const times = [1, 2, 3, 4, 5].map((h) => h * H);
		expect(blockMeans(times, [10, null, 20, null, null], starts, BLOCK_S)).toEqual([15, null]);
	});

	it('suara hujan memakai tanda payload, lalu ambang takaran', () => {
		const rows = [
			{ precip: [0.1, null], rain: [1, null] as const },
			{ precip: [0.6, 0.2], rain: [null, null] as const }
		];
		expect(rainVotes(rows, 2, 0.5)).toEqual([
			{ yes: 2, of: 2 },
			{ yes: 0, of: 1 }
		]);
	});
});

describe('kelas dan nama', () => {
	it('kering dan hujan dipisahkan ambang, melewati kelas 1', () => {
		expect([null, 0.4, 0.5, 20].map((v) => rainMmClass(v, 0.5))).toEqual([-1, 0, 2, 6]);
	});

	it('awan dan angin pada batas kelas', () => {
		expect([null, 0, 20, 100].map(cloudClass)).toEqual([-1, 0, 1, 4]);
		expect([null, 1.9, 2, 8, 16].map(windStep)).toEqual(['light', 'calm', 'light', 'fresh', 'strong']);
	});

	it('sumber tak dikenal memakai label payload', () => {
		expect(shortLabel('ecmwf_ifs', 'model', 'ECMWF IFS 9 km')).toBe('IFS');
		expect(shortLabel('baru', 'model', 'Model Baru')).toBe('Model Baru');
	});
});

describe('angka sumbu', () => {
	it('desimal mengikuti langkah sumbu, sama untuk semua angka', () => {
		expect(tickDigits([0, 5, 10])).toBe(0);
		expect(tickDigits([0, 0.5, 1])).toBe(1);
		expect(tickDigits([0.75, 1, 1.25])).toBe(2);
		expect(tickDigits([])).toBe(0);
	});
});
