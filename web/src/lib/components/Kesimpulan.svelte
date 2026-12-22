<!-- Kartu kesimpulan: satu kalimat, lencana keyakinan, dan sumber yang ikut dihitung. -->
<script lang="ts">
	import { app } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { num, pct } from '../util/format';
	import { fmtDayClock, fmtIsoDate, zoneLabel } from '../util/time';
	import ConfidenceBadge from './ConfidenceBadge.svelte';
	import PickNote from './PickNote.svelte';
	import Panel from './Panel.svelte';

	const status = $derived(panelStatus(app.forecast.view, app.now, (e) => e.data.summary.text.trim() === '' && e.data.hourly.times.length === 0));
	const f = $derived(app.forecast.data);
	const loc = $derived(f?.location ?? null);
	const experimental = $derived(f?.summary.confidence_status !== 'validated');

	// bobot yang relevan dengan variabel terpilih (angin belum punya bobot sendiri)
	const weights = $derived(f ? (app.variable === 'suhu' ? f.weights.t : f.weights.rain) : {});
	const sources = $derived(
		(f?.summary.sources ?? []).map((id) => ({ id, label: app.sourceLabel(id), w: weights[id] ?? null })).sort((a, b) => (b.w ?? 0) - (a.w ?? 0))
	);
	const lender = $derived(loc?.weights_from ? app.locationName(loc.weights_from) : null);
</script>

<Panel title="Kesimpulan" id="kesimpulan" {status} onretry={app.forecast.retry} skeleton="150px" emptyText="Belum ada prakiraan untuk lokasi ini.">
	{#if f && loc}
		<div class="where">
			<span class="loc">{loc.name}</span>
			{#if !loc.verified}<span class="flag">Belum terverifikasi</span>{/if}
		</div>
		{#if app.tapInfo}<div class="tapnote"><PickNote bare /></div>{/if}

		{#if f.summary.text}
			<p class="sentence">{f.summary.text}</p>
		{:else}
			<p class="sentence muted">Kalimat kesimpulan belum tersedia untuk periode ini.</p>
		{/if}

		<div class="meta">
			<ConfidenceBadge label={f.summary.confidence_label} value={f.summary.confidence} {experimental} />
			{#if f.summary.period_from > 0 && f.summary.period_to > f.summary.period_from}
				<span class="period">
					Berlaku {fmtDayClock(f.summary.period_from, app.offsetS)} sampai {fmtDayClock(f.summary.period_to, app.offsetS)}
					{zoneLabel(app.offsetS)}
				</span>
			{/if}
		</div>
		{#if experimental && f.summary.confidence_label}
			<p class="fine">Label keyakinan masih eksperimental: belum lolos validasi terhadap kejadian sebenarnya.</p>
		{/if}

		{#if f.summary.bmkg_text}
			<p class="bmkg">{f.summary.bmkg_text}</p>
		{/if}

		<div class="sources">
			<p class="src-head">
				{sources.length > 0 ? `Dihitung dari ${sources.length} sumber${app.variable !== 'angin' ? `, bobot ${app.variable === 'suhu' ? 'suhu' : 'hujan'}` : ''}:` : 'Daftar sumber tidak tersedia.'}
			</p>
			{#if sources.length > 0}
				<ul>
					{#each sources as s (s.id)}
						<li>{s.label}{#if s.w !== null && app.variable !== 'angin'}<span class="w tnum">{pct(s.w)}</span>{/if}</li>
					{/each}
				</ul>
			{/if}
			<p class="basis">
				{#if f.weights.basis === 'verified'}
					Bobot dari verifikasi {f.weights.n_days} hari terakhir{loc.station ? ` terhadap stasiun ${loc.station.icao} (${num(loc.station.distance_km, 0)} km dari titik ini)` : ''}.
				{:else if f.weights.basis === 'borrowed'}
					<span class="flag">Bobot pinjaman</span>
					Lokasi ini tidak punya stasiun observasi. Bobot diambil dari {lender ?? 'lokasi lain'} dan belum diverifikasi di sini.
				{:else}
					<span class="flag">Bobot rata</span>
					Belum ada verifikasi, jadi semua sumber diberi bobot sama.
				{/if}
			</p>
		</div>

		{#if f.daily.length > 0}
			<ul class="daily">
				{#each f.daily.slice(0, 4) as d (d.date)}
					<li>
						<span class="d-day">{fmtIsoDate(d.date)}</span>
						<span class="d-t tnum">{num(d.t_min, 0)}–{num(d.t_max, 0)} °C</span>
						<span class="d-p tnum" title="Peluang hujan harian">
							<span class="bar" style:--p={d.rain_prob ?? 0} aria-hidden="true"></span>{pct(d.rain_prob)}
						</span>
						<span class="d-text">{d.text}</span>
						{#if d.confidence_label}<span class="d-c">keyakinan {d.confidence_label}{experimental ? ' (eksperimental)' : ''}</span>{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</Panel>


<style>
	.where {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 6px;
	}
	.tapnote {
		margin: -2px 0 8px;
	}
	.loc {
		font-weight: 700;
		font-size: 15px;
	}
	.sentence {
		font-size: 21px;
		line-height: 1.28;
		font-weight: 620;
		font-stretch: 94%;
		letter-spacing: -0.01em;
		text-wrap: pretty;
		max-width: 34em;
	}
	.sentence.muted {
		color: var(--ink-2);
		font-weight: 500;
	}
	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
		margin-top: 12px;
	}
	.period {
		font-size: 13px;
		color: var(--ink-2);
	}
	.fine {
		margin-top: 6px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.bmkg {
		margin-top: 12px;
		padding-left: 10px;
		border-left: 3px solid var(--s7);
		font-size: 14px;
	}
	.sources {
		margin-top: 14px;
		font-size: 13px;
	}
	.src-head {
		color: var(--ink-2);
	}
	.sources ul {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: 4px 6px;
		margin: 6px 0 0;
		padding: 0;
	}
	.sources li {
		display: inline-flex;
		align-items: baseline;
		gap: 6px;
		padding: 2px 8px;
		border: 1px solid var(--line);
		border-radius: 999px;
		font-weight: 550;
	}
	.w {
		color: var(--ink-2);
		font-weight: 500;
	}
	.basis {
		margin-top: 8px;
		color: var(--ink-2);
		line-height: 1.5;
	}
	.daily {
		list-style: none;
		margin: 14px 0 0;
		padding: 0;
		border-top: 1px solid var(--line);
	}
	.daily li {
		display: grid;
		grid-template-columns: 86px 82px 74px minmax(0, 1fr);
		align-items: baseline;
		gap: 2px 10px;
		padding: 7px 0;
		border-bottom: 1px solid var(--line);
		font-size: 13px;
	}
	.d-day {
		font-weight: 650;
	}
	.d-p {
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
	.d-text {
		color: var(--ink-2);
		grid-column: 4;
	}
	.d-c {
		grid-column: 4;
		font-size: 12px;
		color: var(--ink-3);
	}
	@media (max-width: 480px) {
		.sentence {
			font-size: 18px;
		}
		.daily li {
			grid-template-columns: 78px 76px minmax(0, 1fr);
		}
		.d-text,
		.d-c {
			grid-column: 1 / -1;
		}
	}
</style>
