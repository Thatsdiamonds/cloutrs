<!-- Bilah atas: halaman, lokasi, rentang, variabel, status data. Diawali tautan lompat untuk papan ketik. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { Coverage } from '../api/types';
	import { COVERAGE } from '../copy';
	import { registerShortcuts } from '../keys';
	import { app, type RangeH, type Variable } from '../state/app.svelte';
	import { mergeSearch } from '../util/urlstate';
	import SourceStatus from './SourceStatus.svelte';

	const VARIABLES: Array<{ id: Variable; label: string }> = [
		{ id: 'hujan', label: 'Hujan' },
		{ id: 'suhu', label: 'Suhu' },
		{ id: 'angin', label: 'Angin' }
	];
	const RANGES: RangeH[] = [24, 48, 72];

	const path = $derived(page.url.pathname.replace(/\/$/, ''));
	const onHistory = $derived(path.endsWith('/riwayat'));
	const onAnalysis = $derived(path.endsWith('/analisis'));
	/** pengatur rentang dan variabel hanya berlaku di halaman peta */
	const onMap = $derived(!onHistory && !onAnalysis);
	const list = $derived(app.locationList);
	const query = $derived(mergeSearch('', app.urlParams));
	/** Tingkat jangkauan menjadi judul kelompok, supaya nama lokasi di pemilih yang tertutup selalu utuh. */
	const TIERS: Coverage[] = ['observed', 'derived', 'none'];
	const groups = $derived(TIERS.map((tier) => ({ tier, items: list.filter((l) => l.coverage === tier) })).filter((g) => g.items.length > 0));

	/** garis tiap model hanya ada di perbandingan, jadi sakelarnya baru "menyala" bila perbandingan terbuka */
	const linesOn = $derived(app.picked && app.compareModels);

	let select = $state<HTMLSelectElement | null>(null);

	/** Memindahkan fokus ke sebuah wilayah halaman, supaya Tab berikutnya melanjutkan dari sana. */
	function jump(selector: string, fallback = 'main') {
		const el = document.querySelector<HTMLElement>(selector) ?? document.querySelector<HTMLElement>(fallback);
		if (!el) return;
		if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
		el.focus();
	}
	const jumpDetails = () => jump(onMap ? 'aside.side .panels' : 'main > .page');

	onMount(() =>
		registerShortcuts([
			{ id: 'umum.lokasi', keys: '/', label: 'Pindah ke pemilih lokasi', group: 'umum', order: 1, run: () => select?.focus() },
			{ id: 'umum.rincian', keys: 'd', label: 'Lompat ke rincian', group: 'umum', order: 2, run: jumpDetails }
		])
	);

	function pickLocation(e: Event) {
		app.setLocation((e.currentTarget as HTMLSelectElement).value);
	}
	function setVariable(v: Variable) {
		app.variable = v;
		app.savePrefs();
	}
	function setRange(r: RangeH) {
		app.rangeH = r;
		// waktu terpilih dipertahankan selama masih di dalam rentang yang baru
		const times = app.map?.data?.times;
		if (times?.length && app.cursorT !== null && app.cursorT > times[app.mapWindow.hi]) app.cursorT = null;
		app.savePrefs();
	}
	function toggleLines() {
		app.compareModels = !linesOn;
		app.savePrefs();
		if (!app.picked) app.revealCompare(); // belum ada perbandingan: buka dulu, supaya akibatnya terlihat
	}
</script>

<header class="bar">
	<div class="skips">
		<button class="btn" onclick={jumpDetails}>{onMap ? 'Lompat ke rincian' : 'Lompat ke isi'}</button>
		{#if onMap}<button class="btn" onclick={() => jump('.maplibregl-canvas', '.mapcol')}>Lompat ke peta</button>{/if}
	</div>
	<div class="lead">
		<a class="brand" href="{resolve('/')}{query}" aria-label="Clout, halaman prakiraan">Clout</a>
		<nav aria-label="Halaman">
			<a href="{resolve('/')}{query}" aria-current={onMap ? 'page' : undefined}>Prakiraan</a>
			<a href="{resolve('/analisis')}{query}" aria-current={onAnalysis ? 'page' : undefined}>Analisis</a>
			<a href="{resolve('/riwayat')}{query}" aria-current={onHistory ? 'page' : undefined}>Riwayat</a>
		</nav>
	</div>

	<div class="controls">
		<label class="field">
			<span class="sr-only">Lokasi</span>
			<select name="lokasi" bind:this={select} value={app.locationId ?? ''} onchange={pickLocation} disabled={list.length === 0} aria-label="Lokasi">
				{#if list.length === 0}
					<option value="">Memuat lokasi…</option>
				{/if}
				{#each groups as g (g.tier)}
					<optgroup label={COVERAGE[g.tier].label}>
						{#each g.items as l (l.id)}<option value={l.id}>{l.name}</option>{/each}
					</optgroup>
				{/each}
			</select>
		</label>

		{#if onMap}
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

			<button
				class="btn toggle"
				aria-pressed={linesOn}
				title={app.picked ? 'Tampilkan atau sembunyikan garis tiap model di perbandingan' : 'Membuka perbandingan dengan garis tiap model'}
				onclick={toggleLines}
			>
				<span class="lines" aria-hidden="true"></span>
				Garis tiap model
			</button>
		{/if}
	</div>

	<div class="tail">
		{#if app.started}<SourceStatus />{/if}
		<button id="ai-open" class="btn ai" aria-expanded={app.chatOpen} aria-controls="chat" onclick={() => (app.chatOpen = !app.chatOpen)}>Tanya AI</button>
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
	/* tautan lompat: baru terlihat ketika mendapat fokus, dan menutupi bilah tanpa menggeser isinya */
	.skips {
		position: absolute;
		left: 12px;
		top: 50%;
		z-index: 1;
		display: flex;
		gap: 6px;
		transform: translateY(-50%);
	}
	.skips:not(:focus-within) {
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.skips .btn {
		border-color: var(--nila);
		box-shadow: var(--shadow);
		white-space: nowrap;
	}
	.controls {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		flex: 1;
	}
	/* pemilih lokasi yang menyempit lebih dulu, supaya kontrol lain tidak menindih pil status */
	.field {
		flex: 0 1 240px;
		min-width: 130px;
	}
	select {
		width: 100%;
		min-height: 32px;
		text-overflow: ellipsis;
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
		outline-offset: -3px;
	}
	/* cincin fokus tetap terbaca di atas latar terpilih */
	.seg button[aria-pressed='true']:focus-visible {
		outline-color: var(--nila-ink);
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

	/* layar 1366: sela dirapatkan supaya nama lokasi di pemilih tetap utuh */
	@media (min-width: 1101px) and (max-width: 1440px) {
		.lead {
			gap: 12px;
		}
		nav {
			gap: 10px;
		}
		.controls {
			gap: 8px;
		}
		.seg button {
			padding-inline: 8px;
		}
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
		.field {
			flex: none;
			max-width: 170px;
		}
	}
</style>
