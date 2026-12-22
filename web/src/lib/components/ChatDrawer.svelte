<!--
  Laci "Tanya AI". Bahan jawaban dan apa saja yang dikirim ke penyedia AI ditulis di dalam laci.
  - Di desktop laci tidak menutupi grafik yang ditanyakan: pada layar lebar dan di halaman Riwayat isi
    halaman menyempit memberi tempat, pada layar sedang laci berdiri di atas peta, di kiri panel rincian.
  - Fokus masuk ke laci saat dibuka, Tab berputar di dalamnya, Escape menutup, dan fokus kembali ke pembukanya.
  - Bila server menyatakan AI belum aktif, kolom isian dimatikan dan alasannya ditulis.
  - Pertanyaan yang gagal terkirim tidak pernah hilang: tetap ada di percakapan dengan tombol
    kirim ulang dan sunting; draf yang belum dikirim disimpan per sesi.
  - Percakapan dipisah per lokasi, karena konteksnya berbeda.
-->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import type { TransitionConfig } from 'svelte/transition';
	import { page } from '$app/state';
	import { describeFailure, isRetryable, type Failure } from '../api/failure';
	import type { AiTurn } from '../api/types';
	import { TERMS } from '../copy';
	import { DUR, ease, motionMs } from '../motion';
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
	/** permintaan yang sedang berjalan per giliran; tiap lokasi punya percakapannya sendiri */
	const inFlight = new Map<number, AbortController>();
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

	/* ---------- fokus ---------- */

	let drawer = $state<HTMLElement | null>(null);
	let closeBtn = $state<HTMLButtonElement | null>(null);
	let opener: HTMLElement | null = null;

	$effect(() => {
		if (!app.chatOpen) return;
		const before = document.activeElement;
		opener = before instanceof HTMLElement && before !== document.body ? before : null;
		void tick().then(() => untrack(() => (canType && input ? input : closeBtn)?.focus({ preventScroll: true })));
		return () => {
			// fokus hanya dikembalikan bila memang hilang bersama laci
			const at = document.activeElement;
			if (at && at !== document.body && !drawer?.contains(at)) return;
			const back = opener?.isConnected ? opener : document.getElementById('ai-open');
			back?.focus({ preventScroll: true });
		};
	});

	function onDrawerKey(e: KeyboardEvent) {
		if (e.defaultPrevented || e.isComposing) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close();
			return;
		}
		if (e.key !== 'Tab' || !drawer) return;
		const items = [...drawer.querySelectorAll<HTMLElement>('button, textarea, summary, a[href]')].filter((x) => !x.matches(':disabled') && x.checkVisibility());
		if (items.length === 0) return;
		const first = items[0];
		const last = items[items.length - 1];
		const at = document.activeElement;
		if (e.shiftKey && (at === first || at === drawer)) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && at === last) {
			e.preventDefault();
			first.focus();
		}
	}

	/* ---------- letak ---------- */

	const NARROW = 960; // di bawah ini halaman memakai lembar bawah dan laci menutupi layar
	const WIDE = 1600; // mulai lebar ini laci muat sebagai kolom ketiga
	let viewW = $state(window.innerWidth);
	const onHistory = $derived(page.url.pathname.replace(/\/$/, '').endsWith('/riwayat'));
	const place = $derived<'cover' | 'dock' | 'map'>(viewW <= NARROW ? 'cover' : viewW >= WIDE || onHistory ? 'dock' : 'map');
	/** jarak laci dari tepi layar ketika berdiri di atas peta */
	let inset = $state({ top: 0, right: 0, bottom: 0 });

	$effect(() => {
		if (!app.chatOpen || place !== 'map') return;
		const col = document.querySelector<HTMLElement>('.mapcol');
		if (!col) return;
		const slider = col.lastElementChild; // kontrol waktu di bawah peta tetap bisa dipakai
		const measure = () => {
			const box = col.getBoundingClientRect();
			inset = {
				top: Math.max(0, box.top),
				right: Math.max(0, window.innerWidth - box.right),
				bottom: Math.max(0, window.innerHeight - (slider ? slider.getBoundingClientRect().top : box.bottom))
			};
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(col);
		if (slider) ro.observe(slider);
		return () => ro.disconnect();
	});

	/** Laci meluncur keluar dari balik tepi kanannya sendiri, jadi tidak pernah melintas di atas panel sebelahnya. */
	function drawIn(node: HTMLElement, o: { duration: number; easing: (t: number) => number }): TransitionConfig {
		const w = node.offsetWidth;
		return {
			duration: motionMs(o.duration),
			easing: o.easing,
			css: (_t, u) => `transform: translateX(${u * w}px); clip-path: inset(0 ${u * w}px 0 -24px);`
		};
	}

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
		inFlight.set(turn.id, ac);
		const r = await app.client.ask({ location_id: loc, question: turn.question, history }, { signal: ac.signal });
		inFlight.delete(turn.id);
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

	/** Label keyakinan selalu membawa tanda eksperimentalnya, juga bila server mengirimnya tanpa tanda. */
	const experimental = $derived(app.forecast.data?.summary.confidence_status !== 'validated');
	function chipValue(c: { label: string; value: string }): string {
		if (!experimental || /eksperimental/i.test(c.value)) return c.value;
		const mark = ` (${TERMS.experimental})`;
		if (/^keyakinan$/i.test(c.label.trim())) return /^(tinggi|sedang|rendah)$/i.test(c.value.trim()) ? c.value + mark : c.value;
		return c.value.replace(/keyakinan (?:tinggi|sedang|rendah)/gi, (m) => m + mark);
	}

	const EXAMPLES = ['Kapan hujan paling mungkin turun?', 'Seberapa bisa dipercaya prakiraan ini?', 'Apa kata BMKG dibanding Gabungan Clout?'];
	function useExample(q: string) {
		draft = q;
		void tick().then(() => input?.focus());
	}

	function close() {
		app.chatOpen = false;
	}

	function failText(f: Failure): string {
		if (f.type === 'aborted') return 'Dibatalkan.';
		if (f.type === 'http' && f.code === 'ai_not_configured') return 'Tanya AI belum aktif di server ini.';
		if (f.type === 'http' && f.status === 429) return 'Terlalu banyak pertanyaan dalam waktu singkat.';
		if (f.type === 'timeout') return 'AI terlalu lama menjawab.';
		return describeFailure(f);
	}
</script>

<svelte:window bind:innerWidth={viewW} />

{#if app.chatOpen}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		id="chat"
		class="drawer"
		role="dialog"
		aria-modal="false"
		aria-labelledby="chat-title"
		tabindex="-1"
		data-place={place}
		style:top={place === 'map' ? `${inset.top}px` : null}
		style:right={place === 'map' ? `${inset.right}px` : null}
		style:bottom={place === 'map' ? `${inset.bottom}px` : null}
		bind:this={drawer}
		onkeydown={onDrawerKey}
		in:drawIn|global={{ duration: DUR.slow, easing: ease.power3Out }}
		out:drawIn|global={{ duration: DUR.base, easing: ease.power2Out }}
	>
		<header>
			<h2 id="chat-title">Tanya AI</h2>
			<span class="where">{app.locationName(app.locationId)}</span>
			<button class="btn quiet" bind:this={closeBtn} onclick={close} aria-label="Tutup Tanya AI">Tutup</button>
		</header>

		<section class="ctx" aria-labelledby="chat-ctx">
			<h3 id="chat-ctx">Bahan jawaban</h3>
			{#if ctxStatus.state === 'loading'}
				<p class="muted" role="status">Memuat bahan jawaban…</p>
			{:else if ctxStatus.state === 'error'}
				<p class="muted" role="alert">
					Bahan jawaban tidak bisa dimuat. {ctxStatus.failure ? describeFailure(ctxStatus.failure) : ''}
					{#if app.online}<button class="btn quiet" onclick={app.aiContext.retry} disabled={ctxStatus.refreshing}>Coba lagi</button>{/if}
				</p>
			{:else if ctx && ctx.chips.length > 0}
				<dl class="chips">
					{#each ctx.chips as c, i (i)}
						<div><dt>{c.label}</dt><dd>{chipValue(c)}</dd></div>
					{/each}
				</dl>
				{#if ctxStatus.state === 'stale'}<p class="muted small">Bahan ini belum bisa diperbarui dan mungkin tertinggal.</p>{/if}
			{:else}
				<p class="muted">Belum ada bahan untuk lokasi ini.</p>
			{/if}
		</section>

		<div class="log" bind:this={scroller} aria-live="polite">
			{#if turns.length === 0}
				<div class="hint">
					<p class="muted">Jawaban AI menjelaskan angka prakiraan yang sudah ada, bukan membuat prakiraan baru.</p>
					{#if canType}
						<p class="muted">Contoh pertanyaan:</p>
						<ul class="examples">
							{#each EXAMPLES as q (q)}<li><button class="btn" onclick={() => useExample(q)}>{q}</button></li>{/each}
						</ul>
					{/if}
				</div>
			{/if}
			{#each turns as t (t.id)}
				<div class="q"><p>{t.question}</p></div>
				{#if t.state === 'sending'}
					<div class="a pending" role="status">
						<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span> Menunggu jawaban…
						<button class="btn quiet" onclick={() => inFlight.get(t.id)?.abort()}>Batalkan</button>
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
					<strong>Tanya AI belum aktif.</strong> Fitur ini belum dinyalakan pengelola; semua angka prakiraan tetap bisa dibaca.
					{#if notConfigured}
						<button type="button" class="btn quiet" onclick={() => ((notConfigured = false), app.aiContext.retry())}>Periksa lagi</button>
					{/if}
				</p>
			{/if}
			{#if configured}
				<details class="sent">
					<summary>Apa yang dikirim dan disimpan</summary>
					<p>
						Setiap kali Anda menekan Kirim, penyedia AI di luar Clout menerima: pertanyaan Anda, paling banyak {HISTORY_TURNS} tanya-jawab terakhir untuk lokasi ini, bahan jawaban di atas, dan angka prakiraannya (per hari, per
						3 jam, bobot model, dan laporan stasiun terakhir).
					</p>
					<p>Pertanyaan dan jawaban disimpan di server Clout. Jawabannya bisa tampil untuk semua orang di “Catatan prakiraan” pada halaman Riwayat, jadi jangan menulis data pribadi.</p>
				</details>
			{/if}
			<label class="sr-only" for="chat-q">Pertanyaan untuk AI</label>
			<textarea
				id="chat-q"
				bind:this={input}
				bind:value={draft}
				rows="2"
				maxlength={MAX_LEN}
				placeholder={canType ? 'Tulis pertanyaan…' : 'Tanya AI belum aktif'}
				disabled={!canType}
				onkeydown={onKey}
			></textarea>
			<div class="send">
				<span class="muted small tnum">{draft.length}/{MAX_LEN} · Enter untuk kirim</span>
				<button class="btn primary" type="submit" disabled={!canType || busy || draft.trim() === ''}>{busy ? 'Mengirim…' : 'Kirim'}</button>
			</div>
		</form>
	</div>
{/if}

<style>
	.drawer {
		position: fixed;
		top: var(--topbar-h);
		right: 0;
		bottom: 0;
		z-index: 20;
		width: 360px;
		display: flex;
		flex-direction: column;
		background: var(--surface);
		border-left: 1px solid var(--line-strong);
		box-shadow: var(--shadow);
	}
	.drawer:focus {
		outline: none;
	}
	.drawer[data-place='map'] {
		border-right: 1px solid var(--line-strong);
		border-bottom: 1px solid var(--line-strong);
	}
	.drawer[data-place='cover'] {
		width: min(420px, 100vw);
	}
	/* laci di atas peta: kontrol dan keterangan peta pindah ke sisa ruang di kirinya */
	:global(body:has(#chat[data-place='map']) .mapcol .controls) {
		right: 370px;
	}
	:global(body:has(#chat[data-place='map']) .mapcol .legend) {
		grid-template-columns: 200px;
		row-gap: 8px;
	}
	:global(body:has(#chat[data-place='map']) .mapcol .chip.picked) {
		inset: 46px auto auto 10px;
		max-width: calc(100% - 430px);
	}
	/* laci sebagai kolom ketiga: semua di bawah bilah atas menyempit selebar laci */
	:global(body:has(#chat[data-place='dock']) .app > :not(header)) {
		margin-right: 360px;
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
		display: grid;
		gap: 5px;
		margin: 0;
		font-size: 12.5px;
	}
	.chips div {
		display: grid;
		grid-template-columns: 104px minmax(0, 1fr);
		gap: 8px;
	}
	.chips dt {
		color: var(--ink-2);
	}
	.chips dd {
		margin: 0;
		font-weight: 550;
		overflow-wrap: anywhere;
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
		display: grid;
		gap: 8px;
		margin: auto 0;
	}
	.examples {
		list-style: none;
		display: grid;
		justify-items: start;
		gap: 6px;
		margin: 0;
		padding: 0;
	}
	.examples .btn {
		text-align: left;
	}
	.sent {
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.sent summary {
		width: fit-content;
		cursor: pointer;
		color: var(--nila);
		font-weight: 550;
	}
	.sent p {
		margin-top: 4px;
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
