/**
 * Logika murni kartu kesimpulan: blok 3 jam, blok yang paling mungkin hujan, pembacaan prakiraan
 * resmi BMKG per hari, dan peringatan dini yang mencakup sebuah koordinat.
 *
 * Tidak ada nilai yang dikarang: yang kosong di payload tetap kosong di sini, dan dua sumber hanya
 * disebut berbeda bila keduanya berbicara tentang rentang waktu yang sama.
 */
import type { Alert, Bit, ForecastData, ForecastDay, N, SourceHealth } from '../api/types';
import { num, pct } from './format';
import { pointInRings } from './geo';
import { BLOCK_S } from './series';
import { fmtClock, fmtDate, startOfLocalDay } from './time';

const HOUR_S = 3600;
const DAY_S = 24 * HOUR_S;

/** Satu blok 3 jam prakiraan beserta ringkasan jam-jam data di dalamnya. */
export interface BlockView {
	/** awal blok, epoch detik */
	from: number;
	to: number;
	/** peluang hujan tercatat di stasiun pada blok ini; pada `weights.basis` 'equal': porsi model yang memprakirakan hujan */
	prob: N;
	/** takaran hujan model, mm */
	precip: N;
	confidence: N;
	bmkgRain: Bit;
	bmkgDesc: string | null;
	/** rata-rata suhu jam-jam data di blok ini */
	t: N;
	/** kecepatan angin tertinggi di blok ini, dan arah asal angin pada jam itu */
	ws: N;
	wd: N;
}

/**
 * Blok 3 jam yang belum lewat. Cap jam pada deret per jam menandai akhir jamnya, jadi jam data
 * yang termasuk sebuah blok adalah yang capnya di dalam (awal, akhir].
 */
export function blockViews(f: Pick<ForecastData, 'blocks_3h' | 'hourly'>, nowS: number): BlockView[] {
	const b = f.blocks_3h;
	const h = f.hourly;
	const out: BlockView[] = [];
	let k = 0;
	for (let j = 0; j < b.times.length; j++) {
		const from = b.times[j];
		const to = from + BLOCK_S;
		while (k < h.times.length && h.times[k] <= from) k++;
		let sum = 0;
		let n = 0;
		let ws: N = null;
		let wd: N = null;
		for (let i = k; i < h.times.length && h.times[i] <= to; i++) {
			const t = h.t[i] ?? null;
			if (t !== null) {
				sum += t;
				n++;
			}
			const w = h.ws[i] ?? null;
			if (w !== null && (ws === null || w > ws)) {
				ws = w;
				wd = h.wd[i] ?? null;
			}
		}
		if (to <= nowS) continue;
		out.push({
			from,
			to,
			prob: b.rain_prob[j] ?? null,
			precip: b.precip[j] ?? null,
			confidence: b.confidence[j] ?? null,
			bmkgRain: b.bmkg_rain[j] ?? null,
			bmkgDesc: b.bmkg_desc[j] ?? null,
			t: n > 0 ? sum / n : null,
			ws,
			wd
		});
	}
	return out;
}

/** Indeks blok yang memuat cap jam `t` (cap jam = akhir jamnya); -1 bila tidak ada. */
export function blockIndexOfStamp(blocks: readonly BlockView[], t: number): number {
	return blocks.findIndex((b) => t > b.from && t <= b.to);
}

/** Indeks blok yang sedang berjalan pada waktu `nowS`; -1 bila tidak ada. */
export function blockIndexNow(blocks: readonly BlockView[], nowS: number): number {
	return blocks.findIndex((b) => nowS >= b.from && nowS < b.to);
}

/**
 * Cap jam yang mewakili sebuah blok saat blok itu dipilih: jam data di tengah blok, supaya label
 * waktu di tempat lain tetap menyebut hari yang sama (blok 21.00–24.00 → 23.00, bukan 00.00 esoknya).
 */
export function blockStamp(from: number): number {
	return from + 2 * HOUR_S;
}

