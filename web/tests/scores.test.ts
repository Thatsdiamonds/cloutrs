import { describe, expect, it } from 'vitest';
import type { ConfidenceCheck, ScoreRow } from '../src/lib/api/types';
import { baseRateRegime, blendStanding, cellMark, columnMarks, confidenceVerdict, groupRows, leadForReading, roundTo, standing, wilson } from '../src/lib/util/scores';
import { num } from '../src/lib/util/format';
import { pillState, type PillInput } from '../src/lib/util/status';

const row = (id: string, role: ScoreRow['role'], over: Partial<ScoreRow> = {}): ScoreRow => ({
	id,
	label: id,
	role,
	in_blend: role === 'model',
	n_hours: 700,
	t_mae: null,
	t_bias: null,
	t_mae_debiased: null,
	n_days: 30,
	rain_csi_daily: null,
	rain_pod_daily: null,
	rain_far_daily: null,
	rain_acc_daily: null,
	rain_brier_daily: null,
	n_blocks: 0,
	rain_csi_3h: null,
	rain_brier_3h: null,
	weight_t: null,
	weight_rain: null,
	...over
});
const ROWS = [
	row('climatology', 'baseline', { rain_csi_daily: 0.97, rain_brier_daily: 0.041 }),
	row('b', 'model', { rain_csi_daily: 0.97, rain_brier_daily: 0.033 }),
	row('ens_mean', 'baseline', { rain_csi_daily: 0.93, rain_brier_daily: 0.047 }),
	row('a', 'model', { rain_csi_daily: 0.9, rain_brier_daily: 0.1 }),
	row('blend', 'blend', { rain_csi_daily: 0.93, rain_brier_daily: 0.058 })
];

describe('papan skor', () => {
	it('urutan baris tetap dan pembanding dipisahkan', () => {
		const g = groupRows(ROWS, (id) => (id === 'a' ? 1 : 2));
		expect(g.forecasters.map((r) => r.id)).toEqual(['blend', 'a', 'b']);
		expect(g.baselines.map((r) => r.id)).toEqual(['ens_mean', 'climatology']);
	});

	it('pembanding tidak merebut tanda terbaik, tetapi ditandai bila menyamainya', () => {
		const csi = columnMarks(ROWS, 'rain_csi_daily', 'high');
		expect(csi.best).toBe(0.97);
		expect(cellMark(ROWS[1], 'rain_csi_daily', 'high', csi, false)).toBe('best');
		expect(cellMark(ROWS[0], 'rain_csi_daily', 'high', csi, false)).toBe('matched');
		expect(cellMark(ROWS[4], 'rain_csi_daily', 'high', csi, false)).toBeNull();
	});

	it('nilai yang kalah dari klimatologi ditandai, juga milik gabungan', () => {
		const brier = columnMarks(ROWS, 'rain_brier_daily', 'low');
		expect(cellMark(ROWS[4], 'rain_brier_daily', 'low', brier, true)).toBe('no-skill');
		expect(cellMark(ROWS[1], 'rain_brier_daily', 'low', brier, true)).toBe('best');
	});

	it('menyebut di mana gabungan kalah dari model dan dari pembanding', () => {
		const s = blendStanding(ROWS, [
			{ key: 'rain_csi_daily', better: 'high' as const },
			{ key: 'rain_brier_daily', better: 'low' as const }
		]);
		expect(s?.best).toEqual([]);
		expect(s?.beaten.map((c) => c.key)).toEqual(['rain_csi_daily', 'rain_brier_daily']);
		expect(s?.behindBaseline.map((x) => x.rows.length)).toEqual([1, 2]);
	});

	it('kelompok awal mengikuti jarak waktu yang dibaca, tidak pernah yang paling optimistis', () => {
		expect(leadForReading(null, 1000)).toBe('d1');
		expect(leadForReading(1000 + 3 * 3600, 1000)).toBe('d1');
		expect(leadForReading(1000 + 50 * 3600, 1000)).toBe('d2');
	});

	it('laju hujan ekstrem dikenali', () => {
		expect([0.97, 0.8, 0.5, 0.2, null].map(baseRateRegime)).toEqual(['wet', 'wet', null, 'dry', null]);
	});

	it('dua angka yang tercetak sama dianggap setara', () => {
		expect(standing(0.7521, 0.7519, 'low', 2)).toBe('equal');
		expect(standing(0.123, 0.117, 'low', 3)).toBe('worse');
		expect(standing(0.81, 0.71, 'high', 2)).toBe('better');
		expect(standing(null, 1, 'low', 2)).toBeNull();
		// 0,1825 tercetak 0,183; selisihnya harus dihitung dari angka itu
		expect(roundTo(0.1825, 3)).toBe(0.183);
	});

	it('pembulatan sama dengan angka yang tercetak, juga untuk setengah yang negatif', () => {
		expect([-1.155, -0.235, -1.005, 0.285, 1.015].map((v) => roundTo(v, 2))).toEqual([-1.16, -0.24, -1.01, 0.29, 1.02]);
		expect(roundTo(1e-7, 2)).toBe(0);
		expect(roundTo(1234.5, 0)).toBe(1235);
		for (const digits of [2, 3] as const) {
			const off: number[] = [];
			for (let i = -25000; i <= 25000; i++) {
				const v = i / 10000;
				if (num(v, digits).replace(/^-(?=[0,]+$)/, '') !== num(roundTo(v, digits) + 0, digits).replace(/^-(?=[0,]+$)/, '')) off.push(v);
			}
			expect(off).toEqual([]);
		}
	});
});

