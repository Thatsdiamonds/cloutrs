<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
</script>

<div class="err" role="alert">
	<h1>{page.status === 404 ? 'Halaman tidak ditemukan' : 'Terjadi galat'}</h1>
	<p>{page.error?.message ?? ''}</p>
	<a class="btn primary" href={resolve('/')}>Kembali ke prakiraan</a>
</div>

<style>
	.err {
		margin: auto;
		padding: 24px;
		display: grid;
		gap: 10px;
		justify-items: start;
	}
	h1 {
		font-size: 20px;
	}
	a {
		text-decoration: none;
	}
</style>
