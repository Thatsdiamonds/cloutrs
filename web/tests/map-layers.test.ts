import { describe, expect, it } from 'vitest';
import type { MapData, MapPoint } from '../src/lib/api/types';
import { coverageFeatures, hatchPixels, locationCoverage, parseHex, signedArea, tapDistance, unionRings } from '../src/lib/map/coverage';
import { pointViews, ringOf, skillText } from '../src/lib/map/points';
import { needsReveal, sameItems, separationZoom, SPREAD_PX, spreadOffsets } from '../src/lib/map/view';
import { distanceKm, pointInRing } from '../src/lib/util/geo';

const STATIONS = [
	{ icao: 'WARR', name: 'Juanda, Surabaya', lat: -7.3798, lon: 112.7869 },
	{ icao: 'WAHS', name: 'Ahmad Yani, Semarang', lat: -6.9727, lon: 110.375 },
	{ icao: 'WAHI', name: 'Yogyakarta International', lat: -7.9053, lon: 110.0573 },
	{ icao: 'WADY', name: 'Banyuwangi', lat: -8.3102, lon: 114.3401 }
];
const RADII = { observedKm: 25, derivedKm: 100 };

describe('lapisan jangkauan', () => {
	it('melebur lingkaran yang bertumpuk menjadi satu tepi', () => {
		expect(unionRings(STATIONS, 25)).toHaveLength(4);
		const big = unionRings(STATIONS, 100);
		expect(big).toHaveLength(2); // Semarang–Kulon Progo dan Surabaya–Banyuwangi masing-masing bertumpuk
		for (const ring of big) {
			expect(ring[0]).toEqual(ring[ring.length - 1]);
			expect(signedArea(ring)).toBeLessThan(0);
			for (const [lon, lat] of ring) {
				const near = Math.min(...STATIONS.map((s) => distanceKm(lat, lon, s.lat, s.lon)));
				expect(near).toBeCloseTo(100, 3);
			}
		}
	});

	it('wilayah tanpa verifikasi berlubang tepat di wilayah yang terjangkau', () => {
		const none = coverageFeatures(STATIONS, RADII).features[0];
		if (none.geometry.type !== 'MultiPolygon') throw new Error('harus poligon');
		const [world, ...holes] = none.geometry.coordinates[0];
		const unavailable = (lat: number, lon: number) => pointInRing(world, lat, lon) && !holes.some((h) => pointInRing(h, lat, lon));
		expect(unavailable(-6.7, 111.35)).toBe(true); // Rembang, 111 km dari stasiun terdekat
		expect(unavailable(-6.75, 111.04)).toBe(false); // Pati
		expect(unavailable(-7.3, 112.79)).toBe(false);
	});

	it('tanpa stasiun semuanya tidak tersedia', () => {
		const fc = coverageFeatures([], RADII);
		expect(fc.features[0].geometry.coordinates).toHaveLength(1);
		expect(fc.features[1].geometry.coordinates).toEqual([]);
		expect(fc.features[2].geometry.coordinates).toEqual([]);
	});

	it('ubin arsir berulang tanpa sambungan', () => {
		const n = 20;
		const px = hatchPixels(n, 1.6, [10, 20, 30], 1, '/');
		const alpha = (x: number, y: number) => px[(((y + n) % n) * n + ((x + n) % n)) * 4 + 3];
		for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) expect(alpha(x + 1, y - 1)).toBe(alpha(x, y));
		expect(px).toHaveLength(n * n * 4);
	});

	it('membaca warna heksadesimal saja', () => {
		expect(parseHex('#a8216b')).toEqual([168, 33, 107]);
		expect(parseHex('#fff')).toEqual([255, 255, 255]);
		expect(parseHex('rgb(1 2 3)')).toBeNull();
	});
});

describe('keterangan jangkauan lokasi', () => {
	it('memakai tingkat payload dan stasiun terdekatnya', () => {
		const loc = { coverage: 'none' as const, station: null, nearest_station: { icao: 'WAHS', name: 'Ahmad Yani, Semarang', distance_km: 110.8 } };
		expect(locationCoverage(loc, null)).toEqual({ tier: 'none', station: { name: 'Ahmad Yani, Semarang' }, km: 110.8 });
		const bare = { coverage: 'derived' as const, station: null, nearest_station: null };
		expect(locationCoverage(bare, { tier: 'observed', station: STATIONS[0], km: 5 })).toEqual({ tier: 'derived', station: { name: 'Juanda, Surabaya' }, km: 5 });
		expect(locationCoverage(null, null)).toBeNull();
	});

	it('jarak yang tertulis tidak bertentangan dengan tandanya', () => {
		expect(tapDistance(25.4, 25)).toEqual({ text: '25,4 km', beyond: true });
		expect(tapDistance(25.04, 25)).toEqual({ text: '25,0 km', beyond: false });
		expect(tapDistance(75.2, 25)).toEqual({ text: '75 km', beyond: true });
		expect(tapDistance(0.3, 25)).toEqual({ text: 'kurang dari 1 km', beyond: false });
	});
});