/** Blok dengan peluang di bawah ini tidak disebut "paling mungkin"; sama dengan ambang kalimat server. */
export const PEAK_MIN_PROB = 0.4;

export interface PeakBlock {
	from: number;
	to: number;
	prob: number;
	/** akhir deretan blok sesudahnya yang persennya sama tinggi; sama dengan `to` bila tidak ada */
	until: number;
}

const samePct = (a: number, b: number): boolean => Math.round(a * 100) === Math.round(b * 100);

/**
 * Blok dengan peluang hujan tertinggi di dalam [from, to); yang paling awal bila seri, sama dengan
 * blok yang disebut kalimat server. null bila tidak ada blok berpeluang di rentang itu. Blok yang
 * sudah lewat tidak ikut, jadi untuk hari ini hasilnya berlaku bagi sisa hari.
 */
export function peakBlock(blocks: readonly BlockView[], from: number, to: number): PeakBlock | null {
	let best: PeakBlock | null = null;
	for (const b of blocks) {
		if (b.from < from || b.to > to || b.prob === null) continue;
		if (!best || b.prob > best.prob) best = { from: b.from, to: b.to, prob: b.prob, until: b.to };
		else if (b.from === best.until && samePct(b.prob, best.prob)) best.until = b.to;
	}
	return best;
}

/** Peluang harian di bawah ini (persen) disebut "kemungkinan besar tidak hujan" oleh kalimat server. */
export const DRY_DAY_PCT = 20;

export interface PeakNote {
	text: string;
	/** blok yang disebut "paling mungkin hujan"; null bila tidak ada blok yang menonjol */
	peak: PeakBlock | null;
}

/**
 * Keterangan jam pada baris hujan harian. "Paling mungkin hujan" memakai syarat kalimat server (blok
 * ≥ 40% dan harinya tidak disebut "kemungkinan besar tidak hujan") dan hanya bila ada blok lain sebagai
 * pembanding. `cut` = sebagian rentang baris sudah lewat, jadi angkanya hanya tentang jam yang tersisa.
 */
export function rainPeakNote(blocks: readonly BlockView[], day: Pick<ForecastDay, 'from' | 'to' | 'rain_prob'>, cut: boolean, offsetS: number): PeakNote {
	const top = peakBlock(blocks, day.from, day.to);
	if (!top) return { text: '', peak: null };
	const n = blocks.filter((b) => b.from >= day.from && b.to <= day.to && b.prob !== null).length;
	// satu blok tidak punya pembanding; tanpa jam yang lewat, angkanya sudah tercetak di kolom peluang
	if (n === 1) return { text: cut ? `mulai sekarang ${pct(top.prob)}` : '', peak: null };
	const dry = day.rain_prob === null || Math.round(day.rain_prob * 100) < DRY_DAY_PCT;
	if (top.prob >= PEAK_MIN_PROB && !dry) {
		const tied = top.until > top.to ? ` (sama tinggi s.d. ${clockInDay(top.until, day.to, offsetS)})` : '';
		return { text: `${cut ? 'mulai sekarang ' : ''}paling mungkin hujan ${clockRange(top.from, top.to, offsetS)}${tied}`, peak: top };
	}
	return { text: cut ? `mulai sekarang paling tinggi ${pct(top.prob)} per blok` : `tiap blok paling tinggi ${pct(top.prob)}`, peak: null };
}

/** "18.00–21.00"; akhir tepat tengah malam ditulis 24.00, sama dengan label blok pada peta. */
export function clockRange(from: number, to: number, offsetS: number): string {
	const end = fmtClock(to, offsetS);
	return `${fmtClock(from, offsetS)}–${end === '00.00' && to > from ? '24.00' : end}`;
}

/** Cap jam `t` di dalam hari yang berakhir di `dayEnd`: akhir harinya ditulis 24.00, bukan 00.00. */
export function clockInDay(t: number, dayEnd: number, offsetS: number): string {
	return t === dayEnd ? '24.00' : fmtClock(t, offsetS);
}

