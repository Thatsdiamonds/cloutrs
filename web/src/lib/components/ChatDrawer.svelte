<!--
  Laci "Tanya AI". Konteks yang dikirim ke model terlihat sebagai chip "konteks aktif".
  - Bila server menyatakan AI belum dipasang, kolom isian dimatikan dan alasannya ditulis.
  - Pertanyaan yang gagal terkirim tidak pernah hilang: tetap ada di percakapan dengan tombol
    kirim ulang dan sunting; draf yang belum dikirim disimpan per sesi.
  - Percakapan dipisah per lokasi, karena konteksnya berbeda.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { describeFailure, isRetryable, type Failure } from '../api/failure';
	import type { AiTurn } from '../api/types';
	import { app } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';

	interface Turn {
		id: number;
		question: string;
		state: 'sending' | 'done' | 'failed';
		answer?: string;
		model?: string;
		failure?: Failure;
		/** epoch ms; kirim ulang baru boleh sesudahnya (Retry-After) */
		retryAt?: number;
	}
	const DRAFT_KEY = 'clout:ai-draft';
	const MAX_LEN = 600;
	const HISTORY_TURNS = 4;

	let threads = $state<Record<string, Turn[]>>({});
	let draft = $state(readDraft());
	let notConfigured = $state(false); // server menjawab ai_not_configured saat ditanya
	let clock = $state(Date.now());
	let seq = 0;
	let inFlight: AbortController | null = null;
	let input = $state<HTMLTextAreaElement | null>(null);
	let scroller = $state<HTMLDivElement | null>(null);

	const locId = $derived(app.locationId ?? '');
	const turns = $derived(threads[locId] ?? []);
	const busy = $derived(turns.some((t) => t.state === 'sending'));
	const ctxStatus = $derived(panelStatus(app.aiContext.view, app.now));
	const ctx = $derived(app.aiContext.data);
	const configured = $derived(!notConfigured && ctx?.configured !== false);
	const canType = $derived(configured && !!app.locationId);

	function readDraft(): string {
		try {
			return sessionStorage.getItem(DRAFT_KEY) ?? '';
		} catch {
			return '';
		}
	}
	$effect(() => {
		try {
			if (draft) sessionStorage.setItem(DRAFT_KEY, draft);
			else sessionStorage.removeItem(DRAFT_KEY);
		} catch {
			/* penyimpanan diblokir: draf hanya hidup selama tab ini */
		}
	});

	// fokus ke kolom isian setiap kali laci dibuka
	$effect(() => {
		if (app.chatOpen) void tick().then(() => input?.focus());
	});

	function patch(loc: string, id: number, change: Partial<Turn>) {
		threads = { ...threads, [loc]: (threads[loc] ?? []).map((t) => (t.id === id ? { ...t, ...change } : t)) };
	}

	async function send(loc: string, turn: Turn) {
		const history: AiTurn[] = (threads[loc] ?? [])
			.filter((t) => t.state === 'done' && t.answer && t.id !== turn.id)
			.slice(-HISTORY_TURNS)
			.flatMap((t) => [
				{ role: 'user' as const, content: t.question },
				{ role: 'assistant' as const, content: t.answer ?? '' }
			]);
		patch(loc, turn.id, { state: 'sending', failure: undefined, retryAt: undefined });
		void tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }));
		const ac = new AbortController();
		inFlight = ac;
		const r = await app.client.ask({ location_id: loc, question: turn.question, history }, { signal: ac.signal });
		if (inFlight === ac) inFlight = null;
		if (r.ok) {
			patch(loc, turn.id, { state: 'done', answer: r.answer.answer, model: r.answer.model });
		} else {
			const f = r.failure;
			if (f.type === 'http' && f.code === 'ai_not_configured') notConfigured = true;
			const wait = f.type === 'http' && f.retryAfterS ? f.retryAfterS : 0;
			patch(loc, turn.id, { state: 'failed', failure: f, retryAt: wait > 0 ? Date.now() + wait * 1000 : undefined });
			if (wait > 0) setTimeout(() => (clock = Date.now()), wait * 1000 + 50);
		}
		clock = Date.now();
		void tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }));
	}

	function submit(e?: Event) {
		e?.preventDefault();
		const q = draft.trim();
		if (!q || busy || !canType) return;
		const turn: Turn = { id: ++seq, question: q, state: 'sending' };
		threads = { ...threads, [locId]: [...turns, turn] };
		draft = '';
		void send(locId, turn);
	}

	function edit(t: Turn) {
		// kembalikan ke kolom isian tanpa menimpa draf yang sedang ditulis
		draft = draft.trim() ? `${draft}\n${t.question}` : t.question;
		threads = { ...threads, [locId]: turns.filter((x) => x.id !== t.id) };
		void tick().then(() => input?.focus());
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) submit(e);
	}

	function close() {
		app.chatOpen = false;
	}

	function failText(f: Failure): string {
		if (f.type === 'aborted') return 'Dibatalkan.';
		if (f.type === 'http' && f.code === 'ai_not_configured') return 'AI belum dipasang di server ini.';
		if (f.type === 'http' && f.status === 429) return 'Terlalu banyak pertanyaan dalam waktu singkat.';
		if (f.type === 'timeout') return 'Model AI terlalu lama menjawab.';
		return describeFailure(f);
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape' && app.chatOpen) close();
	}}
