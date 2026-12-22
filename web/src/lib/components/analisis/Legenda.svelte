<!-- Legenda deret: bentuk tanda mengikuti cara deretnya digambar. -->
<script lang="ts">
	interface Item {
		id: string;
		label: string;
		color: string;
		/** 'line' bawaan, 'dash', 'dot', 'ring', 'band', 'bar' */
		mark?: 'line' | 'dash' | 'dot' | 'ring' | 'band' | 'bar';
		thick?: boolean;
	}
	let { items }: { items: Item[] } = $props();
</script>

<ul class="legenda">
	{#each items as it (it.id)}<li><i class={[it.mark ?? 'line', { thick: it.thick }]} style:--c="var({it.color})" aria-hidden="true"></i>{it.label}</li>{/each}
</ul>

<style>
	.legenda {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: 12px;
		color: var(--ink-2);
	}
	li {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		white-space: nowrap;
	}
	i {
		flex: none;
		width: 14px;
		height: 2px;
		background: var(--c);
	}
	i.thick {
		height: 4px;
	}
	i.dash {
		height: 0;
		background: none;
		border-top: 2px dashed var(--c);
	}
	i.dot,
	i.ring {
		width: 8px;
		height: 8px;
		border-radius: 50%;
	}
	i.ring {
		background: var(--surface);
		border: 2px solid var(--c);
	}
	i.band {
		height: 10px;
		opacity: 0.25;
	}
	i.bar {
		width: 8px;
		height: 10px;
		border-radius: 2px 2px 0 0;
	}
</style>
