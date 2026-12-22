<!--
  Kerangka aplikasi: bilah atas, isi halaman di dalam pembatas galat tingkat atas,
  dan atribusi yang selalu tampil. Laci AI dan panel simulasi dimuat malas.
  Di sini juga dipasang perutean papan ketik, panel bantuan pintasan, dan penulisan keadaan ke URL.
-->
<script lang="ts">
	import '../app.css';
	import { onMount, type Component, type Snippet } from 'svelte';
	import { dev } from '$app/env';
	import { goto } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import Attribution from '../lib/components/Attribution.svelte';
	import ShortcutHelp from '../lib/components/ShortcutHelp.svelte';
	import TopBar from '../lib/components/TopBar.svelte';
	import { HELP } from '../lib/copy';
	import { installKeyRouter, registerShortcut } from '../lib/keys';
	import { registerServiceWorker } from '../lib/pwa';
	import { app, IS_MOCK } from '../lib/state/app.svelte';
	import { mergeSearch } from '../lib/util/urlstate';

	let { children }: { children: Snippet } = $props();
	let startError = $state<string | null>(null);
	let Chat = $state.raw<Component | null>(null);
	let chatFailed = $state(false);
	let DevPanel = $state.raw<Component | null>(null);

	onMount(() => {
		window.__cloutBooted = true;
		document.getElementById('boot')?.remove();
		app.start().catch((e) => {
			console.error('[clout] gagal memulai', e);
			startError = e instanceof Error ? e.message : String(e);
		});
		if (!dev) registerServiceWorker();
		if (__API_MOCK__) {
			void import('../lib/components/DevPanel.svelte').then((m) => (DevPanel = m.default)).catch((e) => console.warn('[simulasi] panel gagal dimuat', e));
		}

		const removeRouter = installKeyRouter(window);
		const removeHelp = registerShortcut({
			id: 'umum.bantuan',
			keys: '?',
			label: HELP.open,
			group: 'umum',
			order: 99,
			run: () => (app.helpOpen = !app.helpOpen)
		});
		return () => {
			removeRouter();
			removeHelp();
		};
	});

	// Keadaan tampilan (lokasi, waktu terpilih, tempat yang diklik) ditulis ke URL dengan mengganti
	// entri riwayat, tidak menambahnya. Ditunda sebentar supaya menggeser slider tidak menulis URL
	// puluhan kali, dan tidak ditulis sama sekali selama pemutaran berjalan.
	$effect(() => {
		if (!app.started) return;
		const params = app.urlParams;
		const at = page.url; // navigasi antarhalaman menghapus query; baca ulang supaya ditulis lagi
		// menulis URL membatalkan perpindahan halaman yang masih memuat; efek ini berjalan lagi sesudahnya
		if (app.playing || navigating.to) return;
		const timer = setTimeout(() => {
			const next = mergeSearch(location.search, params);
			if (next === location.search || location.pathname !== at.pathname) return;
			goto(`${location.pathname}${next}${location.hash}`, { shallow: true, replace: true, state: page.state }).catch(() => {
				/* URL tidak bisa ditulis (mis. navigasi lain sedang berjalan): keadaan tetap ada di memori */
			});
		}, 150);
		return () => clearTimeout(timer);
	});

	// laci AI baru diunduh ketika pertama kali dibuka
	$effect(() => {
		if (!app.chatOpen || Chat || chatFailed) return;
		import('../lib/components/ChatDrawer.svelte')
			.then((m) => (Chat = m.default))
			.catch((e) => {
				console.warn('[ai] laci gagal dimuat', e);
				chatFailed = true;
			});
	});

	function crashed(e: unknown) {
		console.error('[clout] halaman gagal ditampilkan', e);
	}
</script>

