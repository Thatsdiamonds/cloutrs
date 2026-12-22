<!--
  Lencana keyakinan untuk peluang hujan harian. Tanpa label (jangkauan 'none' atau data belum ada)
  tidak ada yang digambar. Selama statusnya eksperimental, lencana berbingkai putus-putus, menyebut
  "eksperimental" secara tertulis, dan tidak menampilkan persentase: angka itu skor heuristik dan
  mudah disangka peluang benar.
-->
<script lang="ts">
	import type { ConfidenceLabel, N } from '../api/types';
	import { TERMS } from '../copy';
	import { pct } from '../util/format';

	interface Props {
		label: ConfidenceLabel | null;
		value?: N;
		experimental: boolean;
		/** hanya batang; tulisannya tetap ada untuk pembaca layar */
		compact?: boolean;
	}
	let { label, value = null, experimental, compact = false }: Props = $props();
	const text = $derived(`Keyakinan ${label}${experimental ? ` (${TERMS.experimental})` : ''}`);
</script>

{#if label}
	<span class={compact ? 'compact' : ['badge', { experimental }]} data-level={label} title={compact ? text : undefined}>
		<span class="pips" aria-hidden="true"><i></i><i></i><i></i></span>
		{#if compact}
			<span aria-hidden="true">{label}</span><span class="sr-only">{text}</span>
		{:else}
			Keyakinan {label}
			{#if experimental}
				<span class="x">{TERMS.experimental}</span>
			{:else if value !== null}
				<span class="v tnum">{pct(value)}</span>
			{/if}
		{/if}
	</span>
{/if}

<style>
	.badge {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 2px 10px 2px 8px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		font-size: 13px;
		font-weight: 650;
		white-space: nowrap;
	}
	.badge.experimental {
		border-style: dashed;
	}
	.compact {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		color: var(--ink-2);
		font-size: 12px;
		font-weight: 500;
	}
	.pips {
		display: inline-flex;
		align-items: flex-end;
		gap: 2px;
		height: 12px;
	}
	.pips i {
		width: 4px;
		border-radius: 1px;
		background: var(--line-strong);
	}
	.pips i:nth-child(1) {
		height: 5px;
	}
	.pips i:nth-child(2) {
		height: 8.5px;
	}
	.pips i:nth-child(3) {
		height: 12px;
	}
	[data-level='rendah'] .pips i:nth-child(1),
	[data-level='sedang'] .pips i:nth-child(-n + 2),
	[data-level='tinggi'] .pips i {
		background: var(--ink);
	}
	.v {
		font-weight: 500;
		color: var(--ink-2);
	}
	.x {
		padding-left: 7px;
		border-left: 1px solid var(--line-strong);
		font-weight: 500;
		color: var(--ink-2);
	}
</style>
