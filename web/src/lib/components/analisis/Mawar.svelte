<!--
  Mawar angin: 12 sektor arah asal, kelas kecepatan ditumpuk dari pusat. Panjang = porsi dari semua
  kasus. Teduh dan arah berubah-ubah ditulis sebagai angka, karena keduanya tidak punya arah.
-->
<script lang="ts">
	import type { WindRose } from '../../api/types';
	import { edgeLabel, niceTicks, roseSectors } from '../../util/analysis';
	import { num } from '../../util/format';
	import { compassLong } from '../../util/card';
	import DataTable from './DataTable.svelte';

	interface Props {
		rose: WindRose;
		title: string;
		/** apa yang dihitung: 'laporan' atau 'model-jam' */
		what: string;
		period: string;
		file: string;
	}
	let { rose, title, what, period, file }: Props = $props();

	const SIZE = 250;
	const C = SIZE / 2;
	const RMAX = 98;
	const CARD: Array<[string, number]> = [['U', 0], ['T', 90], ['S', 180], ['B', 270]];
	const sectors = $derived(roseSectors(rose));
	const top = $derived(Math.max(0, ...sectors.map((s) => (rose.n ? s.n / rose.n : 0))));
	const rings = $derived(niceTicks(0, top, 3).filter((t) => t > 0));
	const full = $derived(rings[rings.length - 1] ?? 1);
	const half = $derived(sectors.length ? 180 / sectors.length - 2 : 13);
	let on = $state<number | null>(null);

	const pt = (deg: number, r: number): string => `${(C + r * Math.sin((deg * Math.PI) / 180)).toFixed(1)} ${(C - r * Math.cos((deg * Math.PI) / 180)).toFixed(1)}`;
	function wedge(deg: number, r0: number, r1: number): string {
		return `M${pt(deg - half, r0)}L${pt(deg - half, r1)}A${r1} ${r1} 0 0 1 ${pt(deg + half, r1)}L${pt(deg + half, r0)}A${r0} ${r0} 0 0 0 ${pt(deg - half, r0)}Z`;
	}
	const parts = $derived(
		sectors.flatMap((s, j) => {
			let sum = 0;
			return s.counts.map((c, k) => {
				const r0 = (sum / rose.n / full) * RMAX;
				sum += c;
				return { key: `${j}:${k}`, j, k, c, d: c > 0 ? wedge(s.deg, r0, (sum / rose.n / full) * RMAX) : '' };
			});
		})
	);
	const share = (c: number): string => (rose.n ? `${num((c / rose.n) * 100, 1)}%` : '–');
</script>

<div class="mawar">
	<h3>{title} <small>{period} · n = {num(rose.n, 0)} {what}</small></h3>
	{#if rose.n === 0}
		<p class="catatan">Tidak ada angin untuk dihitung pada periode ini.</p>
	{:else}
		<div class="baris">
			<svg width={SIZE} height={SIZE} viewBox="0 0 {SIZE} {SIZE}" role="img" aria-label="{title}, {period}">
				{#each rings as r (r)}
					<circle cx={C} cy={C} r={(r / full) * RMAX} class="ring" />
					<text x={C + 3} y={C - (r / full) * RMAX + 11}>{num(r * 100, r * 100 < 10 && r * 100 % 1 ? 1 : 0)}%</text>
				{/each}
				{#each parts as p (p.key)}{#if p.d}<path d={p.d} fill="var(--w{p.k + 1})" class={{ off: on !== null && on !== p.j }} />{/if}{/each}
				{#each sectors as s, j (s.deg)}<path d={wedge(s.deg, 4, RMAX)} class="hit" role="presentation" onpointerenter={() => (on = j)} onpointerleave={() => (on = null)} />{/each}
				{#each CARD as [t, d] (t)}<text x={C + (RMAX + 13) * Math.sin((d * Math.PI) / 180)} y={C - (RMAX + 13) * Math.cos((d * Math.PI) / 180) + 4} text-anchor="middle" class="card">{t}</text>{/each}
			</svg>
			<div class="ket tnum">
				<ul>
					{#each rose.edges_kmh as _, k (k)}<li><i style:background="var(--w{k + 1})"></i>{edgeLabel(rose.edges_kmh, k)} km/jam <b>{on === null ? '' : num(sectors[on].counts[k], 0)}</b></li>{/each}
				</ul>
				<p>Teduh (&lt; {num(rose.edges_kmh[0], 1)}): <b>{num(rose.calm, 0)}</b> ({share(rose.calm)})</p>
				<p>Arah berubah-ubah atau tidak dilaporkan: <b>{num(rose.variable, 0)}</b> ({share(rose.variable)})</p>
				<p class="on">{on === null ? 'Arah = asal angin' : `Dari ${compassLong(sectors[on].deg)} (${sectors[on].deg}°): ${num(sectors[on].n, 0)} (${share(sectors[on].n)})`}</p>
			</div>
		</div>
		<DataTable
			title="Jumlah per arah dan kelas"
			{file}
			fold
			rows={sectors}
			cols={[
				{ id: 'deg', head: 'Dari', unit: '°', digits: 0, value: (s) => s.deg, text: (s) => `${s.deg}° ${compassLong(s.deg)}` },
				...rose.edges_kmh.map((_, k) => ({ id: `k${k}`, head: edgeLabel(rose.edges_kmh, k), unit: 'km/jam', digits: 0 as const, value: (s: (typeof sectors)[number]) => s.counts[k] })),
				{ id: 'n', head: 'Jumlah', digits: 0, value: (s) => s.n },
				{ id: 'p', head: 'Porsi', unit: '%', value: (s) => Math.round((s.n / rose.n) * 1000) / 10 }
			]}
		/>
	{/if}
</div>

<style>
	.mawar {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.baris {
		display: flex;
		align-items: center;
		gap: 14px;
	}
	svg {
		flex: none;
	}
	.ring {
		fill: none;
		stroke: var(--line);
	}
	text {
		font-size: 10.5px;
		fill: var(--ink-2);
	}
	.card {
		font-size: 12px;
		font-weight: 650;
		fill: var(--ink);
	}
	path {
		stroke: var(--surface);
		stroke-width: 1;
	}
	.off {
		opacity: 0.3;
	}
	.hit {
		fill: transparent;
		stroke: none;
	}
	.ket {
		font-size: 12px;
		color: var(--ink-2);
	}
	.ket b {
		color: var(--ink);
	}
	.ket ul {
		margin: 0 0 6px;
		padding: 0;
		list-style: none;
	}
	.ket li {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.ket i {
		width: 11px;
		height: 11px;
		border-radius: 2px;
		outline: 1px solid var(--line);
	}
	.on {
		min-height: 2.8em;
		margin-top: 6px;
	}
</style>
