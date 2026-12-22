import type { Coverage, ObsStation } from '../api/types';

const EARTH_R_KM = 6371.0088;
const RAD = Math.PI / 180;

/** Jarak lingkaran besar antara dua koordinat, km. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const dLat = (lat2 - lat1) * RAD;
	const dLon = (lon2 - lon1) * RAD;
	const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
	return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Titik terdekat dari sebuah koordinat; null bila daftar kosong. */
export function nearest<T extends { lat: number; lon: number }>(points: readonly T[], lat: number, lon: number): { point: T; km: number } | null {
	let best: { point: T; km: number } | null = null;
	for (const p of points) {
		const km = distanceKm(lat, lon, p.lat, p.lon);
		if (!best || km < best.km) best = { point: p, km };
	}
	return best;
}

/* ---------- jangkauan observasi ---------- */

/** Dua radius yang memisahkan tingkat jangkauan (km). */
export interface CoverageRadii {
	observedKm: number;
	derivedKm: number;
}

export interface CoverageAt<S extends ObsStation = ObsStation> {
	tier: Coverage;
	/** stasiun aktif terdekat; null bila daftar stasiun kosong */
	station: S | null;
	/** jarak ke stasiun itu; null bila tidak ada stasiun */
	km: number | null;
}

/** Stasiun observasi terdekat dari sebuah koordinat; null bila daftar kosong. */
export function nearestStation<S extends ObsStation>(stations: readonly S[], lat: number, lon: number): { station: S; km: number } | null {
	const hit = nearest(stations, lat, lon);
	return hit ? { station: hit.point, km: hit.km } : null;
}

/** Tingkat jangkauan untuk jarak tertentu ke stasiun terdekat. Batas radius termasuk ke tingkat yang lebih dekat. */
export function coverageTier(km: number | null, radii: CoverageRadii): Coverage {
	if (km === null || !Number.isFinite(km)) return 'none';
	if (km <= radii.observedKm) return 'observed';
	if (km <= radii.derivedKm) return 'derived';
	return 'none';
}

/**
 * Jangkauan observasi di sebuah koordinat, dihitung dari daftar stasiun dan kedua radius.
 * Tanpa stasiun hasilnya selalu 'none': tidak ada dasar untuk mengaku terverifikasi.
 */
export function coverageAt<S extends ObsStation>(lat: number, lon: number, stations: readonly S[], radii: CoverageRadii): CoverageAt<S> {
	const hit = nearestStation(stations, lat, lon);
	if (!hit) return { tier: 'none', station: null, km: null };
	return { tier: coverageTier(hit.km, radii), station: hit.station, km: hit.km };
}

/** Titik pada jarak `km` dan arah `bearingDeg` (0 = utara, searah jarum jam) dari sebuah koordinat. Hasil `[lon, lat]`. */
export function destination(lat: number, lon: number, km: number, bearingDeg: number): [number, number] {
	const d = km / EARTH_R_KM;
	const b = bearingDeg * RAD;
	const p1 = lat * RAD;
	const sinP2 = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b);
	const p2 = Math.asin(Math.max(-1, Math.min(1, sinP2)));
	const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * sinP2);
	return [((((l2 / RAD + 180) % 360) + 360) % 360) - 180, p2 / RAD];
}

/**
 * Cincin lingkaran geodesik (tertutup: titik pertama diulang di akhir), urutan `[lon, lat]`.
 * Setiap titik berjarak tepat `radiusKm` dari pusat di permukaan bumi, jadi bentuknya tetap benar
 * pada proyeksi peta apa pun. `steps` dibatasi minimal 64.
 */
export function circleRing(lat: number, lon: number, radiusKm: number, steps = 64): Array<[number, number]> {
	const n = Math.max(64, Math.floor(steps));
	const ring: Array<[number, number]> = [];
	for (let i = 0; i < n; i++) ring.push(destination(lat, lon, radiusKm, (i / n) * 360));
	ring.push([ring[0][0], ring[0][1]]);
	return ring;
}

export interface CoverageCircleProps {
	icao: string;
	name: string;
	/** tingkat yang dibatasi lingkaran ini */
	tier: 'observed' | 'derived';
	radius_km: number;
}

