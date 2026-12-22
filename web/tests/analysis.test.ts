import { describe, expect, it } from 'vitest';
import { describeFailure, type Failure } from '../src/lib/api/failure';
import { parseEnvelope } from '../src/lib/api/guards';
import { createHttp } from '../src/lib/api/http';
import { buildFixture, MOCK_LOCATIONS } from '../src/lib/api/mock/fixtures';
import type { AnalysisData, Contingency, WindRose } from '../src/lib/api/types';
import type { PanelStatus } from '../src/lib/state/panel';
import {
	bearing, blockLabel, byTime, capCertainty, divergingStep, edgeLabel, leadBoundary, metarText, neutralStep, niceTicks, noonOf, NOT_BUILT, notBuilt, pValue, rates, roseSectors, sectionStatus, skyMeaning, slotLabel, testCount, visText
} from '../src/lib/util/analysis';
import { csvCell, fileName, isoLocal, toCsv } from '../src/lib/util/csv';

const NOW = 1_798_000_000;
const WIB = 25200;

const built = new Map<string, any>();
function raw(kind: Parameters<typeof buildFixture>[0], id: string): any {
	const k = `${kind}:${id}`;
	if (!built.has(k)) {
		const r = buildFixture(kind, id, { now: NOW });
		if (!r.ok) throw new Error('fixture');
		built.set(k, JSON.parse(JSON.stringify(r.env)));
	}
	return structuredClone(built.get(k));
}
function analysis(env: unknown, id: string) {
	const g = parseEnvelope(env, 'analysis', id);
	if (!g.ok) throw new Error(describeFailure(g.failure));
	return g;
}
const data = (id: string): AnalysisData => analysis(raw('analysis', id), id).value.data;

describe('csv', () => {
	it('mengutip pemisah, kutip, dan baris baru; nilai kosong jadi sel kosong', () => {
		expect(csvCell('a,b')).toBe('"a,b"');
		expect(csvCell('kata "hujan"')).toBe('"kata ""hujan"""');
		expect(csvCell('dua\nbaris')).toBe('"dua\nbaris"');
		expect(csvCell(null)).toBe('');
		expect(csvCell(undefined)).toBe('');
		expect(csvCell(NaN)).toBe('');
		expect(csvCell(0)).toBe('0');
		expect(csvCell(-0)).toBe('0');
	});
	it('desimal titik dengan koma, atau desimal koma dengan titik koma', () => {
		expect(toCsv(['a', 'b'], [[1.5, null], ['x;y', -2]])).toBe('\uFEFFa,b\r\n1.5,\r\n"x;y",-2\r\n');
		expect(toCsv(['a', 'b'], [[1.5, null], ['x', -2.25]], 'koma')).toBe('\uFEFFa;b\r\n1,5;\r\nx;-2,25\r\n');
	});
	it('teks yang tampak seperti rumus dibuat harfiah, angka negatif tidak', () => {
		expect(csvCell('=1+1')).toBe("'=1+1");
		expect(csvCell('-RA')).toBe("'-RA");
		expect(csvCell(-3.2)).toBe('-3.2');
	});
	it('waktu ISO dengan selisih zona, nama berkas dari lokasi dan waktu payload', () => {
		expect(isoLocal(0, WIB)).toBe('1970-01-01T07:00:00+07:00');
		expect(isoLocal(0, -12600)).toBe('1969-12-31T20:30:00-03:30');
		expect(fileName('Kulon Progo', 'Hujan 3 jam', 0, WIB, 'csv')).toBe('clout_kulon-progo_hujan-3-jam_19700101-0700.csv');
	});
});

