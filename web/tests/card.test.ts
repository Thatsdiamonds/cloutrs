import { describe, expect, it } from 'vitest';
import type { Alert, Bit, ForecastData, N, SourceHealth } from '../src/lib/api/types';
import {
	alertFeed,
	alertLines,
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
	comparedChance,
	currentHeadline,
	dailyRainCategory,
	hourOfReport,
	isPartialDay,
	peakBlock,
	peakHour,
	rainPeakNote,
	relativeDay,
	tempRange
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

	it('"paling mungkin hujan" hanya bila harinya tidak disebut kemungkinan besar tidak hujan', () => {
		const b = blockViews(forecast([0.02, 0.02, 0.02, 0.02, 0.02, 0.5, 0.02, 0.02]), DAY);
		const at = (rain_prob: N) => rainPeakNote(b, { from: DAY, to: DAY + 86400, rain_prob }, false, WIB);
		expect(at(0.17)).toEqual({ text: 'tiap blok paling tinggi 50%', peak: null });
		expect(at(0.194).peak).toBeNull();
		expect(at(0.195)).toMatchObject({ text: 'paling mungkin hujan 15.00–18.00', peak: { from: DAY + 15 * H } });
		const low = blockViews(forecast([0.1, 0.39]), DAY);
		expect(rainPeakNote(low, { from: DAY, to: DAY + 6 * H, rain_prob: 0.45 }, false, WIB)).toEqual({ text: 'tiap blok paling tinggi 39%', peak: null });
	});

	it('satu blok yang tersisa tidak disebut paling mungkin', () => {
		const b = blockViews(forecast([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.5, 0.6]), DAY + 21.5 * H);
		const day = { to: DAY + 86400, rain_prob: 0.6 };
		expect(rainPeakNote(b, { ...day, from: DAY + 21 * H }, false, WIB)).toEqual({ text: '', peak: null });
		// baris dibuat pukul 18.00–21.00: angkanya mencakup blok yang sudah lewat, jadi sisa bloknya disebut
		expect(rainPeakNote(b, { ...day, from: DAY + 18 * H }, true, WIB)).toEqual({ text: 'mulai sekarang 60%', peak: null });
		const two = blockViews(forecast([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.6, 0.6]), DAY + 18.5 * H);
		expect(rainPeakNote(two, { ...day, from: DAY + 15 * H }, true, WIB).text).toBe('mulai sekarang paling mungkin hujan 18.00–21.00 (sama tinggi s.d. 24.00)');
		expect(rainPeakNote([], { ...day, from: DAY }, false, WIB)).toEqual({ text: '', peak: null });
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

	it('sisa hari yang tercakup utuh dibandingkan dengan peluang sisa hari itu', () => {
		const at = (nowS: number) => bmkgOutlook(blockViews(forecast(Array(8).fill(0.3), Array(8).fill(0)), nowS), DAY + 18 * H, DAY + 86400)!;
		const o = at(DAY + 19.5 * H);
		expect(o).toMatchObject({ from: DAY + 18 * H, to: DAY + 86400, state: 'dry', complete: true });
		expect(bmkgDiffers(o, 0.75, true)).toBe(true);
	});

	it('angka yang disebut adalah angka yang dibandingkan', () => {
		const full = { from: DAY, to: DAY + 86400 };
		const dry = whole([0.1, 0.2, 0.8, 0.3, 0.1, 0.1, 0.1, 0.1], Array(8).fill(0))!;
		expect(comparedChance(dry, { ...full, rain_prob: 0.86 }, true)).toBe('86% sehari');
		expect(comparedChance(dry, { ...full, from: DAY + 18 * H, rain_prob: 0.75 }, true)).toBe('75% untuk sisa hari ini');
		expect(comparedChance(dry, { ...full, rain_prob: 0.86 }, false)).toBe('paling tinggi 80% per blok 3 jam');
	});

	it('peluang harian yang tidak tersedia tidak pernah tercetak sebagai tanda hubung', () => {
		const day = { from: DAY, to: DAY + 86400, rain_prob: null };
		const dry = whole([0.1, 0.2, 0.8, 0.3, 0.1, 0.1, 0.1, 0.1], Array(8).fill(0))!;
		expect(dry.complete).toBe(true);
		expect(bmkgDiffers(dry, null, true)).toBe(true);
		expect(comparedChance(dry, day, true)).toBe('paling tinggi 80% per blok 3 jam');
		const rain = whole(Array(8).fill(0.02), Array(8).fill(1))!;
		expect(bmkgDiffers(rain, null, true)).toBe(true);
		expect(comparedChance(rain, day, true)).toBe('paling tinggi 2% per blok 3 jam');
		expect(comparedChance(rain, { ...day, from: DAY + 18 * H }, true)).toBe('paling tinggi 2% per blok 3 jam');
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

	it('sisa hari ini: jam perangkat yang sedikit tertinggal tidak menjadikannya besok', () => {
		const rest = { from: DAY + 18 * H, to: DAY + 86400 };
		expect(isPartialDay(rest)).toBe(true);
		expect(isPartialDay({ from: DAY, to: DAY + 86400 })).toBe(false);
		expect(relativeDay(rest, DAY + 19.5 * H)).toBe('hari ini');
		expect(relativeDay(rest, DAY + 18 * H - 60)).toBe('hari ini');
		expect(relativeDay(rest, DAY - 1)).toBe('besok');
		expect(clockRange(rest.from, rest.to, WIB)).toBe('18.00–24.00');
	});

	it('suhu terendah dan tertinggi yang tercetak sama ditulis sekali', () => {
		expect(tempRange(24.6, 31.8)).toBe('25–32 °C');
		expect(tempRange(23.8, 24.3)).toBe('24 °C');
		expect(tempRange(null, null)).toBe('–');
	});
});

describe('kartu: kata hari pada kalimat kesimpulan', () => {
	const written = DAY + 23 * H + 600; // Sel 23.10
	const besok = 'Besok di Keputih kemungkinan besar hujan (86%).';
	const read = (nowS: number, text = besok, from = DAY + 86400) => currentHeadline(text, from, written, nowS, WIB);

	it('mengikuti jam perangkat setelah tengah malam', () => {
		expect(read(written + 1800)).toBe(besok);
		expect(read(DAY + 86400 + 300)).toBe('Hari ini di Keputih kemungkinan besar hujan (86%).');
		expect(read(DAY + 2 * 86400 + 300)).toBe('Rab, 23 Des di Keputih kemungkinan besar hujan (86%).');
		expect(read(DAY + 86400 + 300, 'Lusa di Keputih bisa hujan.', DAY + 2 * 86400)).toBe('Besok di Keputih bisa hujan.');
	});

	it('"Sisa hari ini" pada salinan lama menjadi tanggalnya setelah tengah malam', () => {
		const rest = 'Sisa hari ini di Keputih bisa hujan, bisa tidak (40%).';
		const at = DAY + 19.5 * H;
		expect(currentHeadline(rest, DAY + 18 * H, at, at + 600, WIB)).toBe(rest);
		expect(currentHeadline(rest, DAY + 18 * H, at, DAY + 86400 + 300, WIB)).toBe('Sel, 22 Des di Keputih bisa hujan, bisa tidak (40%).');
	});

	it('pembuka "belum tersedia" tentang hari yang sudah lewat dibuang', () => {
		const both = `Peluang hujan untuk sisa hari ini di Keputih belum tersedia. ${besok}`;
		expect(read(written + 60, both)).toBe(both);
		expect(read(DAY + 86400 + 300, both)).toBe('Hari ini di Keputih kemungkinan besar hujan (86%).');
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

	const src = (state: SourceHealth['state'], last_success_at: number | null, id = 'bmkg_alerts') => ({ id, state, last_success_at });

	it('umpan yang hilang, tidak ok, atau payload tertinggal dihitung belum dicek', () => {
		expect(alertFeed([src('ok', DAY)], true)).toEqual({ checked: true, since: DAY });
		expect(alertFeed([src('ok', DAY)], false)).toEqual({ checked: false, since: DAY });
		expect(alertFeed([src('stale', DAY)], true)).toEqual({ checked: false, since: DAY });
		expect(alertFeed([src('error', null)], true)).toEqual({ checked: false, since: null });
		expect(alertFeed([src('ok', DAY, 'bmkg')], true)).toEqual({ checked: false, since: null });
		expect(alertFeed([], true)).toEqual({ checked: false, since: null });
	});

	it('"tidak ada peringatan di sini" hanya bila umpannya tercek', () => {
		const ok = { checked: true, since: DAY };
		const bad = { checked: false, since: DAY };
		const empty = { covering: [], unmapped: [], elsewhere: 0 };
		const away = { ...empty, elsewhere: 2 };
		const base = { loaded: true, failed: false };
		expect(alertLines({ ...base, feed: ok, here: away })).toEqual({ feed: null, area: 'elsewhere' });
		expect(alertLines({ ...base, feed: bad, here: away })).toEqual({ feed: 'unchecked', area: null });
		expect(alertLines({ ...base, feed: bad, here: empty })).toEqual({ feed: 'unchecked', area: null });
		expect(alertLines({ ...base, feed: ok, here: empty })).toEqual({ feed: null, area: null });
		expect(alertLines({ ...base, feed: ok, here: { ...away, unmapped: [alert('c', [])] } })).toEqual({ feed: null, area: 'unmapped' });
		expect(alertLines({ ...base, feed: bad, here: { ...away, covering: [alert('a', [ring])] } })).toEqual({ feed: 'unchecked', area: null });
		expect(alertLines({ loaded: false, failed: true, feed: { checked: false, since: null }, here: empty })).toEqual({ feed: 'unloaded', area: null });
		expect(alertLines({ loaded: false, failed: false, feed: { checked: false, since: null }, here: empty })).toEqual({ feed: null, area: null });
	});
});
