<!--
  Halaman prakiraan. Desktop: peta di tengah, panel di kanan (kesimpulan, timeline, papan skor).
  Ponsel: peta memenuhi layar dengan lembar bawah yang bisa ditarik (kesimpulan -> timeline -> skor).
-->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { quartOut } from 'svelte/easing';
	import { fly, type TransitionConfig } from 'svelte/transition';
	import Kesimpulan from '../lib/components/Kesimpulan.svelte';
	import MapView from '../lib/components/MapView.svelte';
	import Scoreboard from '../lib/components/Scoreboard.svelte';
	import Timeline from '../lib/components/Timeline.svelte';
	import TimeSlider from '../lib/components/TimeSlider.svelte';
	import { TERMS } from '../lib/copy';
	import { DUR, ease, motionMs, tween } from '../lib/motion';
	import { app } from '../lib/state/app.svelte';

	const SNAPS = [0.3, 0.58, 0.92] as const;
	const SNAP_NAMES = ['kecil', 'sedang', 'penuh'] as const;
	let snap = $state(0);
	let dragH = $state<number | null>(null);
	let pageEl = $state<HTMLDivElement | null>(null);
	let drag: { id: number; y: number; h: number; moved: boolean } | null = null;

	// Perbandingan dimuat sesuai permintaan: hanya selama halaman ini terpasang dan ada lokasi yang dipilih.
	onMount(() => {
		app.setCompareMounted(true);
		return () => {
			app.setCompareMounted(false);
			app.setCompareVisible(false);
			cancelScroll();
		};
	});

	/** Di luar layar (mis. lembar bawah masih kecil) panel perbandingan tidak ikut diperbarui. */
	function watchVisible(node: HTMLElement) {
		if (!('IntersectionObserver' in window)) {
			app.setCompareVisible(true);
			return;
		}
		const io = new IntersectionObserver((entries) => app.setCompareVisible(entries.some((e) => e.isIntersecting)));
		io.observe(node);
		return () => {
			io.disconnect();
			app.setCompareVisible(false);
		};
	}

	// memilih lokasi di peta menaikkan lembar bawah supaya perbandingannya terlihat
	let seenPick = app.pickSeq;
	$effect(() => {
		if (app.pickSeq !== seenPick) {
			seenPick = app.pickSeq;
			if (snap === 0) snap = 1;
		}
	});

	/* ---------- perbandingan: muncul, dituju, ditutup ---------- */

	let panelsEl = $state<HTMLDivElement | null>(null);
	let cmpEl = $state<HTMLDivElement | null>(null);
	let inviteBtn = $state<HTMLButtonElement | null>(null);
	/** awal perbandingan masih di bawah tepi layar */
	let cmpBelow = $state(false);
	let stopScroll: (() => void) | null = null;

	const place = $derived(app.locationName(app.locationId));

	/** Ruang di tepi bawah yang belum dianggap "terlihat": kepala panel saja belum menunjukkan isinya. */
	const PEEK_PX = 140;
	function watchBelow(node: HTMLElement) {
		if (!panelsEl || !('IntersectionObserver' in window)) return;
		const io = new IntersectionObserver(
			(entries) => {
				const e = entries[entries.length - 1];
				cmpBelow = !e.isIntersecting && e.rootBounds !== null && e.boundingClientRect.top >= e.rootBounds.bottom;
			},
			{ root: panelsEl, rootMargin: `0px 0px -${PEEK_PX}px 0px` }
		);
		io.observe(node);
		return () => {
			io.disconnect();
			cmpBelow = false;
		};
	}

	/**
	 * Saat lokasi diganti selagi perbandingan terbuka, panelnya sebentar menjadi kerangka yang jauh
	 * lebih pendek. Tingginya ditahan sampai data datang supaya posisi gulir tidak terlempar.
	 */
	const waiting = $derived([app.compare, app.scores].some((l) => l.view.snap === null && l.view.failure === null));
	let heldH = $state(0);
	function watchHeight(node: HTMLElement) {
		if (!('ResizeObserver' in window)) return;
		const ro = new ResizeObserver(() => {
			if (!waiting) heldH = node.offsetHeight;
		});
		ro.observe(node);
		return () => {
			ro.disconnect();
			heldH = 0;
		};
	}

	function cancelScroll(): void {
		stopScroll?.();
		stopScroll = null;
	}

	/** Gulir otomatis berhenti begitu pengguna menggulir atau menekan sesuatu sendiri. */
	function yieldToUser(node: HTMLElement) {
		node.addEventListener('wheel', cancelScroll, { passive: true });
		node.addEventListener('pointerdown', cancelScroll);
		return () => {
			node.removeEventListener('wheel', cancelScroll);
			node.removeEventListener('pointerdown', cancelScroll);
		};
	}

	/** Menggulir panel sampai perbandingan berada di tepi atas. Tujuannya dibaca ulang tiap bingkai karena isinya bisa baru datang. */
	function scrollToCompare(): void {
		const box = panelsEl;
		if (!box || !cmpEl) return;
		cancelScroll();
		const from = box.scrollTop;
		stopScroll = tween({
			duration: DUR.move,
			easing: ease.power2InOut,
			onUpdate: (v) => {
				if (cmpEl) box.scrollTop = from + (cmpEl.offsetTop - from) * v;
			},
			onDone: () => (stopScroll = null)
		});
	}

	// perbandingan diminta tampil: gulir ke sana dan pindahkan fokus
	let seenReveal = app.revealSeq;
	$effect(() => {
		if (app.revealSeq === seenReveal) return;
		seenReveal = app.revealSeq;
		void tick().then(() => {
			if (snap === 0) snap = 1;
			cmpEl?.focus({ preventScroll: true });
			scrollToCompare();
		});
	});

	/**
	 * Perbandingan yang ditutup memudar sambil panel menggulir kembali ke kartu, baru kemudian dilepas;
	 * tanpa itu posisi gulir melompat ketika isinya hilang. Fokus yang tadinya di dalam pindah ke
	 * tombol pembukanya.
	 */
	function leave(node: HTMLElement): TransitionConfig {
		cancelScroll();
		const box = panelsEl;
		const from = box?.scrollTop ?? 0;
		if (node.contains(document.activeElement)) void tick().then(() => inviteBtn?.focus({ preventScroll: true }));
		const duration = motionMs(DUR.slow);
		if (duration === 0) {
			if (box) box.scrollTop = 0;
			return { duration };
		}
		return {
			duration,
			css: (t) => `opacity: ${t}`,
			tick: (t) => {
				if (box) box.scrollTop = from * (1 - ease.power2InOut(1 - t));
			}
		};
	}

	function onDown(e: PointerEvent) {
		if (!pageEl) return;
		drag = { id: e.pointerId, y: e.clientY, h: SNAPS[snap] * pageEl.clientHeight, moved: false };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function onMove(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId || !pageEl) return;
		const dy = drag.y - e.clientY;
		if (Math.abs(dy) > 4) drag.moved = true;
		if (drag.moved) dragH = Math.min(pageEl.clientHeight * 0.95, Math.max(64, drag.h + dy));
	}
	function onUp(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId || !pageEl) return;
		const was = drag;
		drag = null;
		if (!was.moved || dragH === null) {
			snap = (snap + 1) % SNAPS.length; // ketuk: berpindah ukuran
		} else {
			const f = dragH / pageEl.clientHeight;
			let bestI = 0;
			for (let i = 1; i < SNAPS.length; i++) if (Math.abs(SNAPS[i] - f) < Math.abs(SNAPS[bestI] - f)) bestI = i;
			snap = bestI;
		}
		dragH = null;
	}