<div class="app">
	<TopBar />
	{#if IS_MOCK}
		<div class="banner mock">
			<span role="status">Mode simulasi: semua angka di layar ini buatan, bukan prakiraan sungguhan.</span>
			{#if DevPanel && app.started}
				<svelte:boundary onerror={crashed}>
					<DevPanel />
					{#snippet failed()}{/snippet}
				</svelte:boundary>
			{/if}
		</div>
	{/if}
	{#if app.started && !app.online}
		<p class="banner offline" role="status">Tidak ada koneksi internet. Menampilkan data tersimpan terakhir; pembaruan berlanjut otomatis saat koneksi kembali.</p>
	{/if}

	<main>
		{#if startError}
			<div class="fatal" role="alert">
				<h1>Clout tidak bisa dimulai</h1>
				<p>{startError}</p>
				<button class="btn primary" onclick={() => location.reload()}>Muat ulang</button>
			</div>
		{:else if !app.started}
			<p class="starting" role="status">Menyiapkan…</p>
		{:else}
			<svelte:boundary onerror={crashed}>
				{@render children()}
				{#snippet failed(_error, reset)}
					<div class="fatal" role="alert">
						<h1>Halaman ini gagal ditampilkan</h1>
						<p>Data tersimpan Anda aman. Coba tampilkan ulang; bila masih gagal, muat ulang aplikasi.</p>
						<p class="actions">
							<button class="btn primary" onclick={reset}>Tampilkan ulang</button>
							<button class="btn" onclick={() => location.reload()}>Muat ulang aplikasi</button>
						</p>
					</div>
				{/snippet}
			</svelte:boundary>
		{/if}
	</main>

	<div class="foot">
		<Attribution />
		<button class="keys-btn narrow" aria-haspopup="dialog" aria-label={HELP.open} onclick={() => (app.helpOpen = true)}>
			{HELP.button} <kbd aria-hidden="true">?</kbd>
		</button>
	</div>
</div>

<ShortcutHelp bind:open={app.helpOpen} />

{#if app.started}
	{#if Chat}
		<svelte:boundary onerror={crashed}>
			<Chat />
			{#snippet failed()}{/snippet}
		</svelte:boundary>
	{:else if app.chatOpen && chatFailed}
		<div class="chat-failed" role="alert">
			Laci AI tidak bisa dimuat.
			<button class="btn quiet" onclick={() => ((chatFailed = false), (app.chatOpen = true))}>Coba lagi</button>
			<button class="btn quiet" onclick={() => (app.chatOpen = false)}>Tutup</button>
		</div>
	{/if}
{/if}

<style>
	.app {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100dvh;
		min-height: 0;
		overflow: clip; /* tata letak setinggi layar: hanya panel di dalamnya yang menggulung */
	}
	main {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	.banner {
		padding: 4px 14px;
		font-size: 12.5px;
		text-align: center;
	}
	.banner.mock {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 2px 12px;
		background: var(--soga-soft);
		color: var(--soga);
		border-bottom: 1px dashed var(--soga);
		font-weight: 600;
	}
	.banner.offline {
		background: var(--warn-soft);
		border-bottom: 1px solid var(--line);
	}
	.starting {
		margin: auto;
		color: var(--ink-2);
	}
	.fatal {
		margin: auto;
		max-width: 460px;
		padding: 24px;
		display: grid;
		gap: 10px;
		justify-items: start;
	}
	.fatal h1 {
		font-size: 20px;
		font-stretch: 110%;
	}
	.actions {
		display: flex;
		gap: 8px;
	}
	.foot {
		display: flex;
		align-items: stretch;
		min-width: 0;
	}
	.foot :global(.attr) {
		flex: 1;
		min-width: 0;
	}
	.keys-btn {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 0 12px;
		border: 0;
		border-top: 1px solid var(--line);
		border-left: 1px solid var(--line);
		background: var(--surface);
		color: var(--ink-2);
		font-size: 11.5px;
		font-weight: 600;
		cursor: pointer;
		transition:
			background-color var(--dur-1) var(--ease-out),
			color var(--dur-1) var(--ease-out);
	}
	.keys-btn:hover {
		background: var(--surface-2);
		color: var(--ink);
	}
	.keys-btn:active {
		background: var(--nila-soft);
	}
	.keys-btn:focus-visible {
		outline-offset: -2px;
	}
	.keys-btn kbd {
		min-width: 1.5em;
		padding: 0 4px;
		font-size: 11px;
		line-height: 1.4;
	}
	@media (max-width: 760px) {
		.keys-btn {
			display: none; /* tanpa papan ketik fisik pintasan tidak berguna */
		}
	}
	.chat-failed {
		position: fixed;
		right: 12px;
		bottom: 40px;
		z-index: 30;
		padding: 8px 12px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
		box-shadow: var(--shadow);
		font-size: 13px;
	}
</style>