/** Nilai tertinggi sebuah deret per jam di dalam (from, to], beserta cap jamnya; yang paling awal bila seri. */
export function peakHour(times: readonly number[], values: readonly N[], from: number, to: number): { t: number; v: number; i: number } | null {
	let best: { t: number; v: number; i: number } | null = null;
	for (let i = 0; i < times.length; i++) {
		if (times[i] <= from || times[i] > to) continue;
		const v = values[i] ?? null;
		if (v !== null && (best === null || v > best.v)) best = { t: times[i], v, i };
	}
	return best;
}

/**
 * Indeks prakiraan yang sebanding dengan laporan pada waktu `at`: cap jam pertama yang tidak
 * mendahuluinya, karena cap jam menandai akhir jamnya. -1 bila jam itu sudah tidak ada di deret.
 */
export function hourOfReport(times: readonly number[], at: number): number {
	const i = times.findIndex((t) => t >= at);
	return i >= 0 && times[i] - at < HOUR_S ? i : -1;
}

/* ---------- prakiraan resmi BMKG ---------- */

export interface BmkgOutlook {
	/** rentang yang benar-benar punya entri BMKG */
	from: number;
	to: number;
	/** 'rain' = ada blok yang disebut hujan; 'dry' = tidak ada blok yang disebut hujan */
	state: 'rain' | 'dry';
	/** blok yang disebut hujan, digabung bila berurutan */
	rain: Array<{ from: number; to: number }>;
	/** deskripsi cuaca BMKG tanpa pengulangan, huruf kecil; untuk 'rain' hanya dari blok hujan */
	descs: string[];
	/** entri BMKG mencakup seluruh [from, to) yang diminta */
	complete: boolean;
	/** peluang gabungan pada blok tertinggi di rentang yang sama: batas bawah "hujan di salah satu blok" */
	blendMax: N;
	/** jumlah peluang gabungan blok-blok itu (paling besar 1): batas atasnya */
	blendSum: N;
}

/**
 * Bacaan prakiraan BMKG untuk blok-blok di dalam [from, to). Entri BMKG adalah kode cuaca per
 * 3 jam, jadi 'dry' berarti "tidak menyebut hujan", bukan "pasti kering".
 * null bila tidak ada satu pun entri BMKG di rentang itu.
 */
export function bmkgOutlook(blocks: readonly BlockView[], from: number, to: number): BmkgOutlook | null {
	const inRange = blocks.filter((b) => b.from >= from && b.to <= to);
	const known = inRange.filter((b) => b.bmkgRain !== null);
	if (known.length === 0) return null;

	const rain: Array<{ from: number; to: number }> = [];
	for (const b of known) {
		if (b.bmkgRain !== 1) continue;
		const last = rain[rain.length - 1];
		if (last && last.to === b.from) last.to = b.to;
		else rain.push({ from: b.from, to: b.to });
	}
	const state = rain.length > 0 ? 'rain' : 'dry';

	// deskripsi diurutkan dari yang paling sering muncul
	const count = new Map<string, number>();
	for (const b of known) {
		if (state === 'rain' && b.bmkgRain !== 1) continue;
		const d = b.bmkgDesc?.trim().toLowerCase();
		if (d) count.set(d, (count.get(d) ?? 0) + 1);
	}
	const descs = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);

	let top: N = null;
	let sum = 0;
	let n = 0;
	for (const b of known) {
		if (b.prob === null) continue;
		top = top === null ? b.prob : Math.max(top, b.prob);
		sum += b.prob;
		n++;
	}
	return {
		from: known[0].from,
		to: known[known.length - 1].to,
		state,
		rain,
		descs,
		// blok yang sudah lewat tidak ada di daftar, jadi "lengkap" diukur terhadap blok yang tersisa
		complete: known.length === inRange.length && inRange.length > 0 && inRange[inRange.length - 1].to === to,
		blendMax: top,
		blendSum: n > 0 ? Math.min(1, sum) : null
	};
}

