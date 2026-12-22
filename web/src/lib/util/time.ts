/**
 * Semua waktu tampil dalam zona payload (WIB) memakai `utc_offset_s` dari envelope,
 * tidak bergantung pada zona waktu browser.
 */

const DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const DAYS_LONG = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

export const WIB_OFFSET_S = 25200;

export interface LocalParts {
	y: number;
	mo: number; // 0..11
	d: number;
	h: number;
	mi: number;
	dow: number;
}

export function localParts(epochS: number, offsetS: number): LocalParts {
	const dt = new Date((epochS + offsetS) * 1000);
	return {
		y: dt.getUTCFullYear(),
		mo: dt.getUTCMonth(),
		d: dt.getUTCDate(),
		h: dt.getUTCHours(),
		mi: dt.getUTCMinutes(),
		dow: dt.getUTCDay()
	};
}

const p2 = (n: number): string => (n < 10 ? '0' + n : String(n));

export function zoneLabel(offsetS: number): string {
	if (offsetS === 25200) return 'WIB';
	if (offsetS === 28800) return 'WITA';
	if (offsetS === 32400) return 'WIT';
	const h = offsetS / 3600;
	return `UTC${h >= 0 ? '+' : ''}${h}`;
}

/** 14.05 */
export function fmtClock(epochS: number, offsetS: number): string {
	const p = localParts(epochS, offsetS);
	return `${p2(p.h)}.${p2(p.mi)}`;
}

/** Sel 14.00 */
export function fmtDayClock(epochS: number, offsetS: number): string {
	const p = localParts(epochS, offsetS);
	return `${DAYS[p.dow]} ${p2(p.h)}.${p2(p.mi)}`;
}

/** Selasa, 22 Des */
export function fmtDate(epochS: number, offsetS: number, long = true): string {
	const p = localParts(epochS, offsetS);
	return `${(long ? DAYS_LONG : DAYS)[p.dow]}, ${p.d} ${MONTHS[p.mo]}`;
}

/** 22 Des 14.05 WIB */
export function fmtStamp(epochS: number, offsetS: number): string {
	const p = localParts(epochS, offsetS);
	return `${p.d} ${MONTHS[p.mo]} ${p2(p.h)}.${p2(p.mi)} ${zoneLabel(offsetS)}`;
}

/** 24 Okt (tanpa nama hari, untuk label sumbu harian yang rapat) */
export function fmtDayMonth(epochS: number, offsetS: number): string {
	const p = localParts(epochS, offsetS);
	return `${p.d} ${MONTHS[p.mo]}`;
}

/**
 * Satu bentuk untuk "kapan data ini dibuat": "pukul 18.02 WIB" bila masih hari yang sama dengan
 * `nowS`, selain itu "22 Des pukul 18.02 WIB". Pasangkan dengan `fmtAgo` bila umur perlu disebut.
 */
export function fmtWhen(epochS: number, nowS: number, offsetS: number): string {
	const clock = `pukul ${fmtClock(epochS, offsetS)} ${zoneLabel(offsetS)}`;
	return startOfLocalDay(epochS, offsetS) === startOfLocalDay(nowS, offsetS) ? clock : `${fmtDayMonth(epochS, offsetS)} ${clock}`;
}

/** Jam untuk "sejak ...": "19.30" bila masih hari yang sama dengan `nowS`, selain itu "22 Des 19.30". */
export function fmtSince(epochS: number, nowS: number, offsetS: number): string {
	const clock = fmtClock(epochS, offsetS);
	return startOfLocalDay(epochS, offsetS) === startOfLocalDay(nowS, offsetS) ? clock : `${fmtDayMonth(epochS, offsetS)} ${clock}`;
}

/** '2026-12-22' -> 'Sel, 22 Des' (tanggal lokal, tanpa konversi zona) */
export function fmtIsoDate(date: string, long = false): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	if (!m) return date;
	const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
	return `${(long ? DAYS_LONG : DAYS)[dt.getUTCDay()]}, ${+m[3]} ${MONTHS[+m[2] - 1]}`;
}

export function dayName(epochS: number, offsetS: number, long = false): string {
	return (long ? DAYS_LONG : DAYS)[localParts(epochS, offsetS).dow];
}

/** "baru saja", "5 menit lalu", "3 jam lalu", "2 hari lalu" */
export function fmtAgo(ageS: number): string {
	const s = Math.max(0, Math.round(ageS));
	if (s < 90) return 'baru saja';
	const m = Math.round(s / 60);
	if (m < 60) return `${m} menit lalu`;
	const h = Math.round(s / 3600);
	if (h < 36) return `${h} jam lalu`;
	return `${Math.round(s / 86400)} hari lalu`;
}

/** "dalam 4 menit" untuk jadwal percobaan berikutnya */
export function fmtIn(deltaS: number): string {
	const s = Math.max(0, Math.round(deltaS));
	if (s < 60) return 'sebentar lagi';
	const m = Math.round(s / 60);
	if (m < 60) return `dalam ${m} menit`;
	return `dalam ${Math.round(s / 3600)} jam`;
}

/** awal hari lokal (00.00) yang memuat `epochS` */
export function startOfLocalDay(epochS: number, offsetS: number): number {
	return Math.floor((epochS + offsetS) / 86400) * 86400 - offsetS;
}

const COMPASS = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
/** arah asal angin dalam mata angin Indonesia */
export function compass(deg: number | null): string {
	if (deg === null) return '';
	return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
