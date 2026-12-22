import type { Envelope } from './types';
import { STALE_GRACE_S } from './types';

type AnyEnvelope = Envelope<string, unknown>;

/** Aturan kontrak: payload basi bila `now > next_update_at + 1800`. */
export function isOverdue(env: AnyEnvelope, nowS: number): boolean {
	return nowS > env.next_update_at + STALE_GRACE_S;
}

/** Umur isi payload (sejak cron membuatnya), detik, tidak pernah negatif. */
export function ageS(env: AnyEnvelope, nowS: number): number {
	return Math.max(0, Math.round(nowS - env.generated_at));
}
