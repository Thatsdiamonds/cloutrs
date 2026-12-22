import { describe, expect, it } from 'vitest';
import { relativeHours, sliderAxis, stripRuns } from '../src/lib/util/slideraxis';

const WIB = 25200;
/** 22 Des 2026 00.00 WIB */
const MIDNIGHT = Date.UTC(2026, 11, 21, 17) / 1000;
const hours = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => MIDNIGHT + (from + i) * 3600);

describe('pita slider', () => {
	it('peluang hujan menempati selang yang berakhir di cap jamnya', () => {
		// blok 15.00–18.00 = cap 16, 17, 18
		const runs = stripRuns([1, 4, 4, 4, 2], 0, 4, 'ending');
		expect(runs).toEqual([
			{ at: 0, width: 75, cls: 4 },
			{ at: 75, width: 25, cls: 2 }
		]);
	});
	it('nilai sesaat berpusat di cap jamnya dan menutup seluruh lebar', () => {
		const runs = stripRuns([1, 2, 3], 0, 2, 'instant');
		expect(runs).toEqual([
			{ at: 0, width: 25, cls: 1 },
			{ at: 25, width: 50, cls: 2 },
			{ at: 75, width: 25, cls: 3 }
		]);
	});
	it('rentang kosong tidak menghasilkan potongan; nilai yang hilang kelas 0', () => {
		expect(stripRuns([1], 0, 0, 'ending')).toEqual([]);
		expect(stripRuns([1, 0], 0, 1, 'ending')[0].cls).toBe(0);
	});
});

describe('sumbu slider', () => {
	it('memberi garis tiap 6 jam dan nama hari di tengah malam', () => {
		const a = sliderAxis(hours(10, 55), 0, 54, 6, WIB, 730);
		expect(a.ticks.filter((t) => t.day).map((t) => t.label)).toEqual(['Rabu', 'Kamis']);
		expect(a.ticks[0]).toMatchObject({ label: '12', day: false });
		expect(a.nowShift).toBe(0);
	});
	it('tulisan "sekarang" berpindah ke kiri bila nama hari tepat di kanannya', () => {
		// sekarang 23.00, tengah malam satu jam lagi
		expect(sliderAxis(hours(17, 55), 0, 54, 6, WIB, 730).nowShift).toBeLessThan(0);
	});
	it('tulisan "sekarang" menyusul nama hari bila garisnya memotong nama itu', () => {
		// sekarang 01.00
		expect(sliderAxis(hours(19, 55), 0, 54, 6, WIB, 730).nowShift).toBeGreaterThan(0);
	});
	it('label tidak bertumpuk pada rentang 72 jam yang sempit', () => {
		const n = 79;
		const w = 420;
		for (let start = 0; start < 24; start++) {
			const a = sliderAxis(hours(start, n), 0, n - 1, 6, WIB, w);
			const boxes = a.ticks.filter((t) => t.label).map((t) => [(t.at / 100) * w, (t.at / 100) * w + (t.day ? 44 : 20)]);
			if (a.nowShift !== null) boxes.push([(6 / (n - 1)) * w + a.nowShift, (6 / (n - 1)) * w + a.nowShift + 54]);
			boxes.sort((p, q) => p[0] - q[0]);
			for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThanOrEqual(boxes[i - 1][1]);
		}
	});
});

it('selisih jam ditulis dengan kata', () => {
	expect(relativeHours(7200, 7200)).toBe('sekarang');
	expect(relativeHours(0, 3 * 3600)).toBe('3 jam lalu');
	expect(relativeHours(22 * 3600, 0)).toBe('22 jam lagi');
});
