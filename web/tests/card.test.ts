import { describe, expect, it } from 'vitest';
import type { Alert, Bit, ForecastData, N } from '../src/lib/api/types';
import {
	alertsAt,
	amountText,
	blockIndexNow,
	blockIndexOfStamp,
	blockStamp,
	blockViews,
	bmkgDiffers,
	bmkgOutlook,
	bmkgPhrase,
	capLabels,
	clockInDay,
	clockRange,
	currentHeadline,
	dailyRainCategory,
	hourOfReport,
	peakBlock,
	peakHour,
	relativeDay
} from '../src/lib/util/card';
import { pointInRings } from '../src/lib/util/geo';

const H = 3600;
const WIB = 25200;
const DAY = 1797872400; // Sel, 22 Des 2026 00.00 WIB

function forecast(probs: N[], bmkg: Bit[] = [], desc: (string | null)[] = []): Pick<ForecastData, 'blocks_3h' | 'hourly'> {
	const hours = Array.from({ length: probs.length * 3 }, (_, i) => DAY + (i + 1) * H);
	const none = hours.map(() => null);
	return {
		blocks_3h: {
			times: probs.map((_, j) => DAY + j * 3 * H),
			rain_prob: probs,
			precip: probs.map(() => 1),
			confidence: probs.map(() => null),
			bmkg_rain: probs.map((_, j) => bmkg[j] ?? null),
			bmkg_desc: probs.map((_, j) => desc[j] ?? null)
		},
		hourly: {
			times: hours,
			t: hours.map((_, i) => 24 + (i % 3)),
			ws: hours.map((_, i) => i),
			wd: hours.map(() => 90),
			rh: none,
			precip: none,
			tcc: none,
			rain_prob: none,
			confidence: none,
			t_spread: none,
			n_models: hours.map(() => 6)
		}
	};
}

describe('kartu: blok 3 jam', () => {
	it('membuang blok yang sudah lewat dan meringkas jam di dalam tiap blok', () => {
		const b = blockViews(forecast([0.1, 0.2, 0.3]), DAY + 3 * H);
		expect(b.map((x) => x.prob)).toEqual([0.2, 0.3]);
		expect(b[0].t).toBeCloseTo(25);
		expect(b[0].ws).toBe(5); // jam bercap 04, 05, 06
	});

	it('cap jam di batas blok termasuk blok yang berakhir di sana, dan cap pilihan tetap di bloknya', () => {
		const b = blockViews(forecast([0.1, 0.2, 0.3]), DAY);
		expect(blockIndexOfStamp(b, DAY + 3 * H)).toBe(0);
		expect(blockIndexNow(b, DAY + 3 * H)).toBe(1);
		b.forEach((x, i) => expect(blockIndexOfStamp(b, blockStamp(x.from))).toBe(i));
	});

	it('puncak adalah blok yang disebut kalimat server; blok berikut yang sama tinggi disebut terpisah', () => {
		const b = blockViews(forecast([0.1, 0.64, 0.64, 0.3, 0.64]), DAY);
		expect(peakBlock(b, DAY, DAY + 15 * H)).toMatchObject({ from: DAY + 3 * H, to: DAY + 6 * H, until: DAY + 9 * H });
		const single = blockViews(forecast([0.1, 0.5, 0.64, 0.3]), DAY);
		expect(peakBlock(single, DAY, DAY + 12 * H)).toMatchObject({ from: DAY + 6 * H, to: DAY + 9 * H, until: DAY + 9 * H });
		expect(peakBlock(b, DAY + 86400, DAY + 2 * 86400)).toBeNull();
		expect(clockRange(DAY + 21 * H, DAY + 24 * H, WIB)).toBe('21.00–24.00');
	});

	it('jam terakhir sebuah hari ditulis 24.00', () => {
		expect(clockInDay(DAY + 86400, DAY + 86400, WIB)).toBe('24.00');
		expect(clockInDay(DAY + 86400, DAY + 2 * 86400, WIB)).toBe('00.00');
		expect(clockInDay(DAY + 15 * H, DAY + 86400, WIB)).toBe('15.00');
	});

	it('jam tertinggi dan jam pembanding laporan stasiun', () => {
		const times = [DAY + H, DAY + 2 * H, DAY + 3 * H];
		expect(peakHour(times, [3, null, 5], DAY, DAY + 3 * H)).toEqual({ t: DAY + 3 * H, v: 5, i: 2 });
		expect(hourOfReport(times, DAY + 1.5 * H)).toBe(1);
		expect(hourOfReport(times, DAY + 2 * H)).toBe(1);
		// jam laporan sudah tidak ada di deret: jangan dibandingkan dengan jam lain
		expect(hourOfReport(times, DAY - H)).toBe(-1);
		expect(hourOfReport(times, DAY + 4 * H)).toBe(-1);
	});
});

