import { describe, expect, it } from 'vitest';
import { parseEnvelope } from '../src/lib/api/guards';
import { buildFixture, MOCK_LOCATIONS, MOCK_STATIONS } from '../src/lib/api/mock/fixtures';

const NOW = 1_798_000_000;

function fixture(kind: Parameters<typeof buildFixture>[0], key = '') {
	const r = buildFixture(kind, key, { now: NOW });
	if (!r.ok) throw new Error('fixture');
	return JSON.parse(JSON.stringify(r.env)) as Record<string, any>;
}

function parsed<K extends 'locations' | 'map' | 'forecast' | 'scores'>(raw: unknown, kind: K, key = '') {
	const g = parseEnvelope(raw, kind, key);
	if (!g.ok) throw new Error(g.failure.type === 'invalid' ? g.failure.message : 'gagal');
	return g;
}

describe('simulasi: ketiga tingkat jangkauan observasi', () => {
	it('memuat lokasi observed, derived, dan none, konsisten dengan jarak ke stasiun', () => {
		const tiers = new Set(MOCK_LOCATIONS.map((l) => l.coverage));
		expect([...tiers].sort()).toEqual(['derived', 'none', 'observed']);
		for (const l of MOCK_LOCATIONS) {
			expect(l.nearest_station).not.toBeNull();
			const km = l.nearest_station!.distance_km;
			expect(l.coverage).toBe(km <= 25 ? 'observed' : km <= 100 ? 'derived' : 'none');
			if (l.coverage !== 'derived') expect(l.weights_from).toBeNull();
		}
		expect(MOCK_LOCATIONS.find((l) => l.id === 'rembang')!.coverage).toBe('none');
		expect(MOCK_STATIONS.map((s) => s.icao).sort()).toEqual(['WADY', 'WAHI', 'WAHS', 'WARR']);
	});

	it('semua payload simulasi lolos validasi tanpa catatan perbaikan', () => {
		expect(parsed(fixture('locations'), 'locations').issues).toEqual([]);
		expect(parsed(fixture('map'), 'map').issues).toEqual([]);
		for (const l of MOCK_LOCATIONS) {
			expect(parsed(fixture('forecast', l.id), 'forecast', l.id).issues).toEqual([]);
			expect(parsed(fixture('scores', l.id), 'scores', l.id).issues).toEqual([]);
		}
	});

	it('lokasi none: bobot rata, tanpa label keyakinan, tanpa skor, tanpa rekam jejak', () => {
		const f = parsed(fixture('forecast', 'rembang'), 'forecast', 'rembang').value.data;
		expect(f.location.coverage).toBe('none');
		expect(f.weights.basis).toBe('equal');
		expect(f.summary.confidence_label).toBeNull();
		expect(f.daily.every((d) => d.confidence_label === null)).toBe(true);
		expect(f.observed_now).toBeNull();
		expect(parsed(fixture('scores', 'rembang'), 'scores', 'rembang').value.data.basis).toBe('none');
		const pt = parsed(fixture('map'), 'map').value.data.points.find((p) => p.location_id === 'rembang')!;
		expect(pt.coverage).toBe('none');
		expect(pt.skill.by_var).toBeNull();
	});

	it('lokasi observed: ada laporan stasiun terbaru dan rekam jejak per variabel', () => {
		const f = parsed(fixture('forecast', 'keputih'), 'forecast', 'keputih').value.data;
		expect(f.observed_now).not.toBeNull();
		expect(f.observed_now!.station).toBe('WARR');
		expect(NOW - f.observed_now!.at).toBeLessThanOrEqual(3 * 3600);
		expect(f.observed_now!.at).toBeLessThanOrEqual(NOW);
		const pts = parsed(fixture('map'), 'map').value.data.points;
		expect(pts.find((p) => p.location_id === 'keputih')!.skill.by_var).toEqual({ t: 'baik', rain: 'baik' });
		expect(pts.find((p) => p.location_id === 'banyuwangi')!.skill.by_var!.rain).toBe('setara');
		expect(pts.find((p) => p.location_id === 'malang')!.skill.by_var).toBeNull();
		expect(parsed(fixture('forecast', 'malang'), 'forecast', 'malang').value.data.observed_now).toBeNull();
	});
});