describe('validasi label keyakinan', () => {
	const check = (...v: Array<[ConfidenceCheck['label'], number, number | null]>): ConfidenceCheck[] => v.map(([label, n_days, accuracy]) => ({ label, n_days, accuracy }));

	it('rentang tetap di dalam 0 sampai 1 dan memuat proporsinya', () => {
		const [lo, hi] = wilson(0, 5);
		expect(lo).toBe(0);
		expect(hi).toBeGreaterThan(0.4);
		expect(wilson(0.86, 42)[0]).toBeCloseTo(0.72, 1);
	});

	it('gagal bila label yang lebih rendah lebih sering benar', () => {
		const { verdict } = confidenceVerdict(check(['tinggi', 42, 0.86], ['sedang', 13, 0.92], ['rendah', 5, 0]));
		expect(verdict).toMatchObject({ kind: 'fail', tie: false, higher: { label: 'tinggi' }, lower: { label: 'sedang' } });
	});

	it('label dengan hari terlalu sedikit tidak menentukan hasil', () => {
		const { rows, verdict } = confidenceVerdict(check(['tinggi', 36, 0.94], ['sedang', 18, 0.72], ['rendah', 6, 1]));
		expect(rows[2].usable).toBe(false);
		expect(verdict.kind).toBe('overlap');
	});

	it('terpisah atau tidak cukup data', () => {
		expect(confidenceVerdict(check(['tinggi', 200, 0.95], ['sedang', 200, 0.7], ['rendah', 200, 0.4])).verdict).toMatchObject({ kind: 'ordered', complete: true });
		expect(confidenceVerdict(check(['tinggi', 40, 0.9], ['sedang', 4, 0.5])).verdict.kind).toBe('insufficient');
		expect(confidenceVerdict([]).verdict.kind).toBe('insufficient');
	});
});

describe('pil status', () => {
	const base: PillInput = { online: true, hasMain: true, mainFailed: false, health: 'ok', overdue: false, failing: 0, badSources: 0 };
	const kind = (over: Partial<PillInput>): string => pillState({ ...base, ...over }).kind;

	it('satu panel gagal tidak membuat data utama disebut tertinggal', () => {
		expect(pillState({ ...base, failing: 1 })).toMatchObject({ kind: 'fetch-failed', level: 'partial' });
	});

	it('data kosong tidak pernah dilaporkan diperbarui', () => {
		expect(pillState({ ...base, health: 'empty' })).toMatchObject({ kind: 'waiting', level: 'idle', showCount: false });
		expect(kind({ hasMain: false })).toBe('loading');
		expect(kind({ hasMain: false, mainFailed: true })).toBe('no-data');
	});

	it('tertinggal, luring, dan sumber bermasalah', () => {
		expect(kind({ overdue: true, failing: 1 })).toBe('behind');
		expect(kind({ health: 'stale' })).toBe('behind');
		expect(kind({ online: false, overdue: true })).toBe('offline');
		expect(pillState({ ...base, badSources: 2 })).toMatchObject({ kind: 'sources-failed', showCount: true });
		expect(kind({})).toBe('ok');
	});
});
