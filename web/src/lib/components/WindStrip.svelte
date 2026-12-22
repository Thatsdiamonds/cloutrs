<!--
  Arah angin sebagai baris panah pada sumbu waktu timeline. Panah menunjuk ke arah tujuan angin,
  panjangnya mengikuti kecepatan menurut sumber yang sama. Angin di bawah 2 km/jam digambar
  sebagai titik: arah pada kecepatan itu tidak berarti.
-->
<script lang="ts" module>
	import type { N } from '../api/types';

	export interface WindMark {
		/** waktu nilai itu, epoch detik */
		t: number;
		/** arah asal, derajat */
		d: number;
		/** kecepatan, km/jam */
		v: N;
	}
	export interface WindRow {
		id: string;
		role: string;
		/** nama pendek untuk talang */
		short: string;
		label: string;
		marks: WindMark[];
	}
</script>

<script lang="ts">
	import { framePos, type TimeMarks } from '../util/axis';
	import { seriesVar, WIND_LIMITS, windStep, type WindStep } from '../util/series';
	import LaneRow from './LaneRow.svelte';

	interface Props {
		rows: WindRow[];
		marks: TimeMarks;
		focusId: string | null;
		primary: boolean;
	}
	let { rows, marks, focusId, primary }: Props = $props();

	const focused = $derived(focusId !== null && rows.some((r) => r.id === focusId));
	const KEY: ReadonlyArray<{ step: WindStep; text: string }> = [
		{ step: 'calm', text: `< ${WIND_LIMITS.calm}` },
		{ step: 'light', text: `${WIND_LIMITS.calm}–${WIND_LIMITS.fresh}` },
		{ step: 'fresh', text: `${WIND_LIMITS.fresh}–${WIND_LIMITS.strong}` },
		{ step: 'strong', text: `≥ ${WIND_LIMITS.strong} km/jam` }
	];
</script>

<div class="strip">
	{#each rows as r (r.id)}
		<LaneRow label={r.short} title={r.label} source={r} {marks} height={primary ? 24 : 21} dim={focused && focusId !== r.id} lead={r.role === 'blend'}>
			<i class="base"></i>
			{#each r.marks as w (w.t)}
				<i class={['mark', 'placed', windStep(w.v)]} style:left="{framePos(marks.frame, w.t)}%" style:rotate="{w.d + 180}deg" style:--c="var({seriesVar(r.id, r.role)})"></i>
			{/each}
		</LaneRow>
	{/each}
	<p class="key">
		{#each KEY as k (k.step)}<span><i class="mark {k.step}" style:--c="var(--ink-2)" style:rotate="90deg"></i>{k.text}</span>{/each}
	</p>
	<p class="how">
		Panah menunjuk ke arah tujuan angin; angka menyebut arah asalnya, jadi “dari B” bertiup ke timur. U utara, TL timur laut, T timur, TG tenggara, S selatan, BD barat daya, B barat, BL
		barat laut.
	</p>
</div>

<style>
	.strip {
		display: grid;
		gap: 2px;
		margin-top: 4px;
	}
	.base {
		position: absolute;
		inset: 50% 0 auto;
		height: 1px;
		background: var(--line);
	}
	.mark {
		background: var(--c);
		clip-path: polygon(50% 0, 100% 60%, 62% 52%, 62% 100%, 38% 100%, 38% 52%, 0 60%);
		width: 9px;
		height: var(--len);
	}
	.strip :global(.track .mark) {
		position: absolute;
		top: calc(50% - var(--len) / 2);
		margin-left: -4.5px;
	}
	.light {
		--len: 9px;
	}
	.fresh {
		--len: 14px;
	}
	.strong {
		--len: 20px;
	}
	.mark.calm {
		--len: 5px;
		width: 5px;
		border-radius: 50%;
		clip-path: none;
	}
	.strip :global(.track .mark.calm) {
		margin-left: -2.5px;
	}
	.key,
	.how {
		padding-left: var(--ax-l);
		font-size: 11.5px;
		color: var(--ink-2);
	}
	.key {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 14px;
		margin-top: 4px;
	}
	.key span {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		white-space: nowrap;
	}
</style>