/>

{#if app.chatOpen}
	<aside id="chat" class="drawer" aria-label="Tanya AI">
		<header>
			<h2>Tanya AI</h2>
			<span class="where">{app.locationName(app.locationId)}</span>
			<button class="btn quiet" onclick={close} aria-label="Tutup laci AI">Tutup</button>
		</header>

		<section class="ctx" aria-label="Konteks aktif">
			<h3>Konteks aktif</h3>
			{#if ctxStatus.state === 'loading'}
				<p class="muted" role="status">Memuat konteks…</p>
			{:else if ctxStatus.state === 'error'}
				<p class="muted" role="alert">
					Konteks tidak bisa dimuat. {ctxStatus.failure ? describeFailure(ctxStatus.failure) : ''}
					<button class="btn quiet" onclick={app.aiContext.retry} disabled={ctxStatus.refreshing}>Coba lagi</button>
				</p>
			{:else if ctx && ctx.chips.length > 0}
				<ul class="chips">
					{#each ctx.chips as c, i (i)}
						<li><span>{c.label}</span><strong>{c.value}</strong></li>
					{/each}
				</ul>
				<p class="muted small">Hanya butir di atas yang dikirim ke model sebagai bahan jawaban{ctxStatus.state === 'stale' ? '. Konteks ini data lama' : ''}.</p>
			{:else}
				<p class="muted">Belum ada konteks untuk lokasi ini.</p>
			{/if}
		</section>

		<div class="log" bind:this={scroller} aria-live="polite">
			{#if turns.length === 0}
				<p class="muted hint">
					Tanyakan hal seputar prakiraan lokasi ini, misalnya kapan hujan paling mungkin atau model mana yang paling tepat belakangan ini. Jawaban AI adalah penjelasan dari angka di atas, bukan prakiraan
					baru.
				</p>
			{/if}
			{#each turns as t (t.id)}
				<div class="q"><p>{t.question}</p></div>
				{#if t.state === 'sending'}
					<div class="a pending" role="status">
						<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span> Menunggu jawaban…
						<button class="btn quiet" onclick={() => inFlight?.abort()}>Batalkan</button>
					</div>
				{:else if t.state === 'done'}
					<div class="a">
						<p class="text">{t.answer}</p>
						{#if t.model}<p class="by">Dijawab oleh {t.model}</p>{/if}
					</div>
				{:else if t.failure}
					{const waitS = $derived(t.retryAt && t.retryAt > clock ? Math.ceil((t.retryAt - clock) / 1000) : 0)}
					<div class="a failed" role="alert">
						<p>
							<strong>Belum terjawab.</strong>
							{failText(t.failure)}
							{#if waitS > 0}Coba lagi sekitar {waitS} detik lagi.{/if}
							Pertanyaan Anda masih tersimpan.
						</p>
						<p class="row">
							{#if isRetryable(t.failure) || t.failure.type === 'aborted'}
								<button class="btn" onclick={() => send(locId, t)} disabled={busy || waitS > 0 || !configured}>Kirim ulang</button>
							{/if}
							<button class="btn quiet" onclick={() => edit(t)} disabled={busy}>Sunting pertanyaan</button>
						</p>
					</div>
				{/if}
			{/each}
		</div>

		<form class="ask" onsubmit={submit}>
			{#if !configured}
				<p class="off" role="status">
					<strong>AI belum dipasang.</strong> Server ini belum punya kunci penyedia AI, jadi pertanyaan belum bisa dijawab. Semua angka prakiraan di halaman tetap berfungsi tanpa AI.
					{#if notConfigured}
						<button type="button" class="btn quiet" onclick={() => ((notConfigured = false), app.aiContext.retry())}>Periksa lagi</button>
					{/if}
				</p>
			{/if}
			<label class="sr-only" for="chat-q">Pertanyaan untuk AI</label>
			<textarea
				id="chat-q"
				bind:this={input}
				bind:value={draft}
				rows="2"
				maxlength={MAX_LEN}
				placeholder={canType ? 'Tulis pertanyaan…' : 'AI belum tersedia'}
				disabled={!canType}
				onkeydown={onKey}
			></textarea>
			<div class="send">
				<span class="muted small tnum">{draft.length}/{MAX_LEN} · Enter untuk kirim</span>
				<button class="btn primary" type="submit" disabled={!canType || busy || draft.trim() === ''}>{busy ? 'Mengirim…' : 'Kirim'}</button>
			</div>
		</form>
	</aside>
{/if}

<style>
	.drawer {
		position: fixed;
		top: var(--topbar-h);
		right: 0;
		bottom: 0;
		z-index: 20;
		width: min(420px, 100vw);
		display: flex;
		flex-direction: column;
		background: var(--surface);
		border-left: 1px solid var(--line-strong);
		box-shadow: var(--shadow);
	}
	header {
		display: flex;
		align-items: baseline;
		gap: 10px;
		padding: 10px 14px 8px;
		border-bottom: 1px solid var(--line);
	}
	h2 {
		font-size: 16px;
		font-stretch: 110%;
	}
	.where {
		flex: 1;
		min-width: 0;
		font-size: 13px;
		color: var(--ink-2);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ctx {
		padding: 10px 14px;
		border-bottom: 1px solid var(--line);
		background: var(--surface-2);
		max-height: 32%;
		overflow-y: auto;
	}
	h3 {
		font-size: 12px;
		font-weight: 650;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--ink-2);
		margin-bottom: 6px;
	}
	.chips {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin: 0;
		padding: 0;
	}
	.chips li {
		display: inline-flex;
		gap: 6px;
		padding: 2px 8px;
		border: 1px solid var(--line-strong);
		border-radius: 999px;
		background: var(--surface);
		font-size: 12.5px;
	}
	.chips span {
		color: var(--ink-2);
	}
	.chips strong {
		font-weight: 650;
	}
	.muted {
		color: var(--ink-2);
		font-size: 13px;
	}
	.small {
		font-size: 12px;
		margin-top: 6px;
	}
	.log {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 12px 14px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.hint {
		margin: auto 0;
	}
	.q {
		align-self: flex-end;
		max-width: 88%;
		padding: 7px 11px;
		border-radius: 12px 12px 2px 12px;
		background: var(--nila);
		color: var(--nila-ink);
		font-size: 14px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.a {
		align-self: flex-start;
		max-width: 94%;
		padding: 8px 11px;
		border: 1px solid var(--line);
		border-radius: 12px 12px 12px 2px;
		font-size: 14px;
	}
	.a .text {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.by {
		margin-top: 4px;
		font-size: 11.5px;
		color: var(--ink-2);
	}
	.a.pending {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--ink-2);
		font-size: 13px;
	}
	.a.failed {
		border-color: var(--crit);
		background: var(--crit-soft);
		font-size: 13px;
	}
	.row {
		display: flex;
		gap: 6px;
		margin-top: 6px;
	}
	.dots {
		display: inline-flex;
		gap: 3px;
	}
	.dots i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: currentColor;
		animation: blink 1.2s infinite;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.2s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.4s;
	}
	@keyframes blink {
		0%,
		80%,
		100% {
			opacity: 0.25;
		}
		40% {
			opacity: 1;
		}
	}
	.ask {
		padding: 10px 14px 12px;
		border-top: 1px solid var(--line);
		display: grid;
		gap: 6px;
	}
	.off {
		padding: 8px 10px;
		border: 1px dashed var(--soga);
		border-radius: var(--radius);
		background: var(--soga-soft);
		font-size: 13px;
	}
	textarea {
		width: 100%;
		resize: vertical;
		min-height: 56px;
		max-height: 40dvh;
		padding: 8px 10px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--surface);
		font-size: 15px;
	}
	textarea:disabled {
		background: var(--surface-2);
		cursor: not-allowed;
	}
	.send {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.send .small {
		margin: 0;
	}
	@media (max-width: 760px) {
		.drawer {
			top: 0;
			width: 100vw;
			z-index: 40;
		}
	}
</style>