describe('guards: field jangkauan pada payload lama (belum ada) memakai cadangan tanpa catatan', () => {
	it('locations: radius 25/100, stasiun kosong, jangkauan diturunkan dari verified', () => {
		const raw = fixture('locations');
		delete raw.data.observed_radius_km;
		delete raw.data.derived_radius_km;
		delete raw.data.stations;
		for (const l of raw.data.locations) {
			delete l.coverage;
			delete l.nearest_station;
		}
		const g = parsed(raw, 'locations');
		expect(g.issues).toEqual([]);
		expect(g.value.data.observed_radius_km).toBe(25);
		expect(g.value.data.derived_radius_km).toBe(100);
		expect(g.value.data.stations).toEqual([]);
		for (const l of g.value.data.locations) {
			expect(l.coverage).toBe(l.verified ? 'observed' : 'derived');
			// stasiun milik lokasi itu sendiri menjadi stasiun terdekat; tanpa stasiun tidak ada
			expect(l.nearest_station?.icao ?? null).toBe(l.station?.icao ?? null);
		}
	});

	it('map: jangkauan dari verified dan by_var null', () => {
		const raw = fixture('map');
		for (const p of raw.data.points) {
			delete p.coverage;
			delete p.skill.by_var;
		}
		const g = parsed(raw, 'map');
		expect(g.issues).toEqual([]);
		for (const p of g.value.data.points) {
			expect(p.coverage).toBe(p.verified ? 'observed' : 'derived');
			expect(p.skill.by_var).toBeNull();
		}
	});

	it('forecast: observed_now null', () => {
		const raw = fixture('forecast', 'keputih');
		delete raw.data.observed_now;
		delete raw.data.location.coverage;
		delete raw.data.location.nearest_station;
		const g = parsed(raw, 'forecast', 'keputih');
		expect(g.issues).toEqual([]);
		expect(g.value.data.observed_now).toBeNull();
		expect(g.value.data.location.coverage).toBe('observed');
	});
});

