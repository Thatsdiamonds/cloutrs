<!-- Legenda angka untuk tabel berwarna; warnanya sama dengan kelas sel di DataTable. -->
<script lang="ts">
	import { num } from '../../util/format';

	interface Props {
		kind: 'dua' | 'netral';
		lo: number;
		hi: number;
		unit?: string;
		left?: string;
		right?: string;
		digits?: 0 | 1 | 2;
	}
	let { kind, lo, hi, unit = '', left = '', right = '', digits = 1 }: Props = $props();
	const DUA = ['s1 52', 's1 32', 's1 16', 's1 0', 's2 16', 's2 32', 's2 52'];
	const NETRAL = ['ink-2 0', 'ink-2 9', 'ink-2 19', 'ink-2 30', 'ink-2 86', 'ink 92'];
	const steps = $derived((kind === 'dua' ? DUA : NETRAL).map((s) => s.split(' ')));
</script>

<p class="skala tnum">
	<span>{num(lo, digits)}{left ? ` ${left}` : ''}</span>
	{#each steps as [c, p] (`${c}${p}`)}<i style:background="color-mix(in srgb, var(--{c}) {p}%, var(--surface))"></i>{/each}
	<span>{num(hi, digits)} {unit}{right ? ` ${right}` : ''}</span>
</p>

<style>
	.skala {
		display: flex;
		align-items: center;
		gap: 2px;
		margin-bottom: 4px;
		font-size: 11.5px;
		color: var(--ink-2);
	}
	span {
		margin-inline: 4px;
	}
	i {
		width: 20px;
		height: 10px;
		outline: 1px solid var(--line);
	}
</style>
