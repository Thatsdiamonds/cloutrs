<!--
  Halaman prakiraan. Desktop: peta di tengah, panel di kanan (kesimpulan, timeline, papan skor).
  Ponsel: peta memenuhi layar dengan lembar bawah yang bisa ditarik (kesimpulan -> timeline -> skor).
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import Kesimpulan from '../lib/components/Kesimpulan.svelte';
	import MapView from '../lib/components/MapView.svelte';
	import Scoreboard from '../lib/components/Scoreboard.svelte';
	import Timeline from '../lib/components/Timeline.svelte';
	import TimeSlider from '../lib/components/TimeSlider.svelte';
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

	// memilih titik di peta menaikkan lembar bawah supaya perbandingannya terlihat
	let seenPick = app.pickSeq;
	$effect(() => {
		if (app.pickSeq !== seenPick) {
			seenPick = app.pickSeq;
			if (snap === 0) snap = 1;
		}
	});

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
		<div class="panels">
			<Kesimpulan />
			{#if app.picked}
				<div class="cmp" {@attach watchVisible}>
					<Timeline />
					<Scoreboard />
				</div>
			{:else}
				<section class="invite" aria-label="Perbandingan model">
					<span class="pin" aria-hidden="true"></span>
					<h2>Ketuk titik di peta untuk melihat perbandingan</h2>
					<p>Timeline tiap model, BMKG, dan observasi serta papan skornya dimuat hanya untuk lokasi yang Anda pilih.</p>
					{#if app.locationId}
						<button class="btn" onclick={() => app.locationId && app.setLocation(app.locationId)}>Bandingkan {app.locationName(app.locationId)}</button>
					{/if}
				</section>
			{/if}
			<button class="btn ask" onclick={() => (app.chatOpen = true)}>Tanya AI tentang prakiraan ini</button>
		</div>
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
	.invite {
		display: grid;
		justify-items: center;
		gap: 8px;
		margin: 4px 20px 20px;
		padding: 28px 20px;
		border: 1px dashed var(--line-strong);
		border-radius: var(--radius);
		text-align: center;
		color: var(--ink-2);
		font-size: 13.5px;
	}
	.invite h2 {
		font-size: 16px;
		color: var(--ink);
	}
	.invite p {
		max-width: 34em;
	}
	.pin {
		width: 26px;
		height: 26px;
		border-radius: 50%;
		border: 3px solid var(--nila);
		box-shadow: 0 0 0 5px var(--nila-soft);
		margin-bottom: 4px;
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
			transition: height 0.2s ease;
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
