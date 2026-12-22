/**
 * Isi pita dan sumbu slider waktu: potongan warna, garis jam, dan penempatan labelnya.
 * Semua posisi dalam persen lebar slider; indeks `lo` di 0% dan `hi` di 100%. Fungsi murni.
 */
import { dayName, localParts } from './time';

export interface StripRun {
	/** persen dari kiri */
	at: number;
	/** persen lebar */
	width: number;
	cls: number;
}

/**
 * Potongan pita untuk indeks lo..hi; jam berurutan dengan kelas yang sama digabung.
 *
 * 'ending'  nilai berlaku untuk selang yang berakhir di cap jamnya (peluang hujan)
 * 'instant' nilai berlaku tepat di cap jamnya, jadi potongannya berpusat di sana (suhu, angin)
 */
export function stripRuns(classes: readonly number[], lo: number, hi: number, kind: 'ending' | 'instant'): StripRun[] {
	const span = hi - lo;
	if (!(span > 0)) return [];
	const out: StripRun[] = [];
	for (let i = kind === 'ending' ? lo + 1 : lo; i <= hi; i++) {
		const from = kind === 'ending' ? i - 1 : Math.max(lo, i - 0.5);
		const to = kind === 'ending' ? i : Math.min(hi, i + 0.5);
		const cls = classes[i] ?? 0;
		const width = ((to - from) / span) * 100;
		const prev = out[out.length - 1];
		if (prev && prev.cls === cls) prev.width += width;
		else out.push({ at: ((from - lo) / span) * 100, width, cls });
	}
	return out;
}

export interface SliderTick {
	at: number;
	/** kosong = hanya garis, karena labelnya akan bertumpuk */
	label: string;
	day: boolean;
}

export interface SliderAxis {
	ticks: SliderTick[];
	/** tulisan "sekarang": geseran piksel dari garisnya ke tepi kiri tulisan; null bila tidak muat */
	nowShift: number | null;
}

/** Perkiraan lebar label dalam piksel pada ukuran huruf sumbu slider. */
const DAY_W = 44;
const HOUR_W = 20;
const NOW_W = 54;
const GAP = 4;

/**
 * Garis tiap 6 jam lokal, dengan nama hari di pukul 00.00. Nama hari diutamakan, lalu tulisan
 * "sekarang" (di kanan garisnya, di kirinya, atau setelah nama hari yang menghalangi), lalu angka jam.
 */
export function sliderAxis(times: readonly number[], lo: number, hi: number, nowIdx: number, offsetS: number, widthPx: number): SliderAxis {
	const span = hi - lo;
	if (!(span > 0) || !(widthPx > 0)) return { ticks: [], nowShift: null };
	const x = (i: number): number => ((i - lo) / span) * widthPx;
	const taken: Array<[number, number]> = [];
	const free = (a: number, b: number): boolean => a >= -1 && b <= widthPx + 1 && taken.every(([c, d]) => b + GAP <= c || a >= d + GAP);

	const marks: Array<{ i: number; h: number; tick: SliderTick }> = [];
	for (let i = lo; i <= hi; i++) {
		const p = localParts(times[i], offsetS);
		if (p.mi !== 0 || p.h % 6 !== 0) continue;
		marks.push({ i, h: p.h, tick: { at: ((i - lo) / span) * 100, label: '', day: p.h === 0 } });
	}
	const place = (m: (typeof marks)[number], label: string, w: number): void => {
		if (!free(x(m.i), x(m.i) + w)) return;
		m.tick.label = label;
		taken.push([x(m.i), x(m.i) + w]);
	};
	for (const m of marks) if (m.h === 0) place(m, dayName(times[m.i], offsetS, true), DAY_W);

	let nowShift: number | null = null;
	if (nowIdx >= lo && nowIdx <= hi) {
		const n = x(nowIdx);
		const blocker = taken.find(([a, b]) => a <= n && b + GAP > n);
		const starts = [n, n - NOW_W, ...(blocker ? [blocker[1] + GAP] : [])];
		const start = starts.find((s) => free(s, s + NOW_W));
		if (start !== undefined) {
			nowShift = start - n;
			taken.push([start, start + NOW_W]);
		}
	}
	for (const m of marks) if (m.h !== 0) place(m, m.h < 10 ? `0${m.h}` : String(m.h), HOUR_W);
	return { ticks: marks.map((m) => m.tick), nowShift };
}

/** "sekarang", "3 jam lalu", "22 jam lagi" untuk selisih dua jam data. */
export function relativeHours(t: number, now: number): string {
	const h = Math.round((t - now) / 3600);
	return h === 0 ? 'sekarang' : h < 0 ? `${-h} jam lalu` : `${h} jam lagi`;
}
