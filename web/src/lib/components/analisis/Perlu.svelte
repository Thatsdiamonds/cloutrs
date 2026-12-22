<!-- Keterangan di dalam sebuah bagian ketika payload pelengkapnya belum ada; bagian lainnya tetap tampil. -->
<script lang="ts">
	import { describeFailure } from '../../api/failure';
	import type { PanelStatus } from '../../state/panel';
	import { app } from '../../state/app.svelte';
	import { sectionStatus } from '../../util/analysis';

	let { status, what, onretry }: { status: PanelStatus; what: string; onretry: () => void } = $props();
	const s = $derived(sectionStatus(status));
</script>

{#if s.state === 'loading'}
	<div class="skeleton kecil" aria-hidden="true"></div>
	<p class="sr-only" role="status">Memuat {what}…</p>
{:else if s.state === 'empty'}
	<p class="perlu">{what}: {s.message ?? 'belum ada data.'}</p>
{:else if s.state === 'error'}
	<p class="perlu gagal" role="alert">
		{what} tidak bisa dimuat. {s.failure ? describeFailure(s.failure) : ''}
		<button class="btn quiet" onclick={onretry} disabled={s.refreshing || !app.online}>Coba lagi</button>
	</p>
{/if}

<style>
	.kecil {
		height: 60px;
	}
	.perlu {
		padding: 8px 10px;
		border: 1px dashed var(--line-strong);
		border-radius: var(--radius);
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.gagal {
		border-style: solid;
		border-color: var(--crit);
	}
</style>
