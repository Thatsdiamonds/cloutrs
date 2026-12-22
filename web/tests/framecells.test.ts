import { describe, expect, it } from 'vitest';
import { frameCells, type TimeFrame } from '../src/lib/util/axis';

const H = 3600;

describe('blok 3 jam di jendela waktu', () => {
	const frame = { min: 2 * H, max: 26 * H, span: 24 * H } as TimeFrame;
	const starts = Array.from({ length: 10 }, (_, j) => (j - 1) * 3 * H);

	it('blok di tepi dipotong ke bagian yang terlihat; yang di luar tidak ikut', () => {
		const cells = frameCells(frame, starts, 3 * H);
		expect(cells.map((c) => c.j)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(cells[0].left).toBeCloseTo(0, 6);
		expect(cells[0].width).toBeCloseTo(100 / 24, 6);
		expect(cells[1].width).toBeCloseTo(300 / 24, 6);
		const last = cells[cells.length - 1];
		expect(last.left + last.width).toBeCloseTo(100, 6);
		expect(last.width).toBeCloseTo(200 / 24, 6);
	});
});