</script>

<svelte:head><title>Clout: prakiraan {app.locationName(app.locationId)}</title></svelte:head>

<div class="page" bind:this={pageEl} style:--sheet-h={dragH !== null ? `${dragH}px` : `${SNAPS[snap] * 100}%`}>
	<section class="mapcol" aria-label="Peta prakiraan">
		<MapView />
		<TimeSlider />
	</section>

	<aside class={['side', { dragging: dragH !== null }]} aria-label="Rincian lokasi terpilih">
		<button
			class="handle"
			aria-label="Ubah tinggi lembar rincian, sekarang {SNAP_NAMES[snap]}"
			onpointerdown={onDown}
			onpointermove={onMove}
			onpointerup={onUp}
			onpointercancel={() => ((drag = null), (dragH = null))}
			onkeydown={(e) => {
				if (e.key === 'ArrowUp') snap = Math.min(SNAPS.length - 1, snap + 1);
				else if (e.key === 'ArrowDown') snap = Math.max(0, snap - 1);
			}}
			onclick={(e) => {
				if (e.detail === 0) snap = (snap + 1) % SNAPS.length; // aktivasi keyboard
			}}
		>
			<span aria-hidden="true"></span>
		</button>
		<div class="panels" bind:this={panelsEl} {@attach yieldToUser}>
			<Kesimpulan />
			{#if !app.picked && app.locationId}
				<div class="invite" in:fly={{ y: 8, duration: motionMs(DUR.base), easing: quartOut }}>
					<button class="btn primary" bind:this={inviteBtn} onclick={() => app.revealCompare()}>Lihat perbandingan model: {place}</button>
					<span>atau {TERMS.click} {TERMS.location} lain di peta</span>
				</div>
			{/if}
			{#if app.picked}
				<div
					class="cmp"
					role="region"
					aria-label="Perbandingan model: {place}"
					tabindex="-1"
					style:min-height={waiting && heldH > 0 ? `${heldH}px` : null}
					bind:this={cmpEl}
					in:fly={{ y: 12, duration: motionMs(DUR.slow), easing: quartOut }}
					out:leave
					{@attach watchVisible}
					{@attach watchBelow}
					{@attach watchHeight}
				>
					<Timeline />
					<Scoreboard />
				</div>
			{/if}
			<button class="btn ask" onclick={() => (app.chatOpen = true)}>Tanya AI tentang prakiraan ini</button>
		</div>
		{#if app.picked && cmpBelow}
			<button class="btn primary cue" transition:fly={{ y: 12, duration: motionMs(DUR.base), easing: quartOut }} onclick={() => app.revealCompare()}>
				Perbandingan {place} ada di bawah <span aria-hidden="true">↓</span>
			</button>
		{/if}
	</aside>
</div>

<style>
	.page {
		flex: 1;
		min-height: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(420px, 44vw, 680px);
	}
	.mapcol {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
	}
	.side {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 0;
		border-left: 1px solid var(--line);
		background: var(--surface);
	}
	.panels {
		/* blok penampung bagi elemen absolut di dalamnya (teks khusus pembaca layar), supaya ikut menggulung */
		position: relative;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		display: flex;
		flex-direction: column;
	}
	.cmp {
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--line);
	}
	.cmp:focus-visible {
		outline-offset: -2px;
	}
	/* menempel di tepi bawah selama kartu lebih tinggi dari layar, dan persis di bawah kartu bila muat */
	.invite {
		position: sticky;
		bottom: 0;
		z-index: 2;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 10px;
		padding: 10px 20px;
		border-top: 1px solid var(--line);
		background: var(--surface);
		color: var(--ink-2);
		font-size: 13px;
	}
	.cue {
		position: absolute;
		inset: auto 0 14px;
		z-index: 2;
		width: max-content;
		margin-inline: auto;
		box-shadow: var(--shadow);
	}
	.handle,
	.ask {
		display: none;
	}

	@media (max-width: 960px) {
		.page {
			position: relative;
			display: block;
			overflow: clip;
		}
		.mapcol {
			position: absolute;
			inset: 0 0 calc(var(--sheet-h) - 10px) 0;
		}
		.side {
			position: absolute;
			inset: auto 0 0 0;
			height: var(--sheet-h);
			z-index: 6;
			border-left: 0;
			border-top: 1px solid var(--line-strong);
			border-radius: 12px 12px 0 0;
			box-shadow: 0 -6px 24px rgb(0 0 0 / 0.16);
			transition: height var(--dur-2) var(--ease-out);
		}
		.side.dragging {
			transition: none;
		}
		.handle {
			display: grid;
			place-items: center;
			flex: none;
			height: 24px;
			border: 0;
			background: none;
			cursor: grab;
			touch-action: none;
		}
		.handle span {
			width: 40px;
			height: 4px;
			border-radius: 2px;
			background: var(--line-strong);
		}
		.panels {
			padding-top: 0;
		}
		.ask {
			display: inline-flex;
			justify-content: center;
			flex: none;
			margin: 4px 20px 20px;
		}
	}
</style>
