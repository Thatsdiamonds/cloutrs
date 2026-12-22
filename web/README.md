# Clout web

Frontend Clout: SvelteKit (Svelte 5, SPA statis untuk Cloudflare Pages), MapLibre GL + OpenFreeMap, uPlot, PWA.
Sumber kebenaran bentuk data: `../docs/api-contract.md` (tipenya disalin ke `src/lib/api/types.ts`).

## Menjalankan

```
npm install
npm run dev:mock     # tanpa backend: data simulasi deterministik + panel galat
npm run dev          # terhadap API asli; /v1 di-proxy ke http://127.0.0.1:8787
npm run check        # svelte-check, harus 0 galat 0 peringatan
npm test             # Vitest lapisan data
npm run build        # hasil statis di build/ (fallback SPA: index.html)
npm run build:mock   # build berisi data simulasi (untuk demo tanpa backend)
npm run preview      # menyajikan build/, /v1 tetap di-proxy
```

Uji validasi terhadap API asli (dilewati bila variabelnya kosong):

```
CLOUT_REAL_API=http://127.0.0.1:8787/v1 npx vitest run tests/real-api.test.ts
```

## Variabel lingkungan (waktu build / dev)

| Nama | Bawaan | Arti |
|---|---|---|
| `PUBLIC_API_BASE` | `/v1` | Awalan API. Isi URL penuh bila API beda origin (perlu CORS: izinkan `If-None-Match`, ekspos `ETag`, `Retry-After`, `X-Clout-Age`). |
| `PUBLIC_API_MOCK` | kosong | `1` = pakai data simulasi. `--mode mock` (`dev:mock`, `build:mock`) menyalakannya juga. |
| `CLOUT_API_PROXY` | `http://127.0.0.1:8787` | Tujuan proxy `/v1` untuk `dev` dan `preview`. |

## Mode simulasi dan galat buatan

Tombol "Simulasi" pada pita mode simulasi membuka panel galat; bisa juga lewat URL: `?fault=a,b` dan opsional `&only=kind1,kind2`.
Galat: `timeout http500 http404 ratelimit notready html truncated wrongkind schema nulls stale empty degraded offline slow flaky ai_off ai_fail ai_slow nomap notiles`.
Contoh: `/?fault=http500&only=compare`, `/?fault=stale`, `/?fault=nomap`.

## Perilaku yang perlu diketahui

- **Perbandingan dimuat sesuai permintaan.** `compare` dan `scores` tidak diambil saat halaman dibuka. Keduanya baru
  diambil setelah pengguna memilih titik (ketukan di peta, daftar/pemilih lokasi, atau tautan `?loc=`), disegarkan hanya
  selama titik itu terpilih dan panelnya terlihat, lalu dilepas saat perbandingan ditutup.
- **Ketukan di peta memilih titik data terdekat.** Data hanya ada di titik-titik pada `/v1/locations`. Nama titik dan jarak
  dari tempat yang diketuk selalu ditampilkan; bila jaraknya melebihi `coverage_radius_km` dari payload, pilihan ditandai
  "di luar cakupan". Ketukan di dalam poligon peringatan dini tetap memilih titik terdekat dan menambahkan tombol untuk
  membuka rincian peringatan di tempat itu.
- **Tidak ada daftar lokasi atau sumber yang ditulis tetap di kode.** Jumlah titik, titik yang punya BMKG atau observasi,
  dan radius cakupan semuanya dibaca dari payload.
- **Data lama tetap tampil.** Tiap payload yang lolos validasi disimpan (IndexedDB, cadangan memori) dan ditampilkan dengan
  tanda umur bila server tidak bisa dihubungi; tiap panel punya status muat, kosong, lama, dan galat sendiri.

## Susunan

```
src/lib/api/        http (timeout, retry, de-dup) -> guards (validasi) -> cache (IndexedDB/memori)
                    -> client (SWR + ETag) -> resource (mesin status + penjadwal) ; mock/ (fixtures + backend tiruan)
src/lib/state/      app.svelte.ts (state global), panel.ts (status panel)
src/lib/map/        engine.ts (MapLibre, dimuat malas), points.ts
src/lib/util/       waktu, format angka, sumbu, jarak (geo.ts)
src/lib/components/ TopBar, SourceStatus, MapView, PickNote, TimeSlider, Kesimpulan, Timeline (+LineChart),
                    Scoreboard, ChatDrawer, DevPanel, Attribution, Panel, ConfidenceBadge
src/routes/         / (prakiraan), /riwayat
src/service-worker/ cangkang offline + cadangan cache untuk GET API
tests/              data-layer.test.ts, real-api.test.ts
```