const point = (o: Partial<MapPoint> = {}): MapPoint => ({
	location_id: 'a',
	name: 'Kota A, Provinsi',
	lat: -7,
	lon: 112,
	verified: true,
	coverage: 'observed',
	skill: { t_mae: 0.83, rain_bss: -0.3, label: 'baik', by_var: { t: 'baik', rain: 'setara' } },
	rain_prob: [0.2, 0.6],
	precip: [0, 2],
	t: [26, 28],
	ws: [5, 10],
	wd: [350, 10],
	confidence: [0.4, 0.8],
	...o
});

describe('titik peta', () => {
	it('cincin mengikuti variabel dan netral bila tidak ada klaim', () => {
		expect(ringOf(point(), 'suhu')).toEqual({ tone: 'baik', label: 'baik' });
		expect(ringOf(point(), 'hujan')).toEqual({ tone: 'neutral', label: 'setara' });
		expect(ringOf(point(), 'angin')).toEqual({ tone: 'neutral', label: null });
		expect(ringOf(point({ coverage: 'derived' }), 'suhu').tone).toBe('neutral');
		expect(ringOf(point({ skill: { t_mae: 0.8, rain_bss: null, label: 'baik', by_var: null } }), 'suhu').tone).toBe('neutral');
		expect(skillText(point({ coverage: 'none' }), 'suhu')).toBe('rekam jejak tidak tersedia');
	});

	it('nilai berubah berangsur di antara dua jam, arah angin lewat busur terpendek', () => {
		const map = { times: [0, 3600], points: [point()] } as unknown as MapData;
		const [v] = pointViews(map, { i: 0, frac: 0.5 }, 'hujan');
		expect(v.rainProb).toBeCloseTo(0.4, 10); // warna bergerak di antara dua jam
		expect(v.text).toBe('60'); // angkanya selalu milik satu jam data
		expect(pointViews(map, { i: 0, frac: 0.4 }, 'hujan')[0].text).toBe('20');
		expect(v.unit).toBe('%');
		expect(v.confidence).toBeCloseTo(0.6, 10);
		expect(v.wd).toBeCloseTo(0, 10);
		expect(pointViews(map, 1, 'suhu')[0].text).toBe('28');
	});
});

describe('menyebar lokasi yang berdempetan', () => {
	const apply = (pts: Array<{ x: number; y: number }>) => spreadOffsets(pts).map((o, i) => ({ x: pts[i].x + o.x, y: pts[i].y + o.y }));
	// Pati, Juwana, Rembang pada zoom awal, dan Semarang yang jauh
	const pts = [
		{ x: 280, y: 215 },
		{ x: 293, y: 210 },
		{ x: 315, y: 209 },
		{ x: 144, y: 262 }
	];

	it('semua pasangan cukup jauh, titik yang jauh tidak bergeser, hasilnya tetap', () => {
		const out = apply(pts);
		for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(Math.hypot(out[i].x - out[j].x, out[i].y - out[j].y)).toBeGreaterThan(SPREAD_PX - 0.5);
		expect(out[3]).toEqual(pts[3]);
		expect(out[0].x).toBeLessThan(out[1].x);
		expect(out[1].x).toBeLessThan(out[2].x);
		expect(spreadOffsets(pts)).toEqual(spreadOffsets(pts));
	});

	it('titik yang berimpit tetap terpisah', () => {
		const [a, b] = apply([{ x: 5, y: 5 }, { x: 5, y: 5 }]);
		expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeCloseTo(SPREAD_PX, 1);
	});

	it('daftar peringatan yang disaring ulang dikenali sama', () => {
		const a = { id: 'a' };
		expect(sameItems([a], [a])).toBe(true);
		expect(sameItems([a], [{ id: 'a' }])).toBe(false);
		expect(sameItems([a], [])).toBe(false);
	});
});

describe('membawa lokasi ke dalam pandangan', () => {
	const size = { width: 766, height: 629 };
	it('hanya bila di tepi, di luar layar, atau tertutup kotak', () => {
		expect(needsReveal({ x: 400, y: 300 }, size)).toBe(false);
		expect(needsReveal({ x: 20, y: 300 }, size)).toBe(true);
		expect(needsReveal({ x: 400, y: 900 }, size)).toBe(true);
		const legend = { left: 10, top: 400, right: 428, bottom: 619 };
		expect(needsReveal({ x: 200, y: 450 }, size, [legend])).toBe(true);
		expect(needsReveal({ x: 600, y: 450 }, size, [legend])).toBe(false);
	});
	it('memperbesar hanya bila titik bertumpuk', () => {
		expect(separationZoom(7, 60, 13)).toBe(7);
		expect(separationZoom(7, Infinity, 13)).toBe(7);
		expect(separationZoom(7, 10.5, 13)).toBeCloseTo(9, 10);
		expect(separationZoom(7, 0, 13)).toBe(9.5);
		expect(separationZoom(12.5, 1, 13)).toBe(13);
	});
});
