<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { app, type RangeH, type Variable } from '../state/app.svelte';
	import SourceStatus from './SourceStatus.svelte';

	const VARIABLES: Array<{ id: Variable; label: string }> = [
		{ id: 'hujan', label: 'Hujan' },
		{ id: 'suhu', label: 'Suhu' },
		{ id: 'angin', label: 'Angin' }
	];
	const RANGES: RangeH[] = [24, 48, 72];

	const onHistory = $derived(page.url.pathname.replace(/\/$/, '').endsWith('/riwayat'));
	const list = $derived(app.locationList);

	function pickLocation(e: Event) {
		app.setLocation((e.currentTarget as HTMLSelectElement).value);
	}
	function setVariable(v: Variable) {
		app.variable = v;
		app.savePrefs();
	}
	function setRange(r: RangeH) {
		app.rangeH = r;
		app.timeIndex = null;
		app.savePrefs();
	}
	function toggleCompare() {
		app.compareModels = !app.compareModels;
		app.savePrefs();
	}
</script>

<header class="bar">
	<div class="lead">
		<a class="brand" href={resolve('/')} aria-label="Clout, halaman prakiraan">Clout</a>
		<nav aria-label="Halaman">
			<a href={resolve('/')} aria-current={onHistory ? undefined : 'page'}>Prakiraan</a>
			<a href={resolve('/riwayat')} aria-current={onHistory ? 'page' : undefined}>Riwayat</a>
		</nav>
	</div>

	<div class="controls">
		<label class="field">
			<span class="sr-only">Lokasi</span>
			<select value={app.locationId ?? ''} onchange={pickLocation} disabled={list.length === 0} aria-label="Lokasi">
				{#if list.length === 0}
					<option value="">Memuat lokasi…</option>
				{/if}
				{#each list as l (l.id)}
					<option value={l.id}>{l.name}{l.verified ? '' : ' (belum terverifikasi)'}</option>
				{/each}
			</select>
		</label>

		{#if !onHistory}
			<div class="seg" role="group" aria-label="Rentang waktu">
				{#each RANGES as r (r)}
					<button aria-pressed={app.rangeH === r} onclick={() => setRange(r)}>{r} jam</button>
				{/each}
			</div>

			<div class="seg" role="group" aria-label="Variabel">
				{#each VARIABLES as v (v.id)}
					<button aria-pressed={app.variable === v.id} onclick={() => setVariable(v.id)}>{v.label}</button>
				{/each}
			</div>

			<button class="btn toggle" aria-pressed={app.compareModels} onclick={toggleCompare}>
				<span class="lines" aria-hidden="true"></span>
				Bandingkan model
			</button>
		{/if}
	</div>

	<div class="tail">
		{#if app.started}<SourceStatus />{/if}
		<button class="btn ai" aria-expanded={app.chatOpen} aria-controls="chat" onclick={() => (app.chatOpen = !app.chatOpen)}>Tanya AI</button>
	</div>
</header>

<style>
	.bar {
		position: relative;
		z-index: 20;
		display: flex;
		align-items: center;
		gap: 16px;
		min-height: var(--topbar-h);
		padding: 8px 16px;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
	}
	.lead {
		display: flex;
		align-items: baseline;
		gap: 18px;
	}
	.brand {
		font-size: 22px;
		font-weight: 800;
		font-stretch: 118%;
		letter-spacing: -0.02em;
		color: var(--ink);
		text-decoration: none;
	}
	nav {
		display: flex;
		gap: 14px;
		font-size: 14px;
	}
	nav a {
		color: var(--ink-2);
		text-decoration: none;
		padding: 4px 0;
		border-bottom: 2px solid transparent;
		font-weight: 550;
	}
	nav a[aria-current='page'] {
		color: var(--ink);
		border-bottom-color: var(--nila);
	}
	.controls {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		flex: 1;
	}
	select {
		min-height: 32px;
		max-width: 240px;
		padding: 4px 28px 4px 10px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
		font-weight: 650;
		font-size: 14px;
	}
	.seg {
		display: inline-flex;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		overflow: hidden;
		flex: none;
	}
	.seg button {
		min-height: 30px;
		padding: 3px 11px;
		border: 0;
		border-left: 1px solid var(--line-strong);
		background: var(--surface);
		font-size: 13px;
		font-weight: 550;
		cursor: pointer;
		white-space: nowrap;
	}
	.seg button:first-child {
		border-left: 0;
	}
	.seg button[aria-pressed='true'] {
		background: var(--nila);
		color: var(--nila-ink);
	}
	.seg button:focus-visible {
		outline-offset: -2px;
	}
	.toggle {
		flex: none;
		white-space: nowrap;
	}
	.lines {
		width: 14px;
		height: 10px;
		background:
			linear-gradient(currentColor, currentColor) 0 0 / 100% 2px no-repeat,
			linear-gradient(currentColor, currentColor) 0 4px / 70% 2px no-repeat,
			linear-gradient(currentColor, currentColor) 0 8px / 85% 2px no-repeat;
	}
	.tail {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-left: auto;
		flex: none;
	}
	.ai {
		white-space: nowrap;
	}

	@media (max-width: 1100px) {
		.bar {
			flex-wrap: wrap;
			row-gap: 6px;
			padding: 6px 12px;
		}
		.controls {
			order: 3;
			flex-basis: 100%;
			overflow-x: auto;
			scrollbar-width: none;
			padding-bottom: 2px;
		}
		.controls::-webkit-scrollbar {
			display: none;
		}
	}
	@media (max-width: 760px) {
		.bar {
			column-gap: 8px;
		}
		.brand {
			font-size: 19px;
		}
		.tail {
			flex: 0 1 auto;
			min-width: 0;
		}
		.ai {
			display: none;
		}
		nav {
			gap: 10px;
			font-size: 13px;
		}
		.lead {
			gap: 12px;
		}
		select {
			max-width: 170px;
		}
	}
</style>
