<!--
  Ringkasan per hari: kapan dan seberapa banyak. Tiap baris adalah tombol yang memindahkan waktu
  terpilih ke jam paling menonjol pada hari itu. Baris hari ini hanya mencakup jam yang tersisa begitu
  blok pertamanya lewat. Hari yang prakiraannya belum utuh tidak ditampilkan.
-->
<script lang="ts">
	import type { ForecastData, ForecastDay, WeightBasis } from '../api/types';
	import { rainProb, TERMS } from '../copy';
	import type { Variable } from '../state/app.svelte';
	import { amountText, blockStamp, clockInDay, clockRange, compassLong, dailyRainCategory, isPartialDay, peakHour, rainPeakNote, relativeDay, tempRange, type BlockView } from '../util/card';
	import { num, pct } from '../util/format';
	import { fmtIsoDate } from '../util/time';
	import ConfidenceBadge from './ConfidenceBadge.svelte';

	interface Props {
		days: ForecastDay[];
		hourly: ForecastData['hourly'];
		blocks: BlockView[];
		variable: Variable;
		/** menentukan arti kolom peluang */
		basis: WeightBasis;
		offsetS: number;
		nowS: number;
		/** waktu terpilih; null selama mengikuti "sekarang" */
		selectedT: number | null;
		experimental: boolean;
		/** tanggal yang prakiraan BMKG-nya berbeda dari gabungan */
		differs: ReadonlySet<string>;
		/** null = kembali mengikuti "sekarang" */
		onselect: (t: number | null) => void;
	}
	let { days, hourly, blocks, variable, basis, offsetS, nowS, selectedT, experimental, differs, onselect }: Props = $props();

	// label keyakinan harian hanya berbicara tentang hujan
	const hasConf = $derived(variable === 'hujan' && days.some((d) => d.confidence_label !== null));

	const probCopy = $derived(rainProb(basis));

	const rows = $derived(
		days.map((d) => {
			const rel = relativeDay(d, nowS);
			const today = rel === 'hari ini';
			const partial = isPartialDay(d);
			// blok yang lewat sejak payload dibuat tidak ikut dibaca, padahal angka harinya masih mencakupnya
			const cut = today && !blocks.some((b) => b.from === d.from);
			// tanpa jam yang menonjol: tengah hari, atau "sekarang" untuk hari ini
			let target: number | null = today ? null : d.from + 12 * 3600;
			let what: string;
			let when = '';
			if (variable === 'hujan') {
				const amount = amountText(d.precip);
				what = amount ?? 'takaran belum tersedia';
				const note = rainPeakNote(blocks, d, cut, offsetS);
				when = note.text;
				if (note.peak) target = blockStamp(note.peak.from);
			} else {
				const top = peakHour(hourly.times, variable === 'suhu' ? hourly.t : hourly.ws, today ? nowS : d.from, d.to);
				if (top) target = top.t;
				const lead = cut ? 'mulai sekarang tertinggi' : 'tertinggi';
				if (!top) what = 'belum tersedia';
				else if (variable === 'suhu') what = `${lead} ${num(top.v, 0)} °C`;
				else what = `${lead} ${num(top.v, 0)} km/jam${hourly.wd[top.i] != null ? ` dari ${compassLong(hourly.wd[top.i])}` : ''}`;
				if (top) when = `pukul ${clockInDay(top.t, d.to, offsetS)}`;
			}
			// batas kategori BMKG berlaku untuk takaran 24 jam, bukan untuk sisa hari
			const category = variable === 'hujan' && !partial ? dailyRainCategory(d.precip) : null;
			return {
				d,
				target,
				what,
				when,
				name: partial ? 'Sisa hari ini' : today ? 'Hari ini' : rel === 'besok' ? 'Besok' : fmtIsoDate(d.date),
				title: `${fmtIsoDate(d.date, true)}${partial ? `, ${clockRange(d.from, d.to, offsetS)}` : ''}${category ? `: ${category} menurut takaran model` : ''}. Klik untuk menampilkannya di peta.`,
				pressed: selectedT !== null && selectedT > d.from && selectedT <= d.to
			};
		})
	);
</script>

<div class={['days', { conf: hasConf }]}>
	<div class="head" aria-hidden="true">
		<span>Per hari</span>
		<span>Suhu</span>
		<span title={probCopy.explain}>{probCopy.head}</span>
		<span>{variable === 'hujan' ? 'Takaran model (tidak diverifikasi)' : variable === 'suhu' ? 'Terpanas' : 'Angin terkencang'}</span>
		{#if hasConf}<span>Keyakinan {#if experimental}<br />({TERMS.experimental}){/if}</span>{/if}
	</div>
	<ul>
		{#each rows as r (r.d.date)}
			<li>
				<button type="button" aria-pressed={r.pressed} title={r.title} onclick={() => onselect(r.target)}>
					<span class="name">{r.name}</span>
					<span class={['tnum', { lead: variable === 'suhu' }]}><span class="sr-only">suhu{' '}</span>{tempRange(r.d.t_min, r.d.t_max)}</span>
					<span class={['prob tnum', { lead: variable === 'hujan' }]}>
						<span class="bar" style:--p={r.d.rain_prob ?? 0} aria-hidden="true"></span><span class="sr-only">{probCopy.name}{' '}</span>{pct(r.d.rain_prob)}
					</span>
					<span class="what tnum">
						{r.what}{#if r.when}<span class="when">, {r.when}</span>{/if}
						{#if differs.has(r.d.date)}<span class="diff">BMKG berbeda</span>{/if}
					</span>
					{#if hasConf}<ConfidenceBadge label={r.d.confidence_label} {experimental} compact />{/if}
				</button>
			</li>
		{/each}
	</ul>
</div>

<style>
	.days {
		--cols: 82px 66px 72px minmax(0, 1fr);
	}
	.days.conf {
		--cols: 82px 66px 72px minmax(0, 1fr) 82px;
	}
	.head,
	button {
		display: grid;
		grid-template-columns: var(--cols);
		align-items: center;
		gap: 2px 8px;
		width: 100%;
	}
	.head {
		align-items: end;
		padding-bottom: 3px;
		font-size: 11.5px;
		line-height: 1.2;
		color: var(--ink-2);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		border-top: 1px solid var(--line);
	}
	button {
		min-height: 28px;
		padding: 4px 0;
		border: 0;
		background: none;
		font-size: 13px;
		line-height: 1.3;
		text-align: left;
		cursor: pointer;
		transition: background-color var(--dur-1) var(--ease-out);
	}
	button:hover {
		background: var(--surface-2);
	}
	button:active,
	button[aria-pressed='true'] {
		background: var(--nila-soft);
	}
	button[aria-pressed='true'] {
		box-shadow: -3px 0 0 var(--nila);
	}
	.name,
	.lead {
		font-weight: 650;
	}
	.name {
		white-space: nowrap;
	}
	.prob {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	.bar {
		width: 26px;
		height: 6px;
		border-radius: 3px;
		background: linear-gradient(90deg, var(--s1) calc(var(--p) * 100%), var(--line) 0);
	}
	.when {
		color: var(--ink-2);
	}
	.diff {
		margin-left: 4px;
		padding: 0 5px;
		border: 1px solid var(--s7);
		border-radius: 999px;
		font-size: 11.5px;
		white-space: nowrap;
	}
	@media (max-width: 480px) {
		.days,
		.days.conf {
			--cols: 62px 62px minmax(0, 1fr);
		}
		.head span:nth-child(n + 4) {
			display: none;
		}
		.what {
			grid-column: 1 / -1;
		}
	}
</style>
