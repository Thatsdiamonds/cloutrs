/**
 * Pemeriksaan terhadap API asli. Hanya jalan bila CLOUT_REAL_API diisi, mis.:
 *   CLOUT_REAL_API=http://127.0.0.1:8787/v1 npx vitest run tests/real-api.test.ts
 * Gagal bila payload asli ditolak validasi atau perlu diperbaiki (ada `issues`).
 */
import { describe, expect, it } from 'vitest';
import { parseEnvelope } from '../src/lib/api/guards';
import type { GetKind } from '../src/lib/api/types';

const BASE = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.CLOUT_REAL_API;
const GLOBAL: GetKind[] = ['locations', 'map', 'alerts'];
const PER_LOC: GetKind[] = ['forecast', 'compare', 'scores', 'history', 'insights', 'ai_context', 'analysis'];
const PATH: Record<GetKind, string> = { locations: '/locations', map: '/map', alerts: '/alerts', forecast: '/forecast', compare: '/compare', scores: '/scores', history: '/history', insights: '/insights', ai_context: '/ai/context', analysis: '/analysis' };

describe.skipIf(!BASE)('API asli lolos validasi tanpa perbaikan', () => {
	it('semua endpoint, semua lokasi', async () => {
		const problems: string[] = [];
		const get = async (kind: GetKind, key: string) => {
			const res = await fetch(`${BASE}${PATH[kind]}${key ? `?loc=${key}` : ''}`);
			// rincian analisis boleh belum dibuat (503) atau belum dikenal server versi lama (404)
			if (kind === 'ai_context' && res.status === 503) return null;
			if (kind === 'analysis' && (res.status === 503 || res.status === 404)) return null;
			const g = parseEnvelope(await res.json(), kind, key);
			if (!g.ok) problems.push(`${kind}:${key} DITOLAK ${JSON.stringify(g.failure)}`);
			else if (g.issues.length) problems.push(`${kind}:${key} diperbaiki: ${g.issues.join(' | ')}`);
			return g.ok ? g.value : null;
		};
		const ids: string[] = [];
		for (const k of GLOBAL) {
			const env = await get(k, '');
			if (k === 'locations' && env) ids.push(...(env as { data: { locations: Array<{ id: string }> } }).data.locations.map((l) => l.id));
		}
		for (const id of ids) for (const k of PER_LOC) await get(k, id);
		expect(problems).toEqual([]);
		expect(ids.length).toBeGreaterThan(0);
	}, 60_000);
});
