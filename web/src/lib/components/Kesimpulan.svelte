<!--
  Kartu kesimpulan. Urutannya mengikuti pertanyaan pembaca: ada peringatan resmi? akan hujan? kapan
  dan seberapa banyak? seyakin apa? apakah BMKG sependapat? Asal-usul angka menyusul paling bawah.
  Setiap peluang disebut bersama rentang waktunya, karena peluang harian dan per blok 3 jam berbeda,
  dan angka hari ini hanya mencakup jam yang tersisa.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { COVERAGE, coverageLine, MAP_TIME, PICK, rainProb, rainProbMeaning, TERMS } from '../copy';
	import type { ForecastDay } from '../api/types';
	import { app } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { blockIndexNow, blockIndexOfStamp, blockViews, bmkgDiffers, bmkgOutlook, bmkgPhrase, clockRange, comparedChance, compassLong, currentHeadline, dayAt, isPartialDay, relativeDay, tempRange } from '../util/card';
	import { kmh, num, pct, temp } from '../util/format';
	import { fmtDayClock, fmtIsoDate, zoneLabel } from '../util/time';
	import { blockLabel, nearestSample } from '../util/timepos';
	import { mergeSearch } from '../util/urlstate';
	import AlertNote from './AlertNote.svelte';
	import BlockStrip from './BlockStrip.svelte';
	import ConfidenceBadge from './ConfidenceBadge.svelte';
	import DayRows from './DayRows.svelte';
	import NumberBasis from './NumberBasis.svelte';
	import Panel from './Panel.svelte';
	import StationNow from './StationNow.svelte';

	const status = $derived(panelStatus(app.forecast.view, app.now, (e) => e.data.summary.text.trim() === '' && e.data.hourly.times.length === 0));
	const f = $derived(app.forecast.data);
	const loc = $derived(f?.location ?? null);
	const experimental = $derived(f?.summary.confidence_status !== 'validated');
	const zone = $derived(zoneLabel(app.offsetS));

	const blocks = $derived(f ? blockViews(f, app.now) : []);
	// hari yang prakiraannya belum utuh tidak punya peluang harian; blok jamnya tetap ada di pita
	const days = $derived((f?.daily ?? []).filter((d) => d.to > app.now && d.rain_prob !== null).slice(0, 4));
	/** hari yang dibicarakan kalimat kesimpulan */
	const headDay = $derived(f ? dayAt(f.daily, f.summary.period_from) : null);
	const headPartial = $derived(headDay !== null && isPartialDay(headDay));
	const headName = $derived(headDay ? `${headPartial ? 'sisa ' : ''}${dayWord(headDay)}` : '');
	const basis = $derived(f?.weights.basis ?? 'equal');
	const probStation = $derived((loc?.station ?? loc?.nearest_station)?.name.split(',')[0] ?? null);

	function dayWord(d: ForecastDay): string {
		return relativeDay(d, app.now) ?? fmtIsoDate(d.date);
	}

	/** kalimat server, dengan "Besok" atau "Hari ini" menurut jam perangkat sekarang */
	const headline = $derived(f ? currentHeadline(f.summary.text, f.summary.period_from, app.forecast.env?.generated_at ?? app.now, app.now, app.offsetS) : '');

	/* ---------- waktu terpilih, dibaca dari payload peta supaya angkanya persis yang tampil di peta ---------- */
	const atMap = $derived.by(() => {
		const m = app.map.data;
		const pos = app.mapShown;
		const p = m?.points.find((x) => x.location_id === loc?.id);
		if (!m || !pos || !p) return null;
		// angka yang dibacakan selalu milik satu jam data, juga selama pemutaran berada di antara dua jam
		const i = nearestSample(pos, m.times.length);
		return { t: m.times[i], prob: p.rain_prob[i] ?? null, temp: p.t[i] ?? null, ws: p.ws[i] ?? null, wd: p.wd[i] ?? null };
	});
	const selectedT = $derived(app.followingNow ? null : app.mapMissesSelection ? app.cursorT : (atMap?.t ?? app.cursorT));

	/** Memilih jam dari kartu. Rentang peta ikut dilebarkan bila jam itu berada di luarnya. */
	function select(t: number | null): void {
		if (t !== null) {
			const need = (t - app.now) / 3600 + 1;
			const range = need <= 24 ? 24 : need <= 48 ? 48 : 72;
			if (range > app.rangeH) {
				app.rangeH = range;
				app.savePrefs();
			}
		}
		app.selectTime(t);
	}

	/* ---------- BMKG ---------- */
	const outlooks = $derived(
		(f?.daily ?? [])
			.filter((d) => d.to > app.now)
			.map((d) => {
				// seluruh rentang baris itu masih di depan; untuk sisa hari rentangnya sendiri lebih pendek dari 24 jam
				const o = bmkgOutlook(blocks, d.from, d.to);
				const whole = blocks.some((b) => b.from === d.from);
				return { d, o, whole, differs: o !== null && bmkgDiffers(o, d.rain_prob, whole) };
			})
	);
	const official = $derived(outlooks.find((x) => x.d === headDay) ?? outlooks[0] ?? null);
	const clash = $derived(outlooks.find((x) => x.differs) ?? null);
	const differs = $derived(new Set(outlooks.filter((x) => x.differs).map((x) => x.d.date)));

	/* ---------- suhu dan angin ---------- */
	const lead = $derived.by(() => {
		if (!f || app.variable === 'hujan' || f.hourly.times.length === 0) return null;
		const i = app.nowIndexOn(f.hourly.times);
		const h = f.hourly;
		const what = app.variable;
		if (!app.coversNow(h.times)) return `Prakiraan ${what} yang tersimpan berakhir ${fmtDayClock(h.times[h.times.length - 1], app.offsetS)} ${zone}; angka untuk jam ini tidak tersedia.`;
		if (what === 'suhu') {
			const range = headDay && headDay.t_min !== null ? `; ${headName} ${tempRange(headDay.t_min, headDay.t_max)}` : '';
			return `Prakiraan suhu jam ini ${temp(h.t[i] ?? null)}${range}.`;
		}
		const wd = h.wd[i] ?? null;
		return `Prakiraan angin jam ini ${kmh(h.ws[i] ?? null)}${wd !== null ? ` dari ${compassLong(wd)}` : ''}.`;
	});

	/* ---------- tempat yang diklik ---------- */
	const tap = $derived(app.tapInfo && !app.tapInfo.onPoint ? app.tapInfo : null);
	// di dekat batas cakupan satu desimal ditampilkan, supaya jarak dan tandanya tidak bertentangan
	const tapKm = $derived(tap ? num(tap.km, tap.km < 10 || Math.abs(tap.km - app.coverageKm) < 1 ? 1 : 0) : '');