describe('guards: field jangkauan bertipe salah ditolak dan dicatat', () => {
	it('radius bukan angka positif diganti bawaan; derived tidak boleh lebih kecil dari observed', () => {
		const raw = fixture('locations');
		raw.data.observed_radius_km = '25';
		raw.data.derived_radius_km = -5;
		let g = parsed(raw, 'locations');
		expect(g.value.data.observed_radius_km).toBe(25);
		expect(g.value.data.derived_radius_km).toBe(100);
		expect(g.issues.filter((i) => i.includes('radius_km')).length).toBe(2);

		const raw2 = fixture('locations');
		raw2.data.observed_radius_km = 40;
		raw2.data.derived_radius_km = 30;
		g = parsed(raw2, 'locations');
		expect(g.value.data.derived_radius_km).toBe(40);
		expect(g.issues.some((i) => i.includes('derived_radius_km'))).toBe(true);
	});

	it('stations: bukan array menjadi kosong; entri rusak atau ganda dibuang', () => {
		const raw = fixture('locations');
		raw.data.stations = { WARR: true };
		let g = parsed(raw, 'locations');
		expect(g.value.data.stations).toEqual([]);
		expect(g.issues.some((i) => i.startsWith('data.stations'))).toBe(true);

		const raw2 = fixture('locations');
		raw2.data.stations = [
			{ icao: 'WARR', name: 'Juanda', lat: -7.38, lon: 112.79 },
			{ icao: 'WARR', name: 'Juanda lagi', lat: -7.38, lon: 112.79 },
			{ icao: 'XXXX', name: 'tanpa koordinat' },
			{ icao: 'YYYY', name: 'lintang mustahil', lat: 123, lon: 110 },
			'WAHS',
			{ icao: 'WAHS', lat: -6.97, lon: 110.37 }
		];
		g = parsed(raw2, 'locations');
		expect(g.value.data.stations).toEqual([
			{ icao: 'WARR', name: 'Juanda', lat: -7.38, lon: 112.79 },
			{ icao: 'WAHS', name: 'WAHS', lat: -6.97, lon: 110.37 }
		]);
		expect(g.issues.filter((i) => i.startsWith('data.stations[')).length).toBe(4);
	});

	it('coverage tak dikenal tidak pernah menjadi klaim verifikasi', () => {
		const raw = fixture('locations');
		raw.data.locations[0].coverage = 'terverifikasi';
		raw.data.locations[1].coverage = 1;
		const g = parsed(raw, 'locations');
		expect(g.value.data.locations[0].verified).toBe(true);
		expect(g.value.data.locations[0].coverage).toBe('none');
		expect(g.value.data.locations[1].coverage).toBe('none');
		expect(g.issues.filter((i) => i.includes('.coverage')).length).toBe(2);
	});

	it('nearest_station rusak diabaikan; null diterima apa adanya', () => {
		const raw = fixture('locations');
		raw.data.locations[0].nearest_station = { icao: 'WARR', name: 'Juanda', distance_km: 'dekat' };
		raw.data.locations[1].nearest_station = null;
		const g = parsed(raw, 'locations');
		expect(g.value.data.locations[0].nearest_station).toBeNull();
		expect(g.value.data.locations[1].nearest_station).toBeNull();
		expect(g.issues.filter((i) => i.includes('nearest_station')).length).toBe(1);
	});

	it('by_var: bukan objek, label asing, atau diberikan untuk titik tanpa observasi', () => {
		const raw = fixture('map');
		const byId = (id: string) => raw.data.points.find((p: any) => p.location_id === id);
		byId('keputih').skill.by_var = 'baik';
		byId('semarang').skill.by_var = { t: 'hebat', rain: 'setara' };
		byId('kulonprogo').skill.by_var = { t: 'setara', rain: 7 };
		byId('malang').skill.by_var = { t: 'baik', rain: 'baik' };
		const g = parsed(raw, 'map');
		const out = (id: string) => g.value.data.points.find((p) => p.location_id === id)!.skill.by_var;
		expect(out('keputih')).toBeNull();
		expect(out('semarang')).toEqual({ t: null, rain: 'setara' });
		// 'setara' hanya berlaku untuk hujan
		expect(out('kulonprogo')).toEqual({ t: null, rain: null });
		expect(out('malang')).toBeNull();
		expect(g.issues.filter((i) => i.includes('by_var')).length).toBe(5);
	});

	it('observed_now: bentuk rusak atau untuk lokasi tanpa observasi diabaikan; nilai di dalamnya dinormalkan', () => {
		const bad = fixture('forecast', 'keputih');
		bad.data.observed_now = { at: 'tadi', station: 'WARR', t: 30 };
		let g = parsed(bad, 'forecast', 'keputih');
		expect(g.value.data.observed_now).toBeNull();
		expect(g.issues.some((i) => i.startsWith('data.observed_now'))).toBe(true);

		const list = fixture('forecast', 'keputih');
		list.data.observed_now = [NOW, 'WARR'];
		g = parsed(list, 'forecast', 'keputih');
		expect(g.value.data.observed_now).toBeNull();
		expect(g.issues.some((i) => i.startsWith('data.observed_now'))).toBe(true);

		const far = fixture('forecast', 'malang');
		far.data.observed_now = { at: NOW - 600, station: 'WARR', t: 24, rh: 80, ws: 5, wd: 90, rain: 0 };
		g = parsed(far, 'forecast', 'malang');
		expect(g.value.data.observed_now).toBeNull();
		expect(g.issues.some((i) => i.startsWith('data.observed_now'))).toBe(true);

		const loose = fixture('forecast', 'keputih');
		loose.data.observed_now = { at: NOW - 600, station: 'WARR', t: '30', rh: 71, ws: null, wd: 400, rain: true };
		g = parsed(loose, 'forecast', 'keputih');
		expect(g.value.data.observed_now).toEqual({ at: NOW - 600, station: 'WARR', t: null, rh: 71, ws: null, wd: null, rain: 1 });
	});
});
