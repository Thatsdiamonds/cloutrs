import { describe, expect, it } from 'vitest';
import { parseEnvelope } from '../src/lib/api/guards';
import { buildFixture, MOCK_LOCATIONS, type FixtureOptions } from '../src/lib/api/mock/fixtures';
import { alertsUnchecked, rainProb, rainProbMeaning } from '../src/lib/copy';
import { pointViews } from '../src/lib/map/points';
import { isPartialDay } from '../src/lib/util/card';
import { blockMeans, windOffsets } from '../src/lib/util/series';
import { fmtSince } from '../src/lib/util/time';

const H = 3600;
const WIB = 25200;
const DAY = 1797872400; // Sel, 22 Des 2026 00.00 WIB

describe('arti peluang hujan', () => {
	const span = 'hari ini, 18.00–24.00';

	it('peluang terkalibrasi: tercatat di stasiun, tanpa ambang mm', () => {
		const own = rainProbMeaning('verified', '40%', span, 'Juanda');
		expect(own).toBe('40% = peluang hujan tercatat di stasiun Juanda kapan saja hari ini, 18.00–24.00, bukan per jam.');
		const lent = rainProbMeaning('borrowed', '40%', span, 'Ahmad Yani');
		expect(lent).toContain('disetel pada catatan stasiun Ahmad Yani');
		for (const s of [own, lent, rainProb('verified').block, rainProb('borrowed').name]) expect(s).not.toMatch(/mm|sehari penuh/);
	});

	it('bobot rata: porsi model, tidak disebut peluang', () => {
		const words = rainProb('equal');
		for (const s of [words.name, words.head, words.block, rainProbMeaning('equal', '67%', span, 'Ahmad Yani')]) {
			expect(s.toLowerCase()).toContain('porsi model');
			expect(s.toLowerCase()).not.toContain('peluang');
		}
	});

	it('titik peta tanpa verifikasi menyebut porsi model, yang lain peluang', () => {
		const r = buildFixture('map', '', { now: DAY + 12 * H });
		if (!r.ok) throw new Error('fixture');
		const views = pointViews(r.env.data, 6, 'hujan');
		expect(views.find((v) => v.id === 'rembang')!.valueText).toMatch(/^porsi model hujan blok 3 jam \d+%/);
		expect(views.find((v) => v.id === 'keputih')!.valueText).toMatch(/^peluang hujan blok 3 jam \d+%/);
	});
});

describe('peringatan dini yang belum dicek', () => {
	it('menyebut jamnya, dengan tanggal bila bukan hari ini, atau tanpa jam', () => {
		const at = DAY + 19.5 * H;
		expect(alertsUnchecked(fmtSince(at, at + H, WIB))).toBe('Peringatan dini BMKG belum bisa dicek sejak 19.30');
		expect(alertsUnchecked(fmtSince(at, DAY + 25 * H, WIB))).toBe('Peringatan dini BMKG belum bisa dicek sejak 22 Des 19.30');
		expect(alertsUnchecked(null)).toBe('Peringatan dini BMKG belum bisa dicek');
	});
});

describe('entri BMKG: satu per blok, jam ke-0, 1, atau 2', () => {
	it('jarak 5 jam antarentri tidak menghilangkan atau menggandakan panah', () => {
		// 12.00 (awal blok) lalu 17.00 (jam ke-2 blok berikutnya)
		const has = new Set([12, 17]);
		const found = [12, 15].map((h) => windOffsets('official', 3).map((o) => h + o).find((x) => has.has(x)));
		expect(found).toEqual([12, 17]);
		expect(windOffsets('official', 1)).toEqual([0]);
	});

	it('entri tepat di awal blok milik blok itu, bukan blok sebelumnya', () => {
		const starts = [DAY + 9 * H, DAY + 12 * H, DAY + 15 * H];
		const times = Array.from({ length: 10 }, (_, i) => DAY + (9 + i) * H);
		const values = times.map((t) => (t === DAY + 10 * H ? 10 : t === DAY + 12 * H ? 50 : t === DAY + 17 * H ? 90 : null));
		expect(blockMeans(times, values, starts, 3 * H, true)).toEqual([10, 50, 90]);
	});
});

