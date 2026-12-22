<!-- Pengalih jarak prakiraan; satu pilihan untuk semua bagian verifikasi, tersimpan di URL sebagai `lead`. -->
<script lang="ts">
	import type { Lead } from '../../api/types';
	import { LEAD_LABEL } from '../../util/analysis';
	import { view } from './view.svelte';

	const LEADS: Lead[] = ['d0', 'd1', 'd2'];
	let { leads = LEADS }: { leads?: readonly Lead[] } = $props();
</script>

<div class="seg" role="group" aria-label="Jarak prakiraan">
	{#each leads as l (l)}<button aria-pressed={view.lead === l} onclick={() => (view.lead = l)}>{LEAD_LABEL[l]}{l === 'd0' ? ' (tidak dipakai)' : ''}</button>{/each}
</div>

<style>
	.seg {
		display: inline-flex;
		justify-self: start;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		overflow: hidden;
	}
	button {
		padding: 3px 10px;
		border: 0;
		border-left: 1px solid var(--line-strong);
		background: var(--surface);
		font-size: 12px;
		cursor: pointer;
	}
	button:first-child {
		border-left: 0;
	}
	button[aria-pressed='true'] {
		background: var(--nila);
		color: var(--nila-ink);
	}
</style>
