<!--
  Bingkai panel. Setiap panel selalu berada di satu keadaan yang jelas:
  memuat (kerangka), siap, data lama, sebagian, kosong, atau galat dengan tombol coba lagi.
  Galat render di dalam panel ditangkap di sini, tidak merambat ke halaman.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { describeFailure } from '../api/failure';
	import type { PanelStatus } from '../state/panel';
	import { app } from '../state/app.svelte';
	import { fmtAgo, fmtIn } from '../util/time';

	interface Props {
		title: string;
		status: PanelStatus;
		onretry: () => void;
		children: Snippet;
		/** tambahan di kanan judul */
		aside?: Snippet;
		emptyText?: string;
		/** tinggi kerangka saat memuat */
		skeleton?: string;
		id?: string;
	}
	let { title, status, onretry, children, aside, emptyText = 'Belum ada data untuk ditampilkan.', skeleton = '160px', id }: Props = $props();

	const hasData = $derived(status.state === 'ready' || status.state === 'stale' || status.state === 'degraded');
	const retryIn = $derived(status.failure && status.dueAt > app.now ? fmtIn(status.dueAt - app.now) : null);

	function crashed(e: unknown) {
		console.error(`[panel:${title}]`, e);
	}

	/** judul untuk dipakai di tengah kalimat: huruf pertama saja yang dikecilkan, nama tempat tetap utuh */
	const lower = $derived(title.charAt(0).toLowerCase() + title.slice(1));
</script>

<section class="panel" aria-labelledby={id ? `${id}-h` : undefined} aria-busy={status.state === 'loading'}>
	<header>
		<h2 id={id ? `${id}-h` : undefined}>{title}</h2>
		{#if status.refreshing && hasData}
			<span class="spin" role="status" aria-label="Memperbarui"></span>
		{/if}
		{#if aside}<div class="aside">{@render aside()}</div>{/if}
	</header>

	{#if status.state === 'stale'}
		<p class="note stale" role="status">
			<span class="mark" aria-hidden="true">◷</span>
			<span>
				<strong>Data lama</strong>, dibuat {status.ageS !== null ? fmtAgo(status.ageS) : 'sebelumnya'}.
				{#if status.staleReason === 'refresh_failed' && status.failure}
					{describeFailure(status.failure)}
					{#if !app.online}Perangkat sedang tanpa koneksi.{:else if retryIn}Mencoba lagi {retryIn}.{/if}
				{:else if status.staleReason === 'server_stale'}
					{status.message ?? 'Server belum mendapat data baru dari sumbernya.'}
				{:else}
					Pembaruan dari server terlambat.
				{/if}
			</span>
			<button class="btn quiet" onclick={onretry} disabled={status.refreshing || !app.online}>Coba lagi</button>
		</p>
	{:else if status.state === 'degraded'}
		<p class="note partial" role="status">
			<span class="mark" aria-hidden="true">◐</span>
			<span>
				{#if status.message}{status.message}{/if}
				{#if status.repaired}Sebagian nilai dari server tidak lengkap dan dikosongkan.{/if}
				{#if !status.message && !status.repaired}Sebagian sumber data tidak tersedia.{/if}
			</span>
		</p>
	{/if}

	{#if status.state === 'loading'}
		<div class="skeleton" style:height={skeleton} aria-hidden="true"></div>
		<p class="sr-only" role="status">Memuat {lower}…</p>
	{:else if status.state === 'error'}
		<div class="state error" role="alert">
			<p class="state-title">Tidak bisa memuat {lower}</p>
			<p>
				{status.failure ? describeFailure(status.failure) : 'Terjadi galat.'}
				{#if !app.online}Perangkat sedang tanpa koneksi dan belum ada salinan tersimpan.{:else if retryIn}Mencoba lagi otomatis {retryIn}.{/if}
			</p>
			<button class="btn" onclick={onretry} disabled={status.refreshing || !app.online}>
				{status.refreshing ? 'Mencoba…' : 'Coba lagi'}
			</button>
		</div>
	{:else if status.state === 'empty'}
		<div class="state">
			<p>{status.message ?? emptyText}</p>
			<button class="btn quiet" onclick={onretry} disabled={status.refreshing}>Periksa lagi</button>
		</div>
	{:else}
		<svelte:boundary onerror={crashed}>
			<div class={['body', { dim: status.refreshing && status.state === 'stale' }]}>
				{@render children()}
			</div>
			{#snippet failed(_error, reset)}
				<div class="state error" role="alert">
					<p class="state-title">Panel ini gagal ditampilkan</p>
					<p>Bagian lain tetap berjalan. Datanya aman; hanya tampilannya yang bermasalah.</p>
					<button class="btn" onclick={reset}>Tampilkan ulang</button>
				</div>
			{/snippet}
		</svelte:boundary>
	{/if}
</section>

<style>
	.panel {
		padding: 14px 20px 18px;
		border-top: 1px solid var(--line);
		min-width: 0;
	}
	.panel:first-child {
		border-top: 0;
	}
	header {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 28px;
		margin-bottom: 10px;
	}
	h2 {
		font-size: 13px;
		font-weight: 650;
		font-stretch: 108%;
		letter-spacing: 0.01em;
		color: var(--ink-2);
	}
	.aside {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.spin {
		width: 12px;
		height: 12px;
		border: 2px solid var(--line-strong);
		border-top-color: var(--nila);
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	.note {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding: 8px 10px;
		margin-bottom: 12px;
		border-radius: var(--radius);
		font-size: 13px;
		line-height: 1.4;
	}
	.note .btn {
		margin-left: auto;
		min-height: 24px;
		white-space: nowrap;
	}
	.note.stale {
		background: var(--warn-soft);
	}
	.note.partial {
		background: var(--surface-2);
		color: var(--ink-2);
	}
	.mark {
		font-size: 14px;
		line-height: 1.3;
	}
	.state {
		display: grid;
		justify-items: start;
		gap: 8px;
		padding: 16px;
		border: 1px dashed var(--line-strong);
		border-radius: var(--radius);
		font-size: 14px;
		color: var(--ink-2);
	}
	.state.error {
		border-style: solid;
		border-color: var(--crit);
		background: var(--crit-soft);
		color: var(--ink);
	}
	.state-title {
		font-weight: 650;
		color: var(--ink);
	}
	.body {
		margin: 0; /* ekstensi peramban tertentu memberi margin pada kelas bernama umum ini */
		min-width: 0;
		transition: opacity var(--dur-2) var(--ease-out);
	}
	/* isi yang menggantikan kerangka masuk berangsur; tinggi kerangka sudah mendekati tinggi isinya */
	@starting-style {
		.body {
			opacity: 0;
		}
	}
	.body.dim {
		opacity: 0.6;
	}
</style>