/** Peluang gabungan setinggi ini bersama BMKG yang tidak menyebut hujan dihitung berbeda. */
export const DIFFER_HIGH = 0.7;
/** Peluang gabungan serendah ini bersama BMKG yang menyebut hujan dihitung berbeda. */
export const DIFFER_LOW = 0.3;

/**
 * Gabungan dan BMKG berbeda untuk rentang yang sama?
 *
 * Bila entri BMKG mencakup seluruh rentang baris hariannya (sehari penuh atau sisa hari ini),
 * pembandingnya peluang harian. Bila sebagian rentang itu sudah lewat, atau peluang hariannya tidak
 * tersedia (kurang dari 2 model lengkap), pembandingnya dibatasi pada blok yang sama: peluang "hujan di salah satu blok" paling kecil sebesar peluang blok tertinggi dan
 * paling besar sebesar jumlah peluang blok. Hasil `false` berarti tidak ada dasar untuk menyebut
 * keduanya berbeda.
 */
export function bmkgDiffers(o: BmkgOutlook, dayProb: N, wholeSpan: boolean): boolean {
	const day = comparableDayProb(o, dayProb, wholeSpan);
	if (day !== null) return o.state === 'dry' ? day >= DIFFER_HIGH : day <= DIFFER_LOW;
	if (o.state === 'dry') return o.blendMax !== null && o.blendMax >= DIFFER_HIGH;
	return o.blendSum !== null && o.blendSum <= DIFFER_LOW;
}

/** Peluang harian bila sebanding dengan entri BMKG-nya; null = yang dibandingkan peluang per blok. */
function comparableDayProb(o: BmkgOutlook, dayProb: N, wholeSpan: boolean): N {
	return wholeSpan && o.complete ? dayProb : null;
}

/** Angka gabungan yang dibandingkan `bmkgDiffers`, siap tampil: "86% sehari", "75% untuk sisa hari ini", atau "paling tinggi 80% per blok 3 jam". */
export function comparedChance(o: BmkgOutlook, day: Pick<ForecastDay, 'from' | 'to' | 'rain_prob'>, wholeSpan: boolean): string {
	const p = comparableDayProb(o, day.rain_prob, wholeSpan);
	if (p === null) return `paling tinggi ${pct(o.blendMax)} per blok 3 jam`;
	return `${pct(p)} ${isPartialDay(day) ? 'untuk sisa hari ini' : 'sehari'}`;
}

/** Isi kalimat BMKG tanpa awalan: "hujan pukul 12.00–18.00 WIB (hujan ringan)" atau "tidak menyebut hujan (berawan)". */
export function bmkgPhrase(o: BmkgOutlook, offsetS: number, zone: string): string {
	const descs = o.descs.slice(0, 2).join(', ');
	if (o.state === 'dry') return `tidak menyebut hujan${descs ? ` (${descs})` : ''}`;
	const ranges = o.rain.map((r) => clockRange(r.from, r.to, offsetS));
	const when = ranges.length > 2 ? `${ranges.slice(0, 2).join(', ')}, dan ${ranges.length - 2} rentang lain` : ranges.join(' dan ');
	return `hujan pukul ${when} ${zone}${descs ? ` (${descs})` : ''}`;
}

/* ---------- baris per hari ---------- */

/** Hari pada daftar harian yang memuat waktu `t`; null bila di luar daftar. */
export function dayAt(daily: readonly ForecastDay[], t: number): ForecastDay | null {
	return daily.find((d) => t >= d.from && t < d.to) ?? null;
}

/** Sebutan hari relatif terhadap hari ini: "hari ini", "besok", atau null untuk hari lain. */
export function relativeDay(day: Pick<ForecastDay, 'to'>, nowS: number): 'hari ini' | 'besok' | null {
	// awal harinya diukur dari akhir baris: `from` hari ini bisa lebih lambat dari 00.00
	const start = day.to - DAY_S;
	if (nowS >= start && nowS < day.to) return 'hari ini';
	if (nowS >= start - DAY_S && nowS < start) return 'besok';
	return null;
}

