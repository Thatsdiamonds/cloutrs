/**
 * Unduhan CSV dan JSON di sisi klien. Isi CSV adalah angka mentah payload (bukan yang dibulatkan untuk
 * layar), waktu dalam ISO 8601 beserta selisih zonanya, dan nilai yang tidak ada berupa sel kosong.
 */
import { localParts } from './time';

/**
 * 'titik' = desimal titik, pemisah koma (RFC 4180; untuk pandas, R, dan sejenisnya);
 * 'koma'  = desimal koma, pemisah titik koma (dibuka langsung oleh Excel berbahasa Indonesia).
 */
export type CsvStyle = 'titik' | 'koma';
export type CsvValue = string | number | boolean | null | undefined;

const BOM = '\uFEFF';

export function csvCell(v: CsvValue, style: CsvStyle = 'titik'): string {
	if (v === null || v === undefined) return '';
	if (typeof v === 'number') {
		if (!Number.isFinite(v)) return '';
		const s = String(Object.is(v, -0) ? 0 : v);
		return style === 'koma' ? s.replace('.', ',') : s;
	}
	if (typeof v === 'boolean') return v ? '1' : '0';
	// teks dari luar yang tampak seperti rumus dibuat harfiah, supaya tidak dijalankan aplikasi lembar kerja
	const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
	return /["\r\n,;]/.test(s) || s !== s.trim() ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(head: readonly string[], rows: ReadonlyArray<readonly CsvValue[]>, style: CsvStyle = 'titik'): string {
	const sep = style === 'koma' ? ';' : ',';
	return BOM + [head, ...rows].map((r) => r.map((c) => csvCell(c, style)).join(sep)).join('\r\n') + '\r\n';
}

const p2 = (n: number): string => String(n).padStart(2, '0');

/** 1797973200 → "2026-12-23T04:00:00+07:00" */
export function isoLocal(epochS: number, offsetS: number): string {
	const p = localParts(epochS, offsetS);
	const a = Math.abs(offsetS);
	const s = ((epochS + offsetS) % 60 + 60) % 60;
	return `${p.y}-${p2(p.mo + 1)}-${p2(p.d)}T${p2(p.h)}:${p2(p.mi)}:${p2(s)}${offsetS < 0 ? '-' : '+'}${p2(Math.floor(a / 3600))}:${p2(Math.floor((a % 3600) / 60))}`;
}

/** "clout_keputih_jam-per-jam_20261223-0410.csv": lokasi, isi, dan kapan datanya dibuat (waktu lokal payload). */
export function fileName(loc: string, part: string, generatedAt: number, offsetS: number, ext: 'csv' | 'json'): string {
	const slug = (s: string): string =>
		s
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'data';
	const p = localParts(generatedAt, offsetS);
	return `clout_${slug(loc)}_${slug(part)}_${p.y}${p2(p.mo + 1)}${p2(p.d)}-${p2(p.h)}${p2(p.mi)}.${ext}`;
}

export function download(name: string, text: string, type: string): void {
	const url = URL.createObjectURL(new Blob([text], { type }));
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	document.body.append(a);
	a.click();
	a.remove();
	// sebagian peramban baru membaca blob setelah klik selesai diproses
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