</script>

{#snippet standing()}
	<span class="standing">{TERMS.experimental}, bukan prakiraan resmi</span>
{/snippet}

<Panel
	title="Kesimpulan {TERMS.blend}"
	id="kesimpulan"
	{status}
	onretry={app.forecast.retry}
	aside={standing}
	skeleton="560px"
	emptyText="Belum ada prakiraan untuk lokasi ini."
>
	{#if f && loc}
		<div class="where">
			<span class="loc">{loc.name}</span>
			<span class="cov" data-tier={loc.coverage} title={COVERAGE[loc.coverage].explain}>
				{coverageLine(loc.coverage, loc.nearest_station && { name: loc.nearest_station.name.split(',')[0] }, loc.nearest_station?.distance_km)}
			</span>
		</div>
		{#if tap}
			<p class={['tap', { outside: tap.outside }]}>
				Lokasi terdekat, {tapKm} km dari {TERMS.clickedPlace} {#if tap.coverage}{' '}({COVERAGE[tap.coverage.tier].label.toLowerCase()} di sana){/if}.
				{#if tap.outside}Angka di kartu ini berlaku untuk {loc.name.split(',')[0]}, bukan untuk {TERMS.clickedPlace}.{/if}
			</p>
		{:else if app.tapInfo}
			<p class="sr-only">{PICK.onLocation}</p>
		{/if}

		<AlertNote />

		{#if lead}
			<p class="sentence">{lead}</p>
			{#if app.variable === 'angin'}<p class="fine">Angin adalah rata-rata sederhana {TERMS.weatherModel}, belum dicocokkan dengan pengamatan.</p>{/if}
		{/if}
		{#if f.summary.text}
			<p class={lead ? 'second' : 'sentence'}>{headline}</p>
		{:else if !lead}
			<p class="sentence muted">Kalimat kesimpulan belum tersedia untuk periode ini.</p>
		{/if}
		{#if headDay && headDay.rain_prob !== null}
			<p class="fine">
				{rainProbMeaning(basis, pct(headDay.rain_prob), `${dayWord(headDay)}, ${clockRange(headDay.from, headDay.to, app.offsetS)}`, probStation)}
			</p>
		{/if}

		{#if !lead && f.summary.confidence_label}
			<p class="conf">
				<ConfidenceBadge label={f.summary.confidence_label} value={f.summary.confidence} {experimental} />
				{#if experimental}
					<span class="fine">
						{headPartial ? 'Belum terbukti membedakan prakiraan yang tepat dari yang meleset; belum diuji untuk sisa hari.' : 'Label ini belum terbukti membedakan prakiraan yang tepat dari yang meleset.'}
						{#if loc.coverage === 'observed'}
							<a href="{resolve('/riwayat')}{mergeSearch('', app.urlParams)}#keyakinan-h">Lihat hasil ujinya</a>
						{/if}
					</span>
				{/if}
			</p>
		{/if}

		<div class="bmkg">
			{#if official?.o}
				<p>
					<strong>Prakiraan resmi BMKG</strong>
					{dayWord(official.d)}{official.whole && official.o.complete && !isPartialDay(official.d) ? '' : `, ${clockRange(official.o.from, official.o.to, app.offsetS)}`}: {bmkgPhrase(official.o, app.offsetS, zone)}.
				</p>
			{:else}
				<p><strong>Prakiraan resmi BMKG</strong>{official ? ` ${dayWord(official.d)}` : ''} belum tersedia.</p>
			{/if}
			{#if clash?.o}
				<p class="clash">
					<strong>Berbeda dari {TERMS.blend}</strong> untuk {dayWord(clash.d)}:
					{clash === official ? '' : `BMKG ${bmkgPhrase(clash.o, app.offsetS, zone)}, `}{TERMS.blend}
					{comparedChance(clash.o, clash.d, clash.whole)}. Belum bisa dinilai mana
					yang lebih tepat; untuk keperluan resmi, rujuk BMKG.
				</p>
			{/if}
		</div>

		{#if blocks.length > 0}
			<BlockStrip
				{blocks}
				variable={app.variable}
				{basis}
				offsetS={app.offsetS}
				selected={selectedT === null ? -1 : blockIndexOfStamp(blocks, selectedT)}
				current={blockIndexNow(blocks, app.now)}
				onselect={select}
			/>
		{/if}

		{#if atMap}
			<p class="atmap tnum">
				<span>
					{#if app.mapMissesSelection && app.cursorT !== null}{MAP_TIME.missing(`${fmtDayClock(app.cursorT, app.offsetS)} ${zone}`)}{' '}{/if}<strong>Di peta</strong>{app.mapMissesSelection ? ' sekarang' : ''}, blok {blockLabel(atMap.t, app.offsetS)}: {basis === 'equal' ? rainProb(basis).name : 'hujan'} {pct(atMap.prob)} · {temp(atMap.temp)}{app.variable === 'angin'
						? ` · angin ${kmh(atMap.ws)}${atMap.wd !== null ? ` dari ${compassLong(atMap.wd)}` : ''}`
						: ''}
				</span>
				{#if !app.followingNow}<button class="btn quiet" onclick={() => app.goNow()}>Kembali ke sekarang</button>{/if}
			</p>
		{/if}
		<StationNow {f} />

		{#if days.length > 0}
			<div class="daily">
				<DayRows {days} hourly={f.hourly} {blocks} variable={app.variable} {basis} offsetS={app.offsetS} nowS={app.now} {selectedT} {experimental} {differs} onselect={select} />
			</div>
		{/if}

		<div class="basis"><NumberBasis {f} {blocks} /></div>
	{/if}
</Panel>

<style>
	.standing {
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.where {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 10px;
		margin-bottom: 6px;
	}
	.loc {
		font-weight: 700;
		font-size: 15px;
	}
	.tap {
		margin-bottom: 8px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.tap.outside {
		padding: 6px 10px;
		border-left: 3px solid var(--soga);
		background: var(--soga-soft);
		color: var(--ink);
	}
	.sentence {
		font-size: 18px;
		line-height: 1.3;
		font-weight: 620;
		font-stretch: 94%;
		letter-spacing: -0.005em;
		text-wrap: pretty;
		max-width: 40em;
	}
	.sentence.muted {
		color: var(--ink-2);
		font-weight: 500;
	}
	.second {
		margin-top: 6px;
		font-size: 14px;
		line-height: 1.4;
	}
	.fine {
		margin-top: 3px;
		font-size: 12.5px;
		line-height: 1.4;
		color: var(--ink-2);
	}
	.conf {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-top: 6px;
	}
	.conf .fine {
		margin-top: 0;
		line-height: 1.3;
	}
	.bmkg {
		margin: 8px 0 10px;
		padding-left: 10px;
		border-left: 3px solid var(--s7);
		font-size: 13px;
		line-height: 1.4;
	}
	.clash {
		margin-top: 2px;
	}
	.atmap {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0 10px;
		margin-top: 6px;
		min-height: 22px;
		font-size: 13px;
	}
	.atmap .btn {
		min-height: 22px;
		padding-block: 0;
	}
	.daily {
		margin-top: 10px;
	}
	.basis {
		margin-top: 10px;
	}
	@media (max-width: 480px) {
		.conf {
			flex-wrap: wrap;
		}
	}
</style>