describe('perhitungan turunan', () => {
	const c = (hits: number, misses: number, false_alarms: number, correct_negatives: number): Contingency => ({ n: hits + misses + false_alarms + correct_negatives, hits, misses, false_alarms, correct_negatives, freq_bias: null, ets: null });
	it('POD, FAR, CSI, akurasi; penyebut nol berarti tidak ada nilai', () => {
		expect(rates(c(6, 2, 4, 8))).toEqual({ pod: 0.75, far: 0.4, csi: 0.5, accuracy: 0.7 });
		expect(rates(c(0, 0, 0, 5))).toEqual({ pod: null, far: null, csi: null, accuracy: 1 });
		expect(rates(c(0, 0, 0, 0)).accuracy).toBeNull();
	});
	it('p nol ditulis lebih kecil dari ketelitian', () => {
		expect(pValue(0)).toBe('< 0,001');
		expect(pValue(0.0424)).toBe('0,042');
		expect(pValue(null)).toBe('–');
	});
	it('label jam: kolom ke-k adalah jam yang berakhir pada k+1', () => {
		expect(slotLabel(0)).toBe('01.00');
		expect(slotLabel(23)).toBe('24.00');
		expect(blockLabel(7)).toBe('21–24');
		expect((noonOf('2026-12-23', WIB) + WIB) % 86400).toBe(43200);
		expect(noonOf('bukan', WIB)).toBeNaN();
	});
	it('pasangan menurut waktu, bukan indeks', () => {
		const at = byTime([10, 20, 30]);
		expect([at(20), at(25)]).toEqual([1, -1]);
		expect(leadBoundary([1, 2, 3], [1, 1, 2])).toBe(3);
		expect(leadBoundary([1, 2], [1, null])).toBeNull();
	});
	it('kelas warna: null tidak pernah berwarna, nol netral', () => {
		expect(neutralStep(null, 0, 1)).toBe(-1);
		expect([neutralStep(0, 0, 1), neutralStep(1, 0, 1), neutralStep(-0.4, 0, 1)]).toEqual([0, 5, 0]);
		expect(neutralStep(3, 3, 3)).toBe(0);
		expect(divergingStep(null, 2)).toBeNull();
		expect([-2, -1, 0, 0.2, 1, 9].map((v) => divergingStep(v, 2))).toEqual([-3, -2, 0, 0, 2, 3]);
	});
	it('garis bagi bulat dan mencakup data', () => {
		expect(niceTicks(0, 0.23, 4)).toEqual([0, 0.1, 0.2, 0.3]);
		expect(niceTicks(-1.2, 2.4, 4)).toEqual([-2, -1, 0, 1, 2, 3]);
		expect(niceTicks(NaN, 1)).toEqual([0, 1]);
		expect(niceTicks(1, 1).length).toBeGreaterThan(1);
	});
	it('kode METAR dan istilah CAP', () => {
		expect(metarText('-TSRA')).toBe('badai guntur, hujan, ringan');
		expect(metarText('VCTS')).toBe('badai guntur, di sekitar stasiun');
		expect(metarText('+RA BR')).toBe('hujan, lebat; kabut tipis');
		expect(metarText('XYZ')).toBe('XYZ');
		expect(capCertainty('Likely')).toBe('kemungkinan besar');
		expect(capCertainty('Unknown')).toBeNull();
	});
	it('awan METAR dan jarak pandang', () => {
		expect(skyMeaning('FEW018 BKN080')).toBe('sedikit (1–2/8) di 550 m; hampir tertutup (5–7/8) di 2.440 m');
		expect(skyMeaning('SCT///')).toBe('tersebar (3–4/8), dasar tidak dilaporkan');
		expect(skyMeaning('NSC')).toBe('tidak ada awan penting');
		expect(skyMeaning('FEW015CB')).toBe('FEW015CB');
		expect([visText(null, 10000), visText(10000, 10000), visText(800, 10000)]).toEqual(['–', '≥ 10', '0,8']);
	});
	it('arah antara dua koordinat', () => {
		expect(bearing(0, 0, 1, 0)).toBeCloseTo(0);
		expect(bearing(0, 0, 0, 1)).toBeCloseTo(90);
		expect(bearing(1, 1, 1, 1)).toBeNull();
	});
	it('label kelas angin', () => {
		expect(edgeLabel([0.9, 5.5, 38.8], 0)).toBe('0,9–5,5');
		expect(edgeLabel([0.9, 5.5, 38.8], 2)).toBe('≥ 38,8');
	});
});

describe('payload yang belum ada', () => {
	const http = (status: number, code: string): Failure => ({ type: 'http', status, code, message: '' }) as unknown as Failure;
	const error = (failure: Failure): PanelStatus => ({ state: 'error', failure }) as unknown as PanelStatus;
	it('404 dan 503 not_ready menjadi keterangan; galat lain tetap galat', () => {
		expect(notBuilt(http(404, 'not_found'))).toBe(true);
		expect(notBuilt(http(503, 'not_ready'))).toBe(true);
		expect(notBuilt(http(500, 'internal'))).toBe(false);
		expect(notBuilt(null)).toBe(false);
		expect(sectionStatus(error(http(404, 'not_found')))).toMatchObject({ state: 'empty', message: NOT_BUILT });
		expect(sectionStatus(error(http(500, 'internal'))).state).toBe('error');
	});
	it('jawaban 404 server lama lewat klien sungguhan dikenali', async () => {
		const body = { schema_version: 1, kind: 'error', error: { code: 'not_found', message: 'Alamat tidak ditemukan.' } };
		const h = createHttp({ fetch: async () => new Response(JSON.stringify(body), { status: 404, headers: { 'content-type': 'application/json' } }), random: () => 0.5, sleep: async () => {} });
		const r = await h.request('/v1/analysis?loc=keputih');
		expect(r.ok).toBe(false);
		if (!r.ok) expect(notBuilt(r.failure)).toBe(true);
	});
});

