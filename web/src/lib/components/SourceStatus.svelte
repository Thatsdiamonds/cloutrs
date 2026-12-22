<!--
  Status data: pil ringkas dan rinciannya per sumber. Kalimat dan warna pil ditentukan di util/status.ts.
  "Diperbarui" berarti kapan data terakhir diambil; kapan model cuacanya dijalankan disebut terpisah.
-->
<script lang="ts">
	import { describeFailure } from '../api/failure';
	import { isOverdue } from '../api/freshness';
	import type { SourceHealth, SourceState } from '../api/types';
	import { app, type Live } from '../state/app.svelte';
	import { pillState } from '../util/status';
	import { fmtAgo, fmtIn, fmtWhen } from '../util/time';
	import type { GetKind } from '../api/types';

	const STATE_TEXT: Record<SourceState, string> = { ok: 'Aktif', stale: 'Tertinggal', error: 'Gagal', disabled: 'Dimatikan' };
	const STATE_MARK: Record<SourceState, string> = { ok: '●', stale: '◷', error: '✕', disabled: '○' };
	const ROLE_TEXT = { official: 'Resmi', model: 'Model cuaca', observation: 'Stasiun pengamatan' } as const;
	const KIND_TEXT: Record<GetKind, string> = {
		locations: 'Daftar lokasi',
		map: 'Peta',
		alerts: 'Peringatan dini',
		forecast: 'Prakiraan',
		compare: 'Perbandingan',
		scores: 'Papan skor',
		ai_context: 'Bahan Tanya AI',
		history: 'Riwayat',
		insights: 'Catatan',
		analysis: 'Rincian analisis'
	};

	const sources = $derived(app.sources);
	const bad = $derived(sources.filter((s) => s.state === 'error' || s.state === 'stale'));
	const okCount = $derived(sources.filter((s) => s.state === 'ok').length);
	const active = $derived(sources.filter((s) => s.state !== 'disabled').length);

	const lives = $derived(
		([app.locations, app.map, app.alerts, app.forecast, app.compare, app.scores, app.aiContext, app.history, app.insights, app.analysis] as unknown as Array<Live<GetKind>>).filter(
			(l) => l.view.key !== null
		)
	);
	const failing = $derived(lives.filter((l) => l.view.failure !== null));
	const main = $derived(app.forecast.env ?? app.map.env);
	const overdue = $derived(main ? isOverdue(main, app.now) : false);

	const pill = $derived(
		pillState({
			online: app.online,
			hasMain: !!main,
			mainFailed: app.forecast.view.failure !== null || app.map.view.failure !== null,
			health: main?.health.state ?? null,
			overdue,
			failing: failing.length,
			badSources: bad.length
		})
	);
	const age = $derived(main ? fmtAgo(app.now - main.generated_at) : '');
	const pillText = $derived.by(() => {
		switch (pill.kind) {
			case 'loading':
				return 'Memuat data…';
			case 'no-data':
				return 'Belum ada data';
			case 'offline':
				return pill.showAge ? `Tanpa koneksi · data ${age}` : 'Tanpa koneksi';
			case 'waiting':
				return 'Menunggu data pertama';
			case 'behind':
				return `Data tertinggal · ${age}`;
			case 'fetch-failed':
				return `Sebagian gagal dimuat · data ${age}`;
			default: // 'ok' dan 'sources-failed': yang kedua dibedakan warna dan hitungan sumbernya
				return `Diperbarui ${age}`;
		}
	});

	/** waktu run per sumber, dari perbandingan yang sedang terbuka (payload lain tidak membawanya) */
	const issued = $derived(new Map((app.compare.data?.series ?? []).filter((x) => x.issued_at !== null).map((x) => [x.id, x.issued_at as number])));

	const groups = $derived(
		(['official', 'model', 'observation'] as const)
			.map((role) => ({ role, items: sources.filter((s) => s.role === role) }))
			.filter((g) => g.items.length > 0)
	);

	function lastSeen(s: SourceHealth): string {
		const got = s.last_success_at === null ? 'belum pernah berhasil diambil' : `diambil ${fmtAgo(app.now - s.last_success_at)}`;
		const run = issued.get(s.id);
		if (run === undefined) return got;
		return `${s.role === 'official' ? 'terbit' : 'dijalankan'} sekitar ${fmtWhen(run, app.now, app.offsetS)} · ${got}`;
	}
</script>