/** Baris yang hanya mencakup sisa hari: semua angkanya milik `from`..`to`, bukan 24 jam. */
export function isPartialDay(day: Pick<ForecastDay, 'from' | 'to'>): boolean {
	return day.to - day.from < DAY_S;
}

/** Rentang suhu sebagai bilangan bulat: "25–32 °C", dan "24 °C" bila keduanya tercetak sama. */
export function tempRange(min: N, max: N): string {
	const lo = num(min, 0);
	const hi = num(max, 0);
	return lo === hi ? (min === null ? lo : `${lo} °C`) : `${lo}–${hi} °C`;
}

const DAY_WORDS = ['Hari ini', 'Besok', 'Lusa'];
const REST_OF_DAY = 'Sisa hari ini';
/** Pembuka tentang hari ini yang peluangnya tidak tersedia; kalimat sesudahnya membahas besok. */
const NO_CHANCE_TODAY = /^Peluang hujan untuk (?:sisa )?hari ini di .+? belum tersedia\.\s+/;

/**
 * Kalimat kesimpulan server dengan kata hari yang berlaku sekarang. Server menulis "Besok" menurut
 * hari pembuatannya (`writtenAt`); setelah tengah malam, atau pada salinan lama, kata itu menunjuk
 * hari yang salah. "Sisa hari ini" pada salinan lama selalu tentang hari yang sudah lewat, jadi
 * diganti tanggalnya. Kalimat yang tidak diawali kata hari dikembalikan apa adanya.
 */
export function currentHeadline(text: string, periodFrom: number, writtenAt: number, nowS: number, offsetS: number): string {
	const today = startOfLocalDay(nowS, offsetS);
	if (startOfLocalDay(writtenAt, offsetS) === today) return text;
	text = text.replace(NO_CHANCE_TODAY, '');
	const lead = [REST_OF_DAY, ...DAY_WORDS].find((w) => text.startsWith(`${w} `));
	if (!lead) return text;
	const days = Math.round((startOfLocalDay(periodFrom, offsetS) - today) / 86400);
	return (DAY_WORDS[days] ?? fmtDate(periodFrom, offsetS, false)) + text.slice(lead.length);
}

/**
 * Kategori hujan harian menurut batas BMKG untuk takaran sehari (mm); null di bawah 0,5 mm atau tanpa data.
 * Batasnya untuk 24 jam, jadi jangan dipakai pada baris yang hanya sisa hari (`isPartialDay`).
 */
export function dailyRainCategory(mm: N): string | null {
	if (mm === null || mm < 0.5) return null;
	if (mm < 20) return 'hujan ringan';
	if (mm < 50) return 'hujan sedang';
	if (mm < 100) return 'hujan lebat';
	if (mm < 150) return 'hujan sangat lebat';
	return 'hujan ekstrem';
}

/** Takaran hujan untuk teks: "≈ 34 mm", "< 1 mm", atau null tanpa data. */
export function amountText(mm: N): string | null {
	if (mm === null) return null;
	if (mm < 0.05) return '0 mm';
	if (mm < 1) return '< 1 mm';
	return `≈ ${Math.round(mm)} mm`;
}

