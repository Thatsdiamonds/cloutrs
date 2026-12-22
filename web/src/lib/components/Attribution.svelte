<!-- Atribusi sumber data. Selalu tampil: BMKG mewajibkannya, begitu pula Open-Meteo dan IEM. -->
<script lang="ts">
	import { safeUrl } from '../api/guards';
	import { app } from '../state/app.svelte';
</script>

<footer class="attr narrow">
	<span class="lead">Sumber data:</span>
	{#each app.attribution as a, i (a.name)}
		{const url = $derived(a.url ? safeUrl(a.url) : null)}
		{#if i > 0}<span aria-hidden="true">·</span>{/if}
		{#if url}<a href={url} target="_blank" rel="noopener noreferrer">{a.name}</a>{:else}<span>{a.name}</span>{/if}
	{/each}
	<span class="tail">Peta dasar © OpenFreeMap, OpenMapTiles, kontributor OpenStreetMap.</span>
</footer>

<style>
	.attr {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 6px;
		padding: 3px 12px;
		border-top: 1px solid var(--line);
		background: var(--surface);
		font-size: 11.5px;
		line-height: 1.5;
		color: var(--ink-2);
	}
	.lead {
		font-weight: 650;
	}
	a {
		color: inherit;
	}
	.tail {
		margin-left: auto;
	}
	@media (max-width: 760px) {
		.tail {
			display: none; /* atribusi peta dasar tetap ada di sudut peta */
		}
	}
</style>
