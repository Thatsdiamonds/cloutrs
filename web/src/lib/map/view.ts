/**
 * Keputusan untuk gerak peta yang dipicu program: apakah sebuah lokasi perlu dibawa ke dalam
 * pandangan, seberapa jauh peta perlu diperbesar supaya lokasi yang berdempetan terpisah, dan
 * seberapa jauh lingkarannya digeser di layar selama belum terpisah.
 * Fungsi murni; koordinat dalam piksel layar relatif terhadap wadah peta.
 */

export interface ScreenPoint {
	x: number;
	y: number;
}

export interface ScreenRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** Ruang bebas di sekitar pusat titik: setengah lingkaran titik, cincin pilihan, dan namanya. */
export const REVEAL_MARGIN = 56;
/** Ruang antara pusat titik dan tepi kotak yang menutupi peta (legenda, kontrol). */
export const OBSTACLE_MARGIN = 28;
/** Dua titik yang pusatnya lebih dekat dari ini (piksel) hampir seluruhnya bertumpuk. */
export const CROWDED_PX = 24;
/** Jarak pusat yang membuat dua titik terbaca terpisah. */
export const SEPARATE_PX = 42;
/** Jarak pusat minimum antarlingkaran di layar; cukup untuk lingkaran terpilih dan nama di bawahnya. */
export const SPREAD_PX = 52;
/** Batas perbesaran sekali jalan, supaya peta tidak melompat terlalu dekat. */
export const MAX_ZOOM_GAIN = 2.5;

/** Titik terlalu dekat ke tepi, di luar layar, atau tertutup salah satu kotak di atas peta. */
export function needsReveal(p: ScreenPoint, size: { width: number; height: number }, obstacles: readonly ScreenRect[] = []): boolean {
	// wadah yang sempit tidak punya ruang untuk margin penuh di kedua sisi
	const mx = Math.min(REVEAL_MARGIN, size.width / 4);
	const my = Math.min(REVEAL_MARGIN, size.height / 4);
	if (p.x < mx || p.y < my || p.x > size.width - mx || p.y > size.height - my) return true;
	return obstacles.some((r) => p.x > r.left - OBSTACLE_MARGIN && p.x < r.right + OBSTACLE_MARGIN && p.y > r.top - OBSTACLE_MARGIN && p.y < r.bottom + OBSTACLE_MARGIN);
}

/**
 * Zoom yang memisahkan titik dari tetangga terdekatnya (`distPx` piksel pada `zoom`).
 * Titik yang sudah cukup terpisah mengembalikan `zoom` apa adanya.
 */
export function separationZoom(zoom: number, distPx: number, maxZoom: number): number {
	if (!(distPx < CROWDED_PX)) return zoom;
	const gain = distPx > 0 ? Math.log2(SEPARATE_PX / distPx) : MAX_ZOOM_GAIN;
	return Math.max(zoom, Math.min(maxZoom, zoom + Math.min(MAX_ZOOM_GAIN, gain)));
}

/**
 * Geseran layar (piksel) supaya lingkaran lokasi yang berdempetan tidak saling menutupi. Tiap pasang
 * yang lebih dekat dari `minPx` didorong menjauh sama besar pada garis yang menghubungkannya, berulang
 * sampai semuanya cukup jauh. Hasilnya hanya bergantung pada letak titik, jadi zoom yang sama selalu
 * memberi susunan yang sama. Titik yang tidak berdempetan tidak bergeser.
 */
export function spreadOffsets(points: readonly ScreenPoint[], minPx = SPREAD_PX): ScreenPoint[] {
	const at = points.map((p) => ({ x: p.x, y: p.y }));
	for (let round = 0; round < 200; round++) {
		let moved = 0;
		for (let i = 0; i < at.length; i++) {
			for (let j = i + 1; j < at.length; j++) {
				const dx = at[j].x - at[i].x;
				const dy = at[j].y - at[i].y;
				const d = Math.hypot(dx, dy);
				const lack = minPx - d;
				if (lack < 0.05) continue;
				// dua titik yang berimpit tidak punya arah: disebar mendatar menurut urutannya
				const ux = d > 1e-6 ? dx / d : 1;
				const uy = d > 1e-6 ? dy / d : 0;
				at[i].x -= (ux * lack) / 2;
				at[i].y -= (uy * lack) / 2;
				at[j].x += (ux * lack) / 2;
				at[j].y += (uy * lack) / 2;
				moved = Math.max(moved, lack);
			}
		}
		if (moved < 0.1) break;
	}
	return at.map((p, i) => ({ x: p.x - points[i].x, y: p.y - points[i].y }));
}

/** Dua daftar berisi benda yang sama dalam urutan yang sama. */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}