<button class="trigger" popovertarget="src-status" data-level={pill.level} title="Lihat status tiap sumber data">
	<span class="dot" aria-hidden="true"></span>
	<span class="narrow">{pillText}</span>
	{#if pill.showCount && active > 0}<span class={['count tnum narrow', { bad: bad.length > 0 }]}>{okCount}/{active} sumber data</span>{/if}
</button>

<div id="src-status" popover class="pop">
	<h2>Status data</h2>
	{#if !app.online}
		<p class="banner">Tidak ada koneksi internet. Yang tampil adalah salinan terakhir yang tersimpan.</p>
	{:else if pill.kind === 'fetch-failed'}
		<p class="banner">{failing.length} bagian gagal dimuat: {failing.map((l) => KIND_TEXT[l.view.kind].toLowerCase()).join(', ')}. Bagian lain tetap memakai data terbarunya.</p>
	{/if}
	{#if main}
		{#if main.health.message}<p class="banner">{main.health.message}</p>{/if}
		{#if pill.kind !== 'waiting'}
			<p class="meta">
				Data dibuat {fmtWhen(main.generated_at, app.now, main.utc_offset_s)} ({age}). Pembaruan berikutnya dijadwalkan {fmtWhen(main.next_update_at, app.now, main.utc_offset_s)}.
			</p>
			<p class="meta">
				“Diperbarui” berarti kapan data diambil, bukan kapan prakiraannya dihitung: model cuaca dijalankan beberapa kali sehari, jadi isinya bisa berumur beberapa jam.
				{#if issued.size === 0}Waktu tiap model tampil di sini setelah perbandingan sebuah lokasi dibuka.{/if}
			</p>
		{/if}
	{/if}

	{#each groups as g (g.role)}
		<h3>{ROLE_TEXT[g.role]}</h3>
		<ul>
			{#each g.items as s (s.id)}
				<li data-state={s.state}>
					<span class="mark" aria-hidden="true">{STATE_MARK[s.state]}</span>
					<span class="name">{s.label}</span>
					<span class="st">{STATE_TEXT[s.state]}{#if s.detail}: {s.detail}{/if}</span>
					<span class="when">{lastSeen(s)}</span>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="meta">Belum ada laporan status sumber data dari server.</p>
	{/each}

	<h3>Pengambilan oleh aplikasi</h3>
	<ul>
		{#each lives as l (l.view.kind)}
			{const v = $derived(l.view)}
			<li data-state={v.failure ? 'error' : v.snap ? 'ok' : 'stale'}>
				<span class="mark" aria-hidden="true">{v.failure ? '✕' : v.snap ? '●' : '◷'}</span>
				<span class="name">{KIND_TEXT[v.kind]}</span>
				<span class="st">
					{#if v.busy}Mengambil…{:else if v.failure}{describeFailure(v.failure)}{:else if v.snap}Baik{:else}Menunggu{/if}
				</span>
				<span class="when">
					{#if v.failure && app.online && v.dueAt > app.now}coba lagi {fmtIn(v.dueAt - app.now)}{:else if v.snap}diperiksa {fmtAgo(app.now - v.snap.fetchedAt)}{/if}
				</span>
			</li>
		{/each}
	</ul>
	<p class="meta">
		Salinan lokal: {app.cacheBackend === 'idb' ? 'tersimpan di perangkat ini' : 'hanya di memori (hilang saat tab ditutup)'}.
	</p>
	{#if app.online}
		<button class="btn" onclick={() => app.refreshAll()}>Periksa semua sekarang</button>
	{:else}
		<p class="meta">Diperbarui otomatis saat koneksi kembali.</p>
	{/if}
</div>

<style>
	.trigger {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		min-height: 32px;
		padding: 2px 10px;
		border: 1px solid var(--line);
		border-radius: 999px;
		background: var(--surface);
		font-size: 12.5px;
		cursor: pointer;
		white-space: nowrap;
	}
	.trigger:hover {
		border-color: var(--line-strong);
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--ink-3);
	}
	[data-level='ok'] .dot {
		background: var(--good);
	}
	[data-level='partial'] .dot {
		background: var(--warn);
		border-radius: 2px;
	}
	[data-level='warn'] .dot {
		background: var(--crit);
		border-radius: 0;
		transform: rotate(45deg);
	}
	[data-level='warn'] {
		background: var(--warn-soft);
	}
	.count {
		color: var(--ink-2);
		padding-left: 7px;
		border-left: 1px solid var(--line);
	}
	.count.bad {
		color: var(--ink);
		font-weight: 650;
	}
	.pop {
		position: fixed;
		inset: calc(var(--topbar-h) + 6px) 12px auto auto;
		width: min(440px, calc(100vw - 24px));
		max-height: calc(100dvh - var(--topbar-h) - 24px);
		overflow: auto;
		margin: 0;
		padding: 16px 18px 18px;
		border: 1px solid var(--line-strong);
		border-radius: 6px;
		background: var(--surface);
		color: var(--ink);
		box-shadow: var(--shadow);
	}
	h2 {
		font-size: 16px;
		font-weight: 650;
		margin-bottom: 6px;
	}
	h3 {
		font-size: 12px;
		font-weight: 650;
		color: var(--ink-2);
		margin: 14px 0 4px;
	}
	.meta {
		font-size: 12.5px;
		color: var(--ink-2);
		margin: 6px 0;
	}
	.banner {
		padding: 8px 10px;
		margin: 8px 0;
		border-radius: var(--radius);
		background: var(--warn-soft);
		font-size: 13px;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: grid;
		grid-template-columns: 16px minmax(0, 1fr) auto;
		column-gap: 6px;
		padding: 5px 0;
		border-bottom: 1px solid var(--line);
		font-size: 13px;
	}
	.mark {
		grid-row: span 2;
		color: var(--good-text);
	}
	li[data-state='error'] .mark {
		color: var(--crit-text);
	}
	li[data-state='stale'] .mark,
	li[data-state='disabled'] .mark {
		color: var(--ink-3);
	}
	.name {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.st {
		text-align: right;
	}
	li[data-state='error'] .st {
		color: var(--crit-text);
		font-weight: 600;
	}
	.when {
		grid-column: 2 / 4;
		font-size: 12px;
		color: var(--ink-2);
	}
	.btn {
		margin-top: 10px;
	}
	@media (min-width: 1101px) and (max-width: 1240px), (max-width: 760px) {
		.count:not(.bad) {
			display: none;
		}
		.trigger {
			max-width: 100%;
			overflow: hidden;
			white-space: nowrap;
		}
	}
</style>
