/**
 * Kata dan kalimat yang dipakai lebih dari satu bagian layar. Mengambilnya dari sini menjaga satu
 * hal selalu disebut dengan satu nama.
 *
 * Glosarium:
 *   Gabungan Clout          hasil penggabungan model cuaca (bukan "blend")
 *   lokasi                  salah satu tempat bernama yang punya prakiraan
 *   tempat yang Anda klik   koordinat yang diklik di peta (bukan "titik", bukan "ketuk")
 *   sumber data             aliran data yang diambil (BMKG, model, stasiun)
 *   model cuaca             model prakiraan numerik (ICON, GFS, …)
 *   eksperimental           tanda untuk apa pun yang belum tervalidasi
 */
import type { Coverage, RainSkillLabel } from './api/types';
import type { ShortcutGroup } from './keys';

export const TERMS = {
	blend: 'Gabungan Clout',
	location: 'lokasi',
	clickedPlace: 'tempat yang Anda klik',
	click: 'klik',
	dataSource: 'sumber data',
	weatherModel: 'model cuaca',
	experimental: 'eksperimental',
	now: 'Sekarang'
} as const;

/** Huruf pertama kapital, untuk awal kalimat atau judul: cap(TERMS.location) → "Lokasi". */
export function cap(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}

export interface CoverageCopy {
	/** label tingkat, dipakai apa adanya di cip, legenda, dan keterangan */
	label: string;
	/** satu kalimat tentang arti tingkat ini bagi angka yang tampil */
	explain: string;
}

/** Tiga tingkat jangkauan observasi. 'none' selalu disebut terang-terangan. */
export const COVERAGE: Record<Coverage, CoverageCopy> = {
	observed: {
		label: 'Teramati stasiun',
		explain: 'Ada stasiun pengamatan yang mewakili tempat ini. Koreksi dan bobot tiap model cuaca dihitung dari pengamatan stasiun itu.'
	},
	derived: {
		label: 'Diturunkan dari stasiun terdekat',
		explain: 'Tidak ada stasiun pengamatan di tempat ini. Bobot tiap model cuaca dipinjam dari stasiun terdekat tanpa koreksi setempat, jadi ketepatannya di sini belum teruji.'
	},
	none: {
		label: 'Verifikasi tidak tersedia',
		explain: 'Stasiun pengamatan terdekat terlalu jauh untuk dijadikan pembanding. Gabungan Clout di sini berupa rata-rata sederhana model cuaca, dan ketepatannya tidak bisa diperiksa.'
	}
};

const km = (v: number): string => (v < 0.5 ? '< 1 km' : `${Math.round(v)} km`);

/**
 * Label jangkauan dengan stasiun dan jaraknya bila diketahui:
 * "Teramati stasiun Juanda (11 km)", "Diturunkan dari stasiun terdekat: Ahmad Yani (77 km)",
 * "Verifikasi tidak tersedia: stasiun terdekat Ahmad Yani, 111 km".
 */
export function coverageLine(tier: Coverage, station?: { name: string } | null, distanceKm?: number | null): string {
	const base = COVERAGE[tier].label;
	if (!station) return base;
	const dist = distanceKm !== null && distanceKm !== undefined && Number.isFinite(distanceKm) ? km(distanceKm) : null;
	if (tier === 'observed') return `${base} ${station.name}${dist ? ` (${dist})` : ''}`;
	if (tier === 'derived') return `${base}: ${station.name}${dist ? ` (${dist})` : ''}`;
	return `${base}: stasiun terdekat ${station.name}${dist ? `, ${dist}` : ''}`;
}

/** Rekam jejak per variabel. 'setara' berarti tidak lebih baik dari klimatologi. */
export const SKILL: Record<RainSkillLabel, string> = {
	baik: 'baik',
	sedang: 'sedang',
	lemah: 'lemah',
	setara: 'setara klimatologi'
};

/** Keterangan bila rekam jejak tidak ada (jangkauan bukan 'observed'). */
export const NO_SKILL = 'Rekam jejak tidak tersedia';

/** Catatan yang menyertai setiap label keyakinan selama `confidence_status` masih 'experimental'. */
export const EXPERIMENTAL_NOTE = 'Label keyakinan masih eksperimental: belum lolos validasi terhadap kejadian sebenarnya.';

/** Kalimat tentang pilihan di peta. */
export const PICK = {
	invite: 'Klik lokasi di peta untuk membandingkan',
	inviteDetail: 'Grafik per jam tiap model cuaca, BMKG, dan catatan stasiun, lengkap dengan papan skornya.',
	onLocation: 'Anda memilih lokasi ini',
	atClickedPlace: 'Di tempat yang Anda klik',
	/** "Lokasi terdekat, 75 km dari tempat yang Anda klik" */
	nearest: (distanceKm: number): string => `Lokasi terdekat, ${km(distanceKm)} dari ${TERMS.clickedPlace}`
} as const;

/** Jam terpilih yang tidak ada di data peta: peta lalu menampilkan jam yang sedang berjalan. */
export const MAP_TIME = {
	missing: (when: string): string => `Jam terpilih, ${when}, tidak ada di data peta.`,
	showingNow: 'Peta menampilkan jam yang sedang berjalan',
	lastData: 'data terakhir'
} as const;

export const SHORTCUT_GROUP_LABEL: Record<ShortcutGroup, string> = {
	peta: 'Peta',
	waktu: 'Waktu',
	timeline: 'Timeline',
	umum: 'Umum'
};

export const HELP = {
	title: 'Pintasan papan ketik',
	button: 'Pintasan',
	open: 'Tampilkan pintasan papan ketik',
	close: 'Tutup',
	note: 'Pintasan tidak berjalan selama Anda mengetik di kolom teks.',
	empty: 'Belum ada pintasan untuk halaman ini.'
} as const;
