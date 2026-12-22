<!--
  Peringatan dini BMKG yang mencakup lokasi terpilih atau tempat yang diklik, sebagai pernyataan BMKG
  dan terpisah dari kalimat gabungan. "Tidak ada peringatan di sini" hanya dikatakan bila daftarnya
  segar dan semua peringatan aktif punya poligon.
-->
<script lang="ts">
	import type { Alert } from '../api/types';
	import { TERMS } from '../copy';
	import { app } from '../state/app.svelte';
	import { panelStatus } from '../state/panel';
	import { alertsAt, capLabels, type AlertsAt } from '../util/card';
	import { fmtDayClock, fmtWhen, zoneLabel } from '../util/time';

	const NOTHING: AlertsAt = { covering: [], unmapped: [], elsewhere: 0 };

	const list = $derived(app.alerts.data?.alerts ?? []);
	/**
	 * Umpan peringatannya sendiri harus sehat: payload yang baru dibuat dari umpan yang gagal dibaca
	 * juga kosong, dan kosong seperti itu tidak berarti aman.
	 */
	const feedOk = $derived((app.alerts.env?.health.sources ?? []).every((s) => s.id !== 'bmkg_alerts' || s.state === 'ok'));
	const fresh = $derived(app.online && feedOk && ['ready', 'degraded'].includes(panelStatus(app.alerts.view, app.now).state));
	const missing = $derived(app.alerts.view.failure !== null && app.alerts.view.snap === null);
	const here = $derived(app.location ? alertsAt(list, app.location.lat, app.location.lon, app.now) : NOTHING);
	const clicked = $derived.by(() => {
		const tap = app.tapInfo;
		return tap && !tap.onPoint ? alertsAt(list, tap.lat, tap.lon, app.now).covering.filter((a) => !here.covering.includes(a)) : [];
	});

	function grade(a: Alert): string {
		const { severity, urgency } = capLabels(a);
		return [severity && `tingkat ${severity}`, urgency && `urgensi ${urgency}`].filter(Boolean).join(', ');
	}
	function until(a: Alert): string {
		return a.expires === null ? 'waktu berakhir tidak disebutkan' : `berlaku sampai ${fmtDayClock(a.expires, app.offsetS)} ${zoneLabel(app.offsetS)}`;
	}
</script>

{#snippet item(a: Alert, clickedPlace: boolean)}
	<details class="alert">
		<summary>
			<span class="tri" aria-hidden="true"></span>
			<span>
				<strong>Peringatan dini BMKG{clickedPlace ? ` di ${TERMS.clickedPlace}` : ''}: {a.event || a.headline}</strong>
				<span class="meta">{until(a)}{grade(a) ? ` · ${grade(a)}` : ''} · <span class="more">Rincian</span></span>
			</span>
		</summary>
		<div class="detail">
			{#if a.headline}<p>{a.headline}</p>{/if}
			{#if a.onset !== null}<p>Mulai {fmtWhen(a.onset, app.now, app.offsetS)}.</p>{/if}
			{#if a.areas.length}<p>Wilayah: {a.areas.slice(0, 12).join(', ')}{a.areas.length > 12 ? ` dan ${a.areas.length - 12} wilayah lain` : ''}.</p>{/if}
			{#if a.description}<p>{a.description}</p>{/if}
			{#if a.source_url}<a href={a.source_url} target="_blank" rel="noopener noreferrer">Sumber BMKG</a>{/if}
		</div>
	</details>
{/snippet}

{#each here.covering as a (a.id)}{@render item(a, false)}{/each}
{#each clicked as a (a.id)}{@render item(a, true)}{/each}
{#if missing}
	<p class="line">Peringatan dini BMKG tidak bisa dimuat.</p>
{:else if here.unmapped.length > 0}
	<p class="line">
		{here.unmapped.length} peringatan dini BMKG aktif tanpa peta wilayah, jadi belum tentu mencakup lokasi ini.
		<button class="btn quiet" popovertarget="alerts-pop">Periksa daftarnya</button>
	</p>
{:else if here.covering.length === 0 && here.elsewhere > 0 && fresh}
	<p class="line">
		Tidak ada peringatan dini BMKG yang mencakup lokasi ini; {here.elsewhere} di wilayah lain.
		<button class="btn quiet" popovertarget="alerts-pop">Lihat</button>
	</p>
{:else if here.covering.length === 0 && !fresh && app.alerts.view.snap !== null}
	<p class="line">Daftar peringatan dini BMKG belum diperbarui, jadi ada tidaknya peringatan di lokasi ini belum bisa dipastikan.</p>
{/if}

<style>
	.alert {
		margin-bottom: 8px;
		border-left: 3px solid var(--alert);
		background: var(--surface-2);
		font-size: 13px;
		line-height: 1.4;
	}
	summary {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		padding: 6px 10px;
		cursor: pointer;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	.tri {
		flex: none;
		margin-top: 4px;
		border: 6px solid transparent;
		border-top: 0;
		border-bottom: 10px solid var(--alert);
	}
	.meta {
		display: block;
		color: var(--ink-2);
	}
	.more {
		color: var(--nila);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.detail {
		display: grid;
		gap: 4px;
		padding: 0 10px 8px 30px;
	}
	.line {
		margin-bottom: 6px;
		font-size: 12.5px;
		color: var(--ink-2);
	}
	.line .btn {
		min-height: 0;
		padding: 0 4px;
		font-size: inherit;
	}
</style>
