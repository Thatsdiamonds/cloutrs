<!--
  Penanda waktu di atas satu lajur timeline. Semua lajur (kanvas maupun DOM) memakai komponen ini,
  jadi tiap penanda punya satu rupa di mana pun:
    masa lalu      : arsir tipis dari tepi kiri sampai "sekarang"
    sekarang       : garis putus-putus abu-abu
    kursor         : garis utuh 1 px
    waktu terkunci : garis utuh 2 px dengan kepala di atasnya
    sebagian model : arsir miring pada jam yang didukung lebih sedikit model

  Posisi dipasang langsung tanpa transisi: kursor dan garis terkunci adalah alat ukur, dan
  melunakkan geraknya akan menampilkan jam yang tidak sedang ditunjuk.
-->
<script lang="ts">
	import { framePos, type TimeMarks } from '../util/axis';

	interface Props {
		marks: TimeMarks;
		/** kursor digambar di sini; false untuk lajur kanvas yang kursornya digambar grafiknya sendiri */
		cursor?: boolean;
	}
	let { marks, cursor = true }: Props = $props();

	const f = $derived(marks.frame);
	const inside = (t: number | null): t is number => t !== null && t >= f.min && t <= f.max;
	const clamp = (p: number): number => Math.min(100, Math.max(0, p));
	const pastTo = $derived(marks.nowAt === null ? 0 : clamp(framePos(f, marks.nowAt)));
	const thin = $derived(
		marks.thin
			.filter((r) => r.to > f.min && r.from < f.max)
			.map((r) => {
				const left = clamp(framePos(f, r.from));
				return { key: r.from, left, width: clamp(framePos(f, r.to)) - left };
			})
	);
</script>

{#if pastTo > 0}<i class="past" style:width="{pastTo}%" aria-hidden="true"></i>{/if}
{#each thin as r (r.key)}<i class="thin" style:left="{r.left}%" style:width="{r.width}%" aria-hidden="true"></i>{/each}
{#if inside(marks.nowAt)}<i class="now" style:left="{framePos(f, marks.nowAt)}%" aria-hidden="true"></i>{/if}
{#if inside(marks.lockT)}<i class="lock" style:left="{framePos(f, marks.lockT)}%" aria-hidden="true"></i>{/if}
{#if cursor && inside(marks.hoverT)}<i class="cur" style:left="{framePos(f, marks.hoverT)}%" aria-hidden="true"></i>{/if}

<style>
	i {
		position: absolute;
		top: 0;
		bottom: 0;
		pointer-events: none;
	}
	.past {
		left: 0;
		background: color-mix(in srgb, var(--ink) 4.5%, transparent);
	}
	.thin {
		background: repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in srgb, var(--soga) 30%, transparent) 4px 5px);
	}
	.now,
	.cur,
	.lock {
		width: 0;
	}
	.now {
		border-left: 1.5px dashed var(--ink-2);
	}
	.cur {
		border-left: 1px solid var(--nila);
	}
	.lock {
		margin-left: -1px;
		border-left: 2px solid var(--nila);
	}
	.lock::before {
		content: '';
		position: absolute;
		top: 0;
		left: -5px;
		border: 4px solid transparent;
		border-top: 5px solid var(--nila);
		border-bottom: 0;
	}
</style>
