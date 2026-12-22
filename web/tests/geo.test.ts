import { describe, expect, it } from 'vitest';
import { circleRing, coverageAt, coverageCircles, coverageOutline, coverageTier, destination, distanceKm, nearestStation } from '../src/lib/util/geo';

const STATIONS = [
	{ icao: 'WARR', name: 'Juanda', lat: -7.3798, lon: 112.7869 },
	{ icao: 'WAHS', name: 'Ahmad Yani', lat: -6.9727, lon: 110.3742 },
	{ icao: 'WAHI', name: 'Yogyakarta Intl', lat: -7.9003, lon: 110.0573 },
	{ icao: 'WADY', name: 'Banyuwangi', lat: -8.3102, lon: 114.3401 }
];
const RADII = { observedKm: 25, derivedKm: 100 };

describe('geo: stasiun terdekat dan tingkat jangkauan', () => {
	it('stasiun terdekat beserta jaraknya; daftar kosong menghasilkan null', () => {
		const hit = nearestStation(STATIONS, -7.2897, 112.8195); // Keputih
		expect(hit?.station.icao).toBe('WARR');
		expect(hit!.km).toBeGreaterThan(10);
		expect(hit!.km).toBeLessThan(11);
		expect(nearestStation([], -7, 112)).toBeNull();
	});

	it('batas radius termasuk tingkat yang lebih dekat', () => {
		expect(coverageTier(0, RADII)).toBe('observed');
		expect(coverageTier(25, RADII)).toBe('observed');
		expect(coverageTier(25.01, RADII)).toBe('derived');
		expect(coverageTier(100, RADII)).toBe('derived');
		expect(coverageTier(100.01, RADII)).toBe('none');
		expect(coverageTier(null, RADII)).toBe('none');
		expect(coverageTier(Number.NaN, RADII)).toBe('none');
	});

	it('tiga tingkat di koordinat nyata', () => {
		expect(coverageAt(-7.2897, 112.8195, STATIONS, RADII).tier).toBe('observed'); // Keputih
		const pati = coverageAt(-6.7559, 111.038, STATIONS, RADII);
		expect(pati.tier).toBe('derived');
		expect(pati.station?.icao).toBe('WAHS');
		expect(Math.round(pati.km!)).toBe(77);
		const rembang = coverageAt(-6.7083, 111.3417, STATIONS, RADII);
		expect(rembang.tier).toBe('none');
		expect(rembang.station?.icao).toBe('WAHS');
		expect(rembang.km!).toBeGreaterThan(100);
	});

	it('tanpa stasiun tidak pernah ada klaim jangkauan', () => {
		expect(coverageAt(-7.3798, 112.7869, [], RADII)).toEqual({ tier: 'none', station: null, km: null });
	});
});

describe('geo: lingkaran jangkauan', () => {
	it('titik tujuan berjarak tepat dari pusat ke segala arah', () => {
		for (const bearing of [0, 45, 90, 180, 270, 333]) {
			const [lon, lat] = destination(-7.3798, 112.7869, 100, bearing);
			expect(distanceKm(-7.3798, 112.7869, lat, lon)).toBeCloseTo(100, 6);
		}
		const [, north] = destination(-7, 112, 50, 0);
		expect(north).toBeGreaterThan(-7);
	});

	it('cincin tertutup, minimal 64 titik sudut, semuanya pada radius', () => {
		const few = circleRing(-7.3798, 112.7869, 25, 8);
		expect(few.length).toBe(65);
		expect(few[0]).toEqual(few[few.length - 1]);
		const ring = circleRing(-7.3798, 112.7869, 25, 96);
		expect(ring.length).toBe(97);
		for (const [lon, lat] of ring) expect(distanceKm(-7.3798, 112.7869, lat, lon)).toBeCloseTo(25, 6);
	});

	it('dua poligon per stasiun, derived lebih dulu', () => {
		const fc = coverageCircles(STATIONS, RADII);
		expect(fc.type).toBe('FeatureCollection');
		expect(fc.features.length).toBe(8);
		expect(fc.features.slice(0, 4).every((f) => f.properties.tier === 'derived' && f.properties.radius_km === 100)).toBe(true);
		expect(fc.features.slice(4).every((f) => f.properties.tier === 'observed' && f.properties.radius_km === 25)).toBe(true);
		expect(fc.features[4].properties.icao).toBe('WARR');
		for (const f of fc.features) {
			expect(f.geometry.type).toBe('Polygon');
			expect(f.geometry.coordinates.length).toBe(1);
			expect(f.geometry.coordinates[0].length).toBeGreaterThanOrEqual(65);
		}
		expect(coverageCircles([], RADII).features).toEqual([]);
	});

	it('garis tepi gabungan membuang busur di dalam lingkaran stasiun lain', () => {
		// Semarang dan Kulon Progo berjarak sekitar 109 km: lingkaran 100 km bertumpuk, lingkaran 25 km tidak
		const small = coverageOutline(STATIONS, 25);
		expect(small.geometry.coordinates.length).toBe(4);
		expect(small.geometry.coordinates.every((l) => l.length === 129)).toBe(true);

		const big = coverageOutline(STATIONS, 100);
		const total = big.geometry.coordinates.reduce((n, l) => n + l.length, 0);
		expect(total).toBeLessThan(4 * 129);
		for (const line of big.geometry.coordinates) {
			for (const [lon, lat] of line) {
				const d = STATIONS.map((s) => distanceKm(lat, lon, s.lat, s.lon));
				// setiap titik berada pada tepi satu lingkaran dan tidak di dalam lingkaran lain
				expect(Math.min(...d)).toBeGreaterThan(100 - 1e-6);
			}
		}
		expect(coverageOutline([], 100).geometry.coordinates).toEqual([]);
	});
});
