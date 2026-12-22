<!-- Daftar kunci dan nilai yang rapat. -->
<script lang="ts">
	let { items }: { items: Array<[string, string | null | undefined] | null | false> } = $props();
	const shown = $derived(items.filter((x): x is [string, string | null | undefined] => !!x));
</script>

<dl class="tnum">
	{#each shown as [k, v] (k)}<div><dt>{k}</dt><dd>{v || '–'}</dd></div>{/each}
</dl>

<style>
	dl {
		margin: 0;
		font-size: 12.5px;
	}
	div {
		display: grid;
		grid-template-columns: minmax(110px, 38%) minmax(0, 1fr);
		gap: 8px;
		padding: 2px 0;
		border-bottom: 1px solid var(--line);
	}
	div:last-child {
		border-bottom: 0;
	}
	dt {
		color: var(--ink-2);
	}
	dd {
		margin: 0;
		font-weight: 550;
		overflow-wrap: anywhere;
	}
</style>