export interface PolygonFeature<P> {
	type: 'Feature';
	properties: P;
	geometry: { type: 'Polygon'; coordinates: Array<Array<[number, number]>> };
}

export interface FeatureCollection<F> {
	type: 'FeatureCollection';
	features: F[];
}

/**
 * Lingkaran jangkauan di sekitar tiap stasiun sebagai GeoJSON: dua poligon per stasiun
 * (`tier: 'derived'` lalu `tier: 'observed'`), lingkaran 'derived' lebih dulu supaya tergambar di bawah.
 * Lingkaran antarstasiun bisa bertumpuk; untuk garis tepi tanpa tumpukan pakai `coverageOutline`.
 */
export function coverageCircles(stations: readonly ObsStation[], radii: CoverageRadii, steps = 64): FeatureCollection<PolygonFeature<CoverageCircleProps>> {
	const features: Array<PolygonFeature<CoverageCircleProps>> = [];
	const tiers: Array<['observed' | 'derived', number]> = [
		['derived', radii.derivedKm],
		['observed', radii.observedKm]
	];
	for (const [tier, radiusKm] of tiers) {
		if (!(radiusKm > 0)) continue;
		for (const s of stations) {
			features.push({
				type: 'Feature',
				properties: { icao: s.icao, name: s.name, tier, radius_km: radiusKm },
				geometry: { type: 'Polygon', coordinates: [circleRing(s.lat, s.lon, radiusKm, steps)] }
			});
		}
	}
	return { type: 'FeatureCollection', features };
}

export interface LineFeature<P> {
	type: 'Feature';
	properties: P;
	geometry: { type: 'MultiLineString'; coordinates: Array<Array<[number, number]>> };
}

/**
 * Garis tepi gabungan semua lingkaran beradius `radiusKm`: busur yang jatuh di dalam lingkaran
 * stasiun lain dibuang, sehingga daerah yang bertumpuk tergambar sebagai satu wilayah.
 */
export function coverageOutline(stations: readonly ObsStation[], radiusKm: number, steps = 128): LineFeature<{ radius_km: number }> {
	const lines: Array<Array<[number, number]>> = [];
	if (radiusKm > 0) {
		// sedikit kelonggaran supaya titik potong tidak hilang karena pembulatan
		const inside = radiusKm * (1 - 1e-9);
		for (const s of stations) {
			const others = stations.filter((o) => o !== s);
			const ring = circleRing(s.lat, s.lon, radiusKm, steps);
			const keep = ring.map(([lon, lat]) => !others.some((o) => distanceKm(lat, lon, o.lat, o.lon) < inside));
			if (keep.every(Boolean)) {
				lines.push(ring);
				continue;
			}
			// mulai dari titik yang dibuang supaya busur yang melewati awal cincin tidak terbelah dua
			const start = keep.indexOf(false);
			const n = ring.length - 1;
			let run: Array<[number, number]> = [];
			for (let k = 1; k <= n; k++) {
				const i = (start + k) % n;
				if (keep[i]) run.push(ring[i]);
				else if (run.length) {
					if (run.length > 1) lines.push(run);
					run = [];
				}
			}
			if (run.length > 1) lines.push(run);
		}
	}
	return { type: 'Feature', properties: { radius_km: radiusKm }, geometry: { type: 'MultiLineString', coordinates: lines } };
}

/* ---------- titik di dalam poligon ---------- */

/**
 * Koordinat berada di dalam sebuah cincin `[lon, lat]` (tertutup atau tidak)? Uji sinar pada
 * bidang lon/lat, cukup untuk poligon seukuran kecamatan. Cincin dengan kurang dari tiga titik
 * tidak memuat apa pun.
 */
export function pointInRing(ring: ReadonlyArray<ReadonlyArray<number>>, lat: number, lon: number): boolean {
	const n = ring.length;
	if (n < 3) return false;
	let inside = false;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		const xi = ring[i][0];
		const yi = ring[i][1];
		const xj = ring[j][0];
		const yj = ring[j][1];
		if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

/** Koordinat berada di dalam salah satu cincin? Tiap cincin diperlakukan sebagai poligon tersendiri. */
export function pointInRings(rings: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>, lat: number, lon: number): boolean {
	return rings.some((r) => pointInRing(r, lat, lon));
}