describe('kartu: BMKG dan gabungan', () => {
	const whole = (probs: N[], bmkg: Bit[], desc: string[] = []) => bmkgOutlook(blockViews(forecast(probs, bmkg, desc), DAY), DAY, DAY + 86400);

	it('hari penuh tanpa sebutan hujan berbeda dari peluang harian yang tinggi', () => {
		const o = whole(Array(8).fill(0.5), Array(8).fill(0), Array(8).fill('Berawan'))!;
		expect(o).toMatchObject({ state: 'dry', complete: true });
		expect(bmkgPhrase(o, WIB, 'WIB')).toBe('tidak menyebut hujan (berawan)');
		expect(bmkgDiffers(o, 0.9, true)).toBe(true);
		expect(bmkgDiffers(o, 0.5, true)).toBe(false);
	});

	it('hari yang tinggal sebagian tidak dibandingkan dengan peluang sehari penuh', () => {
		const o = whole(Array(8).fill(0.4), Array(8).fill(0))!;
		expect(bmkgDiffers(o, 0.96, false)).toBe(false);
	});

	it('blok hujan berurutan digabung; BMKG hujan berbeda dari gabungan yang rendah', () => {
		const o = whole(Array(8).fill(0.02), [0, 0, 0, 0, 1, 1, 0, 0], Array(8).fill('Hujan Ringan'))!;
		expect(bmkgPhrase(o, WIB, 'WIB')).toBe('hujan pukul 12.00–18.00 WIB (hujan ringan)');
		expect(bmkgDiffers(o, 0.1, true)).toBe(true);
	});

	it('tanpa entri BMKG tidak ada bacaan', () => {
		expect(whole(Array(8).fill(0.5), [])).toBeNull();
	});
});

describe('kartu: takaran dan hari', () => {
	it('takaran tidak mengarang angka', () => {
		expect([null, 0, 0.4, 34.3].map(amountText)).toEqual([null, '0 mm', '< 1 mm', '≈ 34 mm']);
		expect([null, 0.2, 5, 34, 80].map(dailyRainCategory)).toEqual([null, null, 'hujan ringan', 'hujan sedang', 'hujan lebat']);
	});

	it('hari relatif terhadap jam perangkat', () => {
		const day = { from: DAY, to: DAY + 86400 } as ForecastData['daily'][number];
		expect(relativeDay(day, DAY)).toBe('hari ini');
		expect(relativeDay(day, DAY - 1)).toBe('besok');
		expect(relativeDay(day, DAY + 86400)).toBeNull();
	});
});

describe('kartu: kata hari pada kalimat kesimpulan', () => {
	const written = DAY + 23 * H + 600; // Sel 23.10
	const besok = 'Besok di Keputih hampir pasti hujan (96%).';
	const read = (nowS: number, text = besok, from = DAY + 86400) => currentHeadline(text, from, written, nowS, WIB);

	it('mengikuti jam perangkat setelah tengah malam', () => {
		expect(read(written + 1800)).toBe(besok);
		expect(read(DAY + 86400 + 300)).toBe('Hari ini di Keputih hampir pasti hujan (96%).');
		expect(read(DAY + 2 * 86400 + 300)).toBe('Rab, 23 Des di Keputih hampir pasti hujan (96%).');
		expect(read(DAY + 86400 + 300, 'Lusa di Keputih bisa hujan.', DAY + 2 * 86400)).toBe('Besok di Keputih bisa hujan.');
	});

	it('kalimat tanpa kata hari tidak disentuh', () => {
		expect(read(DAY + 86400 + 300, 'Data prakiraan belum cukup.')).toBe('Data prakiraan belum cukup.');
	});
});

describe('kartu: peringatan dini', () => {
	const ring = [
		[112, -8],
		[113, -8],
		[113, -7],
		[112, -7]
	];
	const alert = (id: string, polygons: number[][][], expires: number | null = null): Alert => ({
		id,
		event: 'Hujan Lebat',
		headline: '',
		description: null,
		severity: 'Moderate',
		urgency: 'Unknown',
		onset: null,
		expires,
		areas: [],
		polygons,
		source_url: null
	});

	it('titik di dalam cincin', () => {
		expect(pointInRings([ring], -7.5, 112.5)).toBe(true);
		expect(pointInRings([ring], -6.5, 112.5)).toBe(false);
		expect(pointInRings([], -7.5, 112.5)).toBe(false);
	});

	it('memisahkan yang mencakup, yang di tempat lain, yang tak terpetakan, dan membuang yang berakhir', () => {
		const list = [alert('a', [ring]), alert('b', [ring.map(([x, y]) => [x + 3, y])]), alert('c', []), alert('d', [ring], DAY)];
		const at = alertsAt(list, -7.5, 112.5, DAY);
		expect(at.covering.map((a) => a.id)).toEqual(['a']);
		expect(at.unmapped.map((a) => a.id)).toEqual(['c']);
		expect(at.elsewhere).toBe(1);
		expect(capLabels(list[0])).toEqual({ severity: 'sedang', urgency: null });
	});
});
