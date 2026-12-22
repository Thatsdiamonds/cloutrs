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
 *   peluang hujan           peluang hujan TERCATAT di stasiun (hujan atau gerimis, berapa pun lebatnya); tidak punya ambang mm
 *   porsi model             pengganti peluang di tempat tanpa kalibrasi (`weights.basis` 'equal'); ambang mm-nya milik model
 */
import type { Coverage, RainSkillLabel, WeightBasis } from './api/types';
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

export interface RainProbCopy {
	/** nama angkanya di tengah kalimat */
	name: string;
	/** kepala kolom peluang harian */
	head: string;
	/** keterangan angka per blok 3 jam */
	block: string;
	/** apa yang dihitung, untuk `title` */
	explain: string;
}
const CHANCE: RainProbCopy = {
	name: 'peluang hujan',
	head: 'Peluang hujan',
	block: 'Peluang hujan tercatat per blok 3 jam',
	explain: 'Peluang stasiun mencatat hujan atau gerimis, berapa pun lebatnya. Stasiun tidak melaporkan takaran, jadi angka ini tidak punya batas mm.'
};
const SHARE: RainProbCopy = {
	name: 'porsi model hujan',
	head: 'Porsi model',
	block: 'Porsi model yang memprakirakan hujan per blok 3 jam',
	explain: 'Berapa bagian dari model cuaca yang memprakirakan hujan (≥ 1 mm sehari, atau ≥ 0,5 mm per blok 3 jam). Angkanya dibatasi 2–98% dan belum dicocokkan dengan pengamatan, jadi bukan peluang yang teruji.'
};

/** Sebutan untuk `rain_prob`. Artinya mengikuti `weights.basis`, bukan lokasinya. */
export function rainProb(basis: WeightBasis): RainProbCopy {
	return basis === 'equal' ? SHARE : CHANCE;
}

/**
 * Arti angka harian di bawah kalimat kesimpulan. `span` = rentang yang dicakup angkanya, mis. "hari ini, 18.00–24.00";
 * `station` = stasiun tempat angkanya disetel.
 */
export function rainProbMeaning(basis: WeightBasis, percent: string, span: string, station: string | null): string {
	if (basis === 'equal') return `${percent} = porsi model yang memprakirakan hujan (≥ 1 mm) ${span}; belum dicocokkan dengan pengamatan.`;
	if (basis === 'borrowed') return `${percent} = peluang hujan tercatat kapan saja ${span}, bukan per jam; disetel pada catatan stasiun ${station ?? 'terdekat'}.`;
	return `${percent} = peluang hujan tercatat di stasiun${station ? ` ${station}` : ''} kapan saja ${span}, bukan per jam.`;
}

/**
 * Hasil uji di luar sampel yang disebut di layar (laporan di `notebooks/`, ringkasan di README utama).
 * Perbarui di sini bila ujinya diulang.
 */
export const VALIDATION = {
	blocksHigh: 'Peluang blok 3 jam di atas 40% cenderung terlalu tinggi: dalam uji, hujan tercatat hanya pada sekitar sepertiganya.',
	climatology:
		'Uji Desember 2026 di empat stasiun: untuk hujan per 3 jam, Gabungan Clout belum terbukti lebih baik daripada Klimatologi di stasiun mana pun; untuk hujan harian baru terbukti di Semarang.',
	daily: 'Uji Desember 2026 di empat stasiun: untuk hujan harian, Gabungan Clout belum terbukti lebih baik daripada model tunggal terbaik maupun rata-rata sederhana semua model, dan terhadap Klimatologi baru terbukti di Semarang.'
} as const;

/** Peringatan dini yang belum bisa dicek. `since` sudah berupa jam siap tampil. */
export function alertsUnchecked(since: string | null): string {
	return `Peringatan dini BMKG belum bisa dicek${since ? ` sejak ${since}` : ''}`;
}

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
