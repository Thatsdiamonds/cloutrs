/**
 * Lapisan jangkauan observasi untuk peta, dan keterangan jangkauan sebuah lokasi.
 *
 * Tiga wilayah digambar dari daftar stasiun dan dua radius pada payload lokasi:
 *   teramati   gabungan lingkaran beradius `observedKm` di sekitar stasiun
 *   diturunkan sisanya sampai radius `derivedKm`
 *   tidak ada  semua yang lebih jauh; digambar sebagai satu poligon yang menutup dunia dengan
 *              lubang di wilayah yang masih terjangkau
 *
 * Semua fungsi murni dan tidak mengimpor pustaka peta.
 */
import type { Coverage, Location, ObsStation } from '../api/types';
import { num } from '../util/format';
import { destination, distanceKm, type CoverageAt, type CoverageRadii } from '../util/geo';

export type Ring = Array<[number, number]>;

interface Arc {
	points: Ring;
	used: boolean;
}

/** Luas bertanda sebuah cincin pada bidang lon/lat; negatif = searah jarum jam. */
export function signedArea(ring: Ring): number {
	let sum = 0;
	for (let i = 0; i + 1 < ring.length; i++) sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
	return sum / 2;
}

const sq = (a: [number, number], b: [number, number]): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

/**
 * Batas gabungan semua lingkaran beradius `radiusKm` sebagai cincin tertutup `[lon, lat]`.
 * Lingkaran yang bertumpuk dilebur menjadi satu wilayah: busur yang jatuh di dalam lingkaran lain
 * dibuang, titik potongnya dicari dengan bagi dua, lalu busur yang tersisa disambung ujung ke ujung.
 * Cincin searah jarum jam adalah tepi luar wilayah; cincin berlawanan arah adalah kantong di
 * tengah wilayah yang tidak tercakup lingkaran mana pun.
 */
export function unionRings(stations: readonly ObsStation[], radiusKm: number, steps = 180): Ring[] {
	if (!(radiusKm > 0)) return [];
	const centers: ObsStation[] = [];
	for (const s of stations) {
		if (!centers.some((c) => distanceKm(c.lat, c.lon, s.lat, s.lon) < 1e-6)) centers.push(s);
	}
	const n = Math.max(64, Math.floor(steps));
	const inside = radiusKm * (1 - 1e-9);
	const rings: Ring[] = [];
	const arcs: Arc[] = [];

	for (const s of centers) {
		const others = centers.filter((o) => o !== s);
		const at = (bearing: number): [number, number] => destination(s.lat, s.lon, radiusKm, bearing);
		const covered = (p: [number, number]): boolean => others.some((o) => distanceKm(p[1], p[0], o.lat, o.lon) < inside);
		const pts: Ring = [];
		const keep: boolean[] = [];
		for (let k = 0; k < n; k++) {
			const p = at((k / n) * 360);
			pts.push(p);
			keep.push(!covered(p));
		}
		if (keep.every(Boolean)) {
			rings.push([...pts, [pts[0][0], pts[0][1]]]);
			continue;
		}
		if (!keep.some(Boolean)) continue;

		/** Titik pada lingkaran tepat di tepi lingkaran lain, di antara arah yang tertutup dan yang terbuka. */
		const edge = (coveredDeg: number, openDeg: number): [number, number] => {
			let lo = coveredDeg;
			let hi = openDeg;
			for (let i = 0; i < 40; i++) {
				const mid = (lo + hi) / 2;
				if (covered(at(mid))) lo = mid;
				else hi = mid;
			}
			return at(hi);
		};
		const step = 360 / n;
		for (let k = 0; k < n; k++) {
			// awal sebuah busur: sampel terbuka yang didahului sampel tertutup
			if (!keep[k] || keep[(k - 1 + n) % n]) continue;
			const points: Ring = [edge((k - 1) * step, k * step)];
			let j = k;
			while (keep[j % n]) {
				points.push(pts[j % n]);
				j++;
			}
			points.push(edge(j * step, (j - 1) * step));
			arcs.push({ points, used: false });
		}
	}

	// ujung sebuah busur selalu berimpit dengan awal busur lingkaran tetangganya
	for (const first of arcs) {
		if (first.used) continue;
		const ring: Ring = [];
		let cur: Arc = first;
		for (let guard = 0; guard <= arcs.length; guard++) {
			cur.used = true;
			ring.push(...cur.points);
			const end = cur.points[cur.points.length - 1];
			let next: Arc | null = null;
			let best = Infinity;
			for (const a of arcs) {
				if (a.used && a !== first) continue;
				const d = sq(a.points[0], end);
				if (d < best) {
					best = d;
					next = a;
				}
			}
			if (!next || next === first) break;
			cur = next;
		}
		ring.push([ring[0][0], ring[0][1]]);
		rings.push(ring);
	}
	return rings;
}

export type CoverageKind = 'none' | 'derived-edge' | 'observed';

export interface CoverageFeature {
	type: 'Feature';
	properties: { kind: CoverageKind };
	geometry: { type: 'MultiPolygon'; coordinates: Ring[][] } | { type: 'MultiLineString'; coordinates: Ring[] };
}

