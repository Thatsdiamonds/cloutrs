/**
 * Menurunkan satu status tampilan untuk sebuah panel dari keadaan sumbernya.
 * Setiap panel selalu berada tepat di satu keadaan; tidak ada keadaan "kosong diam-diam".
 */
import type { Failure } from '../api/failure';
import { ageS, isOverdue } from '../api/freshness';
import type { ResourceView } from '../api/resource';
import type { Envelope, GetKind } from '../api/types';

export type PanelState = 'loading' | 'ready' | 'stale' | 'degraded' | 'empty' | 'error';
export type StaleReason = 'refresh_failed' | 'overdue' | 'server_stale';

export interface PanelStatus {
	state: PanelState;
	refreshing: boolean;
	failure: Failure | null;
	staleReason: StaleReason | null;
	/** umur isi payload, detik */
	ageS: number | null;
	generatedAt: number | null;
	offsetS: number;
	/** kalimat dari server (health.message) */
	message: string | null;
	/** validasi memperbaiki sesuatu */
	repaired: boolean;
	dueAt: number;
	breakerOpen: boolean;
}

export function panelStatus<K extends GetKind>(
	view: ResourceView<K>,
	nowS: number,
	isEmpty?: (env: NonNullable<ResourceView<K>['snap']>['env']) => boolean
): PanelStatus {
	const snap = view.snap;
	const base = {
		refreshing: view.busy,
		failure: view.failure,
		dueAt: view.dueAt,
		breakerOpen: view.breakerOpen
	};
	if (!snap) {
		return {
			...base,
			state: view.failure && !view.busy ? 'error' : view.failure ? 'error' : 'loading',
			staleReason: null,
			ageS: null,
			generatedAt: null,
			offsetS: 25200,
			message: null,
			repaired: false
		};
	}
	const env = snap.env as Envelope<string, unknown>;
	const overdue = isOverdue(env, nowS);
	const staleReason: StaleReason | null = view.failure
		? 'refresh_failed'
		: env.health.state === 'stale'
			? 'server_stale'
			: overdue
				? 'overdue'
				: null;
	let state: PanelState;
	if (env.health.state === 'empty' || (isEmpty && isEmpty(snap.env))) state = 'empty';
	else if (staleReason) state = 'stale';
	else if (env.health.state === 'degraded' || snap.issues.length > 0) state = 'degraded';
	else state = 'ready';
	return {
		...base,
		state,
		staleReason: state === 'stale' || state === 'empty' ? staleReason : null,
		ageS: ageS(env, nowS),
		generatedAt: env.generated_at,
		offsetS: env.utc_offset_s,
		message: env.health.message,
		repaired: snap.issues.length > 0
	};
}
