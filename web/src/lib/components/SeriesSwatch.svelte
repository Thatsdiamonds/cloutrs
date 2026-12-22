<!--
  Tanda sebuah sumber: bentuknya mengikuti peran (garis tebal = gabungan, cincin = stasiun,
  titik = BMKG, garis tipis = model cuaca), warnanya mengikuti sumber. Selalu didampingi nama.
-->
<script lang="ts">
	import { seriesVar } from '../util/series';

	interface Props {
		id: string;
		role: string;
		/** ukuran ringkas untuk talang baris dan bacaan kursor */
		small?: boolean;
	}
	let { id, role, small = false }: Props = $props();
</script>

<i class={['sw', role, { small }]} style:--c="var({seriesVar(id, role)})" aria-hidden="true"></i>

<style>
	.sw {
		flex: none;
		display: inline-block;
		width: 14px;
		height: 2px;
		border-radius: 1px;
		background: var(--c);
		transition: opacity var(--dur-1) var(--ease-out);
	}
	.sw.small {
		width: 8px;
	}
	.sw.blend {
		height: 4px;
	}
	.sw.observation,
	.sw.official {
		width: 8px;
		height: 8px;
		border-radius: 50%;
	}
	.sw.observation {
		background: var(--surface);
		border: 2px solid var(--c);
	}
	.sw.small.observation,
	.sw.small.official {
		width: 7px;
		height: 7px;
	}
</style>
