/** Jarak lingkaran besar antara dua koordinat, km. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const R = 6371.0088;
	const rad = Math.PI / 180;
	const dLat = (lat2 - lat1) * rad;
	const dLon = (lon2 - lon1) * rad;
	const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
	return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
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
