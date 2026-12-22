<!-- Panel simulasi (hanya ada di build mode mock): menyalakan skenario terburuk satu per satu. -->
<script lang="ts">
	import { FAULT_LABELS, FAULTS, type Fault } from '../api/mock/backend';
	import type { GetKind } from '../api/types';
	import { app } from '../state/app.svelte';

	const KINDS: GetKind[] = ['locations', 'map', 'alerts', 'forecast', 'compare', 'scores', 'history', 'insights', 'ai_context', 'analysis'];
	const active = $derived(app.faults.faults);
	const only = $derived(app.faults.only);

	function toggle(f: Fault) {
		const next = new Set(active);
		if (next.has(f)) next.delete(f);
		else next.add(f);
		app.setFaults({ faults: next, only });
	}
	function toggleKind(k: GetKind) {
		const next = new Set<string>(only ?? []);
		if (next.has(k)) next.delete(k);
		else next.add(k);
		app.setFaults({ faults: active, only: next.size ? next : null });
	}
</script>

<button class="btn fab" popovertarget="dev-pop">Simulasi{active.size ? ` (${active.size})` : ''}</button>
<div id="dev-pop" popover class="pop">
	<h2>Simulasi galat</h2>
	<p class="muted">Tiap pilihan langsung memicu pengambilan ulang. Tersimpan di URL (<code>?fault=</code>), jadi bisa dibagikan.</p>
	<ul>
		{#each FAULTS as f (f)}
			<li>
				<label><input type="checkbox" name="fault-{f}" checked={active.has(f)} onchange={() => toggle(f)} /> <code>{f}</code> <span>{FAULT_LABELS[f]}</span></label>
			</li>
		{/each}
	</ul>
	<h3>Batasi ke payload</h3>
	<ul class="kinds">
		{#each KINDS as k (k)}
			<li>
				<label><input type="checkbox" name="only-{k}" checked={only?.has(k) ?? false} onchange={() => toggleKind(k)} /> {k}</label>
			</li>
		{/each}
	</ul>
	<p class="muted">{only ? 'Galat hanya mengenai payload yang dicentang.' : 'Tanpa centang: galat mengenai semua payload.'}</p>
	<p class="row">
		<button class="btn" onclick={() => app.setFaults({ faults: new Set(), only: null })} disabled={active.size === 0 && !only}>Matikan semua</button>
		<button class="btn" onclick={() => app.clearCache()}>Kosongkan cache</button>
		<button class="btn" onclick={() => app.refreshAll()}>Ambil ulang</button>
	</p>
	<p class="muted">Cache: {app.cacheBackend === 'idb' ? 'IndexedDB' : 'memori (IndexedDB tidak tersedia)'}</p>
</div>

<style>
	.fab {
		min-height: 22px;
		padding: 0 10px;
		font-size: 12px;
		border: 1px dashed var(--soga);
		background: var(--soga-soft);
		color: var(--soga);
	}
	.pop {
		position: fixed;
		inset: calc(var(--topbar-h) + 40px) 10px auto auto;
		width: min(380px, calc(100vw - 20px));
		max-height: 70dvh;
		overflow: auto;
		margin: 0;
		padding: 14px 16px;
		border: 1px solid var(--line-strong);
		border-radius: 6px;
		background: var(--surface);
		color: var(--ink);
		box-shadow: var(--shadow);
		font-size: 13px;
	}
	h2 {
		font-size: 15px;
	}
	h3 {
		font-size: 13px;
		margin-top: 10px;
	}
	ul {
		list-style: none;
		margin: 8px 0 0;
		padding: 0;
		display: grid;
		gap: 3px;
	}
	.kinds {
		grid-template-columns: repeat(3, 1fr);
	}
	label {
		display: flex;
		align-items: baseline;
		gap: 6px;
		cursor: pointer;
	}
	label span,
	.muted {
		color: var(--ink-2);
	}
	.muted {
		margin-top: 6px;
		font-size: 12px;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 10px;
	}
	input {
		accent-color: var(--nila);
	}
</style>