describe('analysis: data simulasi terhadap kontrak', () => {
	const ids = MOCK_LOCATIONS.map((l) => l.id);
	const roseTotal = (r: WindRose): number => roseSectors(r).reduce((s, x) => s + x.n, 0) + r.calm + r.variable;

	it('semua lokasi lolos validasi tanpa perbaikan dan tidak berubah isinya', () => {
		for (const id of ids) {
			const env = raw('analysis', id);
			const g = analysis(env, id);
			expect(g.issues, id).toEqual([]);
			expect(g.value.data, id).toEqual(env.data);
		}
	}, 30_000);
	it('peluang blok sama dengan payload prakiraan pada waktu yang sama', () => {
		for (const id of ['keputih', 'malang', 'rembang']) {
			const f = raw('forecast', id).data;
			const b = data(id).blocks_3h;
			const at = byTime(b.times);
			let seen = 0;
			f.blocks_3h.times.forEach((t: number, i: number) => {
				if (at(t) < 0) return;
				seen++;
				expect(b.rain_prob[at(t)]).toBe(f.blocks_3h.rain_prob[i]);
			});
			expect(seen).toBeGreaterThan(10);
		}
	});
	it('jumlah kontingensi dan mawar angin cocok dengan n', () => {
		const a = data('keputih');
		for (const l of a.verification!.leads)
			for (const s of l.scores)
				for (const k of [s.daily, s.block]) expect(k.hits + k.misses + k.false_alarms + k.correct_negatives).toBe(k.n);
		expect(roseTotal(a.hourly.wind.rose)).toBe(a.hourly.wind.rose.n);
		expect(roseTotal(a.station!.rose)).toBe(a.station!.rose.n);
		expect(testCount(a.verification!.evaluation)).toBe(18);
	});
	it('tanpa verifikasi: tidak ada angka karangan, sebabnya tertulis', () => {
		const a = data('rembang');
		expect([a.verification, a.station, a.hourly.t_corrected, a.blocks_3h.climatology, a.inventory.observations]).toEqual([null, null, null, null, null]);
		expect(a.daily.blend.confidence.every((v) => v === null)).toBe(true);
		expect(a.notes.verification).toBeTruthy();
		expect(a.notes.station).toBeTruthy();
	});
	it('pinjaman: menyebut stasiun asal dan tidak memakai bias', () => {
		const v = data('malang').verification!;
		expect(v.basis).toBe('borrowed');
		expect(v.bias_applied).toBe(false);
		expect(v.measured_at.location_id).not.toBe('malang');
		expect(v.measured_at.distance_km).toBeGreaterThan(25);
		expect(data('malang').hourly.t_corrected).toBeNull();
	});
	it('verifikasi rusak tidak mengosongkan bagian lain; deret pendek diisi null', () => {
		const env = raw('analysis', 'keputih');
		env.data.verification = { basis: 'ngawur' };
		env.data.hourly.dew[0].length = 5;
		const g = analysis(env, 'keputih');
		expect(g.issues.length).toBeGreaterThan(0);
		expect(g.value.data.verification).toBeNull();
		expect(g.value.data.hourly.dew[0]).toHaveLength(g.value.data.hourly.times.length);
		expect(g.value.data.hourly.dew[0].at(-1)).toBeNull();
	});
	it('payload lama tanpa variabel tambahan tetap terbuka tanpa catatan kerusakan', () => {
		const env = raw('analysis', 'keputih');
		delete env.data.extra;
		for (const f of env.data.inventory.forecasts) for (const k of ['pmsl', 'gust', 'vis', 'cape', 'lcc', 'mcc', 'hcc']) delete f.filled[k];
		for (const k of ['qnh', 'gust', 'vis', 'sky']) delete env.data.inventory.observations.filled[k];
		const g = analysis(env, 'keputih');
		expect(g.issues).toEqual([]);
		expect(g.value.data.extra).toBeNull();
		expect(g.value.data.inventory.forecasts[0].filled.pmsl, 'belum ada, bukan kosong').toBeNull();
		expect(g.value.data.inventory.observations!.filled.qnh).toBeNull();
		expect(g.value.data.station).not.toBeNull();
	});
	it('variabel tambahan: CAPE tidak pernah diringkas, model tanpa variabel tetap null', () => {
		const a = data('keputih');
		const x = a.extra!;
		expect(Object.keys(x.hourly.stats)).not.toContain('cape');
		const aifs = a.model_ids.indexOf('ecmwf_aifs025_single');
		expect([...x.hourly.gust[aifs], ...x.hourly.cape[aifs], ...x.daily.vis_min[aifs]].every((v) => v === null)).toBe(true);
		expect(x.station!.recent.sky).toHaveLength(a.station!.recent.times.length);
		expect(x.check!.rows.every((r) => (r.var === 'vis') === (r.mae_cap !== null))).toBe(true);
		expect([data('rembang').extra!.station, data('rembang').extra!.check]).toEqual([null, null]);
	});
	it('variabel tambahan yang rusak tidak mengosongkan bagian lain', () => {
		const env = raw('analysis', 'keputih');
		env.data.extra = 'ngawur';
		const g = analysis(env, 'keputih');
		expect(g.issues.length).toBeGreaterThan(0);
		expect(g.value.data.extra).toBeNull();
		expect(g.value.data.verification).not.toBeNull();
	});
	it('payload lokasi lain ditolak', () => {
		expect(parseEnvelope(raw('analysis', 'keputih'), 'analysis', 'malang').ok).toBe(false);
	});
});
