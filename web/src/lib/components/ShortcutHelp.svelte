<!--
  Panel bantuan pintasan papan ketik. Isinya daftar pintasan yang sedang terdaftar (lihat lib/keys.ts),
  jadi selalu sama dengan yang benar-benar berlaku di halaman ini.
  Memakai <dialog> modal: fokus terkurung di dalamnya, Escape menutup, dan fokus kembali ke elemen pembuka.
-->
<script lang="ts">
	import { HELP, SHORTCUT_GROUP_LABEL } from '../copy';
	import { keyCaps, onShortcutsChange, shortcutGroups, type Shortcut } from '../keys';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	let dialog = $state<HTMLDialogElement | null>(null);
	let groups = $state.raw(shortcutGroups());
	let opener: Element | null = null;
	let closeBtn = $state<HTMLButtonElement | null>(null);

	// komponen lain mendaftar dan mencabut pintasannya saat dipasang dan dilepas
	$effect(() => onShortcutsChange(() => (groups = shortcutGroups())));

	$effect(() => {
		const el = dialog;
		if (!el) return;
		if (open && !el.open) {
			opener = document.activeElement;
			groups = shortcutGroups();
			el.showModal();
			closeBtn?.focus();
		} else if (!open && el.open) {
			el.close();
		}
	});

	function closed() {
		open = false;
		const back = opener;
		opener = null;
		if (back instanceof HTMLElement && back.isConnected) back.focus();
	}

	function capsOf(s: Shortcut): string[][] {
		if (s.caps) return [s.caps];
		return (Array.isArray(s.keys) ? s.keys : [s.keys]).map(keyCaps);
	}

	function runAction(s: Shortcut) {
		open = false;
		s.run?.(null);
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<dialog
	bind:this={dialog}
	class="help"
	aria-labelledby="help-title"
	onclose={closed}
	onclick={(e) => {
		if (e.target === dialog) open = false; // klik di luar isi panel
	}}
	onkeydown={(e) => {
		// Escape menutup panel ini saja, bukan laci lain yang juga mendengarkan Escape
		if (e.key === 'Escape') e.stopPropagation();
	}}
>
	<div class="body">
		<header>
			<h2 id="help-title">{HELP.title}</h2>
			<button class="btn quiet" bind:this={closeBtn} onclick={() => (open = false)}>{HELP.close}</button>
		</header>

		{#if groups.length === 0}
			<p class="note">{HELP.empty}</p>
		{/if}

		<div class="groups">
			{#each groups as g (g.group)}
				<section aria-labelledby="help-{g.group}">
					<h3 id="help-{g.group}">{SHORTCUT_GROUP_LABEL[g.group]}</h3>
					<dl>
						{#each g.items as s (s.id)}
							<div class="row">
								<dt>
									{#each capsOf(s) as combo, i (i)}
										{#if i > 0}<span class="or" aria-hidden="true">/</span><span class="sr-only"> atau </span>{/if}
										<span class="combo">
											{#each combo as c, j (j)}{#if j > 0 && !s.caps}<span class="plus">+</span>{/if}<kbd>{c}</kbd>{/each}
										</span>
									{/each}
								</dt>
								<dd>
									{s.label}
									{#if s.action && s.run}
										<button class="btn act" onclick={() => runAction(s)}>{s.action}</button>
									{/if}
								</dd>
							</div>
						{/each}
					</dl>
				</section>
			{/each}
		</div>

		<p class="note">{HELP.note}</p>
	</div>
</dialog>

<style>
	.help {
		width: min(940px, calc(100vw - 32px));
		max-height: calc(100dvh - 48px);
		padding: 0;
		border: 1px solid var(--line-strong);
		border-radius: 8px;
		background: var(--surface);
		color: var(--ink);
		box-shadow: var(--shadow);
		opacity: 1;
		transform: none;
		transition:
			opacity var(--dur-2) var(--ease-out),
			transform var(--dur-2) var(--ease-out-expo);
	}
	@starting-style {
		.help[open] {
			opacity: 0;
			transform: translateY(8px) scale(0.98);
		}
	}
	.help::backdrop {
		background: rgb(12 18 23 / 0.38);
	}
	.body {
		display: grid;
		gap: 14px;
		padding: 16px 20px 18px;
	}
	/* dua kolom di layar lebar, supaya semua pintasan terbaca tanpa menggulung */
	.groups {
		columns: 380px 2;
		column-gap: 32px;
	}
	section {
		break-inside: avoid;
		padding-bottom: 14px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	h2 {
		font-size: 17px;
		font-stretch: 108%;
	}
	h3 {
		margin: 0 0 6px;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--ink-2);
	}
	dl {
		margin: 0;
		display: grid;
		gap: 0;
	}
	.row {
		display: grid;
		grid-template-columns: minmax(150px, 42%) 1fr;
		align-items: center;
		gap: 12px;
		padding: 5px 0;
		border-top: 1px solid var(--line);
		font-size: 13.5px;
	}
	dt {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 6px;
	}
	dd {
		margin: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 4px 10px;
	}
	.combo {
		display: inline-flex;
		align-items: center;
		gap: 3px;
	}
	.plus,
	.or {
		color: var(--ink-2);
		font-size: 12px;
	}
	.act {
		min-height: 26px;
		padding: 1px 9px;
		font-size: 12.5px;
	}
	.note {
		font-size: 12.5px;
		color: var(--ink-2);
	}
</style>