export interface CoverageCollection {
	type: 'FeatureCollection';
	features: CoverageFeature[];
}

const WORLD: Ring = [
	[-180, -85],
	[180, -85],
	[180, 85],
	[-180, 85],
	[-180, -85]
];

/**
 * Tiga fitur GeoJSON untuk lapisan jangkauan: wilayah tanpa verifikasi (`none`), garis tepi wilayah
 * yang masih bisa diturunkan (`derived-edge`), dan wilayah teramati (`observed`).
 * Tanpa stasiun seluruh peta termasuk `none`: tidak ada dasar untuk mengaku terverifikasi.
 */
export function coverageFeatures(stations: readonly ObsStation[], radii: CoverageRadii): CoverageCollection {
	const derived = unionRings(stations, radii.derivedKm);
	const observed = unionRings(stations, radii.observedKm);
	const outer = (r: Ring): boolean => signedArea(r) < 0;
	// wilayah luar: dunia dikurangi tepi luar gabungan, ditambah kantong di tengahnya
	const mask: Ring[][] = [[WORLD, ...derived.filter(outer)], ...derived.filter((r) => !outer(r)).map((r) => [r])];
	return {
		type: 'FeatureCollection',
		features: [
			{ type: 'Feature', properties: { kind: 'none' }, geometry: { type: 'MultiPolygon', coordinates: mask } },
			{ type: 'Feature', properties: { kind: 'derived-edge' }, geometry: { type: 'MultiLineString', coordinates: derived } },
			{ type: 'Feature', properties: { kind: 'observed' }, geometry: { type: 'MultiPolygon', coordinates: observed.filter(outer).map((r) => [r]) } }
		]
	};
}

/** Dipakai selama daftar stasiun belum ada: tidak ada wilayah yang boleh diarsir. */
export const NO_COVERAGE: CoverageCollection = { type: 'FeatureCollection', features: [] };

/* ---------- pola arsir ---------- */

/**
 * Piksel RGBA sebuah ubin arsir diagonal yang bisa diulang tanpa sambungan.
 * `dir` '/' naik ke kanan, '\\' turun ke kanan. `period` dan `lineWidth` dalam piksel ubin.
 */
export function hatchPixels(period: number, lineWidth: number, rgb: readonly [number, number, number], alpha: number, dir: '/' | '\\'): Uint8ClampedArray {
	const size = Math.max(2, Math.round(period));
	const out = new Uint8ClampedArray(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			// jarak tegak lurus dari pusat piksel ke garis terdekat pada keluarga garis berjarak `size`
			const along = dir === '/' ? x + y : x - y;
			const wrapped = ((((along + 0.5) % size) + size) % size) - size / 2;
			const dist = Math.abs(wrapped) / Math.SQRT2;
			const cover = Math.min(1, Math.max(0, lineWidth / 2 + 0.5 - dist));
			const i = (y * size + x) * 4;
			out[i] = rgb[0];
			out[i + 1] = rgb[1];
			out[i + 2] = rgb[2];
			out[i + 3] = Math.round(255 * alpha * cover);
		}
	}
	return out;
}

/** '#rgb' atau '#rrggbb' menjadi tiga komponen 0..255; null bila bukan warna heksadesimal. */
export function parseHex(color: string): [number, number, number] | null {
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
	if (!m) return null;
	const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
	return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/* ---------- keterangan jangkauan ---------- */

export interface LocationCoverage {
	tier: Coverage;
	/** stasiun asal tingkat itu; null bila tidak ada stasiun sama sekali */
	station: { name: string } | null;
	/** jarak lokasi ke stasiun itu, km */
	km: number | null;
}

/**
 * Jangkauan sebuah lokasi beserta stasiun asalnya. Tingkat dari payload selalu dipakai apa adanya;
 * hitungan dari daftar stasiun (`computed`) hanya mengisi nama dan jarak stasiun bila payload tidak membawanya.
 */
export function locationCoverage(loc: Pick<Location, 'coverage' | 'nearest_station' | 'station'> | null, computed: CoverageAt | null): LocationCoverage | null {
	if (!loc) return null;
	const own = loc.nearest_station ?? loc.station;
	if (own) return { tier: loc.coverage, station: { name: own.name }, km: own.distance_km };
	if (computed?.station) return { tier: loc.coverage, station: { name: computed.station.name }, km: computed.km };
	return { tier: loc.coverage, station: null, km: null };
}

/**
 * Jarak dari tempat yang diklik ke lokasi terpilih sebagai teks, dan apakah jarak itu melewati
 * `limitKm`. Keputusan "melewati batas" memakai angka yang sama dengan yang tertulis, dan di sekitar
 * batas angkanya ditulis satu desimal, sehingga teks dan tandanya tidak pernah bertentangan.
 */
export function tapDistance(km: number, limitKm: number): { text: string; beyond: boolean } {
	const fine = km < 10 || Math.abs(km - limitKm) < 1;
	const shown = fine ? Math.round(km * 10) / 10 : Math.round(km);
	const beyond = shown > limitKm;
	if (shown < 1) return { text: 'kurang dari 1 km', beyond };
	return { text: `${num(shown, fine ? 1 : 0)} km`, beyond };
}
