<!-- Status verifikasi sebuah angka, selalu dengan kata-kata. -->
<script lang="ts">
	import { app } from '../../state/app.svelte';
	import type { Badge } from './cols';

	/** 'V' di lokasi tanpa stasiun sendiri: angkanya pinjaman, atau tidak ada sama sekali */
	const HERE = {
		borrowed: { text: 'diukur di stasiun lain', title: 'Bobot dan ketepatannya dipinjam dari stasiun terdekat; di lokasi ini sendiri belum pernah diukur' },
		equal: { text: 'tanpa verifikasi di sini', title: 'Tidak ada stasiun yang bisa mewakili lokasi ini' }
	};
	const TEXT: Record<Badge, { text: string; title: string }> = {
		V: { text: 'diverifikasi', title: 'Dicocokkan dengan laporan stasiun; jumlah kasusnya disebut di dekat angkanya' },
		G: { text: 'galat mentah terukur', title: 'Dibandingkan dengan laporan stasiun tanpa koreksi (bagian 16); tidak ikut gabungan maupun keyakinan' },
		BV: { text: 'belum diverifikasi', title: 'Belum pernah dicocokkan dengan pengamatan' },
		E: { text: 'eksperimental', title: 'Belum terbukti membedakan prakiraan yang tepat dan yang tidak' },
		BMKG: { text: 'resmi BMKG', title: 'Dikutip apa adanya dari BMKG' },
		STN: { text: 'laporan stasiun', title: 'Pengamatan METAR, bukan prakiraan' }
	};
	let { kind }: { kind: Badge } = $props();
	const lacks = $derived(kind === 'V' && app.rainBasis !== 'verified' ? HERE[app.rainBasis] : null);
	const shown = $derived(lacks ?? TEXT[kind]);
</script>

<span class="tanda {lacks ? 'BV' : kind}" title={shown.title}>{shown.text}</span>

<style>
	.tanda {
		flex: none;
		padding: 0 6px;
		border: 1px solid var(--line-strong);
		border-radius: 999px;
		font-size: 11px;
		font-weight: 600;
		line-height: 1.55;
		white-space: nowrap;
		color: var(--ink-2);
	}
	.V {
		border-color: var(--ink-2);
		color: var(--ink);
	}
	.BV,
	.E {
		border-style: dashed;
		border-color: var(--soga);
		background: var(--soga-soft);
		color: var(--soga);
	}
</style>
