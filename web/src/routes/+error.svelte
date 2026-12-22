<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
</script>

<div class="err" role="alert">
	<h1>{page.status === 404 ? 'Halaman tidak ditemukan' : 'Halaman ini gagal dibuka'}</h1>
	<p>{page.status === 404 ? 'Alamat ini tidak ada di Clout.' : 'Data tersimpan Anda aman. Muat ulang halaman, atau kembali ke prakiraan.'}</p>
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
