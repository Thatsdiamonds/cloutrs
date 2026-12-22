<!--
  Lencana keyakinan. Nilainya selalu dari payload. Bila statusnya eksperimental,
  lencana berbingkai putus-putus dan menyebut "eksperimental" secara tertulis.
-->
<script lang="ts">
	import type { ConfidenceLabel, N } from '../api/types';
	import { pct } from '../util/format';

	interface Props {
		label: ConfidenceLabel | null;
		value?: N;
		experimental: boolean;
	}
	let { label, value = null, experimental }: Props = $props();
</script>

{#if label}
	<span class={['badge', { experimental }]} data-level={label}>
		<span class="pips" aria-hidden="true"><i></i><i></i><i></i></span>
		Keyakinan {label}{#if value !== null}<span class="v tnum">{pct(value)}</span>{/if}
		{#if experimental}<span class="x">eksperimental</span>{/if}
	</span>
{:else}
	<span class="badge none">Keyakinan belum tersedia</span>
{/if}

<style>
	.badge {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 3px 10px 3px 8px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		font-size: 13px;
		font-weight: 650;
		white-space: nowrap;
	}
	.badge.experimental {
		border-style: dashed;
	}
	.badge.none {
		border-color: var(--line-strong);
		color: var(--ink-2);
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