describe('simulasi mengikuti kontrak', () => {
	const get = (loc: string, o: FixtureOptions) => {
		const r = buildFixture('forecast', loc, o);
		if (!r.ok) throw new Error('fixture');
		const g = parseEnvelope(JSON.parse(JSON.stringify(r.env)), 'forecast', loc);
		if (!g.ok) throw new Error('ditolak');
		expect(g.issues).toEqual([]);
		return g.value;
	};

	it('baris hari ini mulai dari blok yang sedang berjalan, dan kesimpulan membahas baris itu', () => {
		for (const l of MOCK_LOCATIONS) {
			const f = get(l.id, { now: DAY + 19.5 * H }).data;
			expect(f.daily[0]).toMatchObject({ from: DAY + 18 * H, to: DAY + 24 * H });
			expect(isPartialDay(f.daily[0])).toBe(true);
			expect(f.summary.text.startsWith('Sisa hari ini di ')).toBe(true);
			expect(f.summary).toMatchObject({ period_from: DAY + 18 * H, period_to: DAY + 24 * H });
			expect(f.daily[3].rain_prob).toBeNull();
			const night = get(l.id, { now: DAY + 20.2 * H }).data;
			expect(night.summary.text.startsWith('Besok di ')).toBe(true);
			expect(night.summary.period_from).toBe(DAY + 24 * H);
			expect(isPartialDay(get(l.id, { now: DAY + 1.5 * H }).data.daily[0])).toBe(false);
		}
	});

	it('peluang harian terkalibrasi tidak pernah di bawah blok tertingginya', () => {
		for (const l of MOCK_LOCATIONS.filter((x) => x.coverage !== 'none')) {
			const f = get(l.id, { now: DAY + 10 * H }).data;
			for (const d of f.daily.slice(0, 3)) {
				const probs = f.blocks_3h.times.flatMap((t, j) => (t >= d.from && t < d.to ? [f.blocks_3h.rain_prob[j] ?? 0] : []));
				expect(d.rain_prob).toBeGreaterThanOrEqual(Math.max(...probs));
			}
		}
	});

	it('model macet keluar dari gabungan; umpan peringatan gagal tetap punya entri', () => {
		const now = DAY + 10 * H;
		const f = get('keputih', { now, frozen: true });
		expect(f.data.summary.sources).not.toContain('gfs_global');
		expect(f.data.weights.rain).not.toHaveProperty('gfs_global');
		expect(f.health.sources.find((s) => s.id === 'gfs_global')?.state).toBe('stale');
		const s = buildFixture('scores', 'keputih', { now, frozen: true });
		if (!s.ok) throw new Error('fixture');
		expect(s.env.data.buckets[0].rows.find((r) => r.id === 'gfs_global')).toMatchObject({ in_blend: false, weight_t: 0, weight_rain: 0 });
		const a = buildFixture('alerts', '', { now, alertsDown: true });
		if (!a.ok) throw new Error('fixture');
		expect(a.env.data.alerts).toEqual([]);
		expect(a.env.health.sources.find((x) => x.id === 'bmkg_alerts')?.state).toBe('stale');
	});
});

describe('teks layar', () => {
	it('tidak memakai frasa lama atau ambang mm pada peluang', () => {
		const files = Object.entries(import.meta.glob<string>('../src/**/*.{svelte,ts}', { query: '?raw', import: 'default', eager: true }));
		expect(files.length).toBeGreaterThan(50);
		const bad = files.filter(([, text]) => /hampir pasti|sangat mungkin|sehari penuh; bukan|RA\/DZ\/TS|[Pp]eluang[^.;'`]{0,40}≥ (?:0,5|1) mm/.test(text)).map(([f]) => f);
		expect(bad).toEqual([]);
	});
});