const COMPASS_LONG = ['utara', 'timur laut', 'timur', 'tenggara', 'selatan', 'barat daya', 'barat', 'barat laut'];
/** Arah asal angin dengan kata utuh: 320 → "barat laut". */
export function compassLong(deg: N): string {
	if (deg === null) return '';
	return COMPASS_LONG[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/* ---------- peringatan dini ---------- */

export interface AlertsAt {
	/** peringatan aktif yang poligonnya memuat koordinat */
	covering: Alert[];
	/** peringatan aktif tanpa poligon: tidak bisa dipastikan mencakup koordinat ini atau tidak */
	unmapped: Alert[];
	/** jumlah peringatan aktif berpoligon yang tidak memuat koordinat */
	elsewhere: number;
}

/** Peringatan yang belum berakhir pada waktu `nowS`. */
export function activeAlerts(alerts: readonly Alert[], nowS: number): Alert[] {
	return alerts.filter((a) => a.expires === null || a.expires > nowS);
}

/**
 * Memilah peringatan aktif menurut hubungannya dengan sebuah koordinat. Peringatan tanpa poligon
 * dipisahkan: menyebut "tidak ada peringatan di sini" hanya sah bila semua peringatan terpetakan.
 */
export function alertsAt(alerts: readonly Alert[], lat: number, lon: number, nowS: number): AlertsAt {
	const out: AlertsAt = { covering: [], unmapped: [], elsewhere: 0 };
	for (const a of activeAlerts(alerts, nowS)) {
		if (a.polygons.length === 0) out.unmapped.push(a);
		else if (pointInRings(a.polygons, lat, lon)) out.covering.push(a);
		else out.elsewhere++;
	}
	return out;
}

export interface AlertFeed {
	/** umpan peringatan terbaca lengkap dan payload-nya masih segar; hanya saat itu daftar kosong berarti tidak ada peringatan */
	checked: boolean;
	/** kapan umpannya terakhir terbaca lengkap; null = belum pernah atau tidak diketahui */
	since: number | null;
}

/**
 * Apakah daftar peringatan boleh dipercaya. Entri `bmkg_alerts` yang tidak ada dihitung belum dicek,
 * begitu juga payload yang tertinggal (`payloadFresh` false), sesehat apa pun umpannya saat itu.
 */
export function alertFeed(sources: ReadonlyArray<Pick<SourceHealth, 'id' | 'state' | 'last_success_at'>>, payloadFresh: boolean): AlertFeed {
	const s = sources.find((x) => x.id === 'bmkg_alerts');
	return { checked: payloadFresh && s?.state === 'ok', since: s?.last_success_at ?? null };
}

export interface AlertLines {
	/** 'unloaded' = daftar tidak pernah termuat; 'unchecked' = umpannya belum bisa dicek */
	feed: 'unloaded' | 'unchecked' | null;
	/** 'unmapped' = ada peringatan tanpa peta wilayah; 'elsewhere' = semua peringatan berada di wilayah lain */
	area: 'unmapped' | 'elsewhere' | null;
}

/** Baris apa yang ditulis di bawah peringatan yang mencakup lokasi. "Tidak ada peringatan di sini" ('elsewhere') hanya bila umpannya tercek. */
export function alertLines(i: { loaded: boolean; failed: boolean; feed: AlertFeed; here: AlertsAt }): AlertLines {
	if (!i.loaded) return { feed: i.failed ? 'unloaded' : null, area: null };
	const area = i.here.unmapped.length > 0 ? 'unmapped' : i.feed.checked && i.here.covering.length === 0 && i.here.elsewhere > 0 ? 'elsewhere' : null;
	return { feed: i.feed.checked ? null : 'unchecked', area };
}

const CAP_SEVERITY: Record<string, string> = { extreme: 'ekstrem', severe: 'berat', moderate: 'sedang', minor: 'ringan' };
const CAP_URGENCY: Record<string, string> = { immediate: 'segera', expected: 'diperkirakan terjadi', future: 'mendatang', past: 'sudah lewat' };

/**
 * Tingkat keparahan dan urgensi sebagaimana diberikan BMKG (kosakata CAP), dalam bahasa Indonesia.
 * Nilai di luar kosakata baku ditampilkan apa adanya; "Unknown" dan nilai kosong dilewati.
 */
export function capLabels(a: Pick<Alert, 'severity' | 'urgency'>): { severity: string | null; urgency: string | null } {
	const read = (raw: string | null, table: Record<string, string>): string | null => {
		const v = raw?.trim();
		if (!v || v.toLowerCase() === 'unknown') return null;
		return table[v.toLowerCase()] ?? v;
	};
	return { severity: read(a.severity, CAP_SEVERITY), urgency: read(a.urgency, CAP_URGENCY) };
}
