# Clout web

Frontend Clout: SvelteKit (Svelte 5, SPA statis untuk Cloudflare Pages), MapLibre GL + OpenFreeMap, uPlot, PWA.
Sumber kebenaran bentuk data: `../docs/api-contract.md` (tipenya disalin ke `src/lib/api/types.ts`).

## Menjalankan

```
npm install
npm run dev:mock     # tanpa backend: data simulasi deterministik + panel galat
npm run dev          # terhadap API asli; /v1 di-proxy ke http://127.0.0.1:8787
npm run check        # svelte-check, harus 0 galat 0 peringatan
npm test             # Vitest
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
Galat: `timeout http500 http404 ratelimit notready html truncated wrongkind schema nulls stale empty degraded alertsfail frozen offline slow flaky ai_off ai_fail ai_slow nomap notiles`.
Contoh: `/?fault=http500&only=compare`, `/?fault=stale`, `/?fault=nomap`, `/?fault=alertsfail` (umpan peringatan dini gagal), `/?fault=frozen`
(satu model macet dan keluar dari gabungan).

## Perilaku yang perlu diketahui

- **Perbandingan dimuat sesuai permintaan.** `compare` dan `scores` tidak diambil saat halaman dibuka. Keduanya baru
  diambil setelah pengguna memilih lokasi (klik di peta, pemilih lokasi, atau tombol "Lihat perbandingan"). Tautan
  `?loc=` atau `?tap=` saja hanya memilih lokasi; perbandingan ikut terbuka hanya bila tautannya menyebut `cmp=1`, yang
  ditulis aplikasi selama perbandingan sedang terbuka. Setelah dibuka, keduanya disegarkan hanya selama lokasi itu terpilih dan panelnya terlihat, lalu dilepas saat perbandingan ditutup.
- **Klik di peta memilih lokasi terdekat.** Data hanya ada untuk lokasi pada `/v1/locations`. Nama lokasi dan jarak dari
  tempat yang diklik selalu ditampilkan, beserta jangkauan observasi di tempat yang diklik itu. Bila jaraknya melebihi
  `coverage_radius_km` dari payload, pilihan ditandai "Jauh dari lokasi". Klik di dalam poligon peringatan dini tetap
  memilih lokasi terdekat dan menambahkan tombol untuk membuka rincian peringatan di tempat itu.
- **Angka di peta sama dengan angka di kartu.** Untuk hujan, penanda peta dan baris "Di peta" memakai peluang blok 3 jam
  yang memuat jam pada pemutar waktu. Peluang harian selalu disebut bersama rentang jamnya.
- **Peluang hujan berarti hujan tercatat di stasiun**, berapa pun lebatnya, jadi tidak pernah diberi ambang mm. Di lokasi
  yang bobotnya rata (`weights.basis: 'equal'`) angkanya disebut "porsi model". Ambang mm hanya muncul pada takaran dan
  suara model. Sebutannya ada di `rainProb` dan `rainProbMeaning` di `src/lib/copy.ts`.
- **Hari ini berarti jam yang tersisa.** Bila `to - from` sebuah baris harian kurang dari 24 jam, barisnya bernama "Sisa hari
  ini", rentang jamnya disebut, dan kategori hujan harian BMKG (yang berlaku untuk 24 jam) tidak dipakai.
- **Peluang per blok 3 jam tidak pernah diberi frasa.** Yang tampil angkanya saja, disertai catatan bahwa di atas 40% hujan
  tercatat hanya pada sekitar sepertiga kasus, dan bahwa peluang per 3 jam belum terbukti lebih baik daripada klimatologi.
  Hasil uji yang dikutip di layar dikumpulkan di `VALIDATION` di `src/lib/copy.ts`; perbarui bila ujinya diulang.
- **Daftar peringatan yang kosong belum berarti aman.** "Tidak ada peringatan dini" hanya ditulis bila `bmkg_alerts` di
  `health.sources` berstatus `ok` dan payload-nya segar. Selain itu tertulis "belum bisa dicek sejak" beserta jamnya.
- **"Sekarang" adalah jam yang sedang berjalan.** Cap jam di payload menandai akhir jamnya, jadi pukul 12.30 dibaca dari
  cap 13.00 (blok 12.00–15.00). Bila data yang tersimpan tidak lagi memuat jam ini, kartu dan pemutar waktu mengatakannya
  dan tidak menyebut angka sebagai "sekarang". Kata "Hari ini", "Besok", atau "Sisa hari ini" pada kalimat
  kesimpulan disesuaikan dengan jam perangkat.
- **Tidak ada daftar lokasi atau sumber yang ditulis tetap di kode.** Jumlah lokasi, lokasi yang punya BMKG atau stasiun,
  dan semua radius dibaca dari payload.
- **Data lama tetap tampil.** Tiap payload yang lolos validasi disimpan (IndexedDB, cadangan memori) dan ditampilkan dengan
  tanda umur bila server tidak bisa dihubungi; tiap panel punya status muat, kosong, lama, dan galat sendiri.

## Peta dan jangkauan observasi

Lapisan "Jangkauan observasi" menandai tiga tingkat berdasarkan jarak ke stasiun terdekat. Radiusnya dibaca dari
`observed_radius_km` dan `derived_radius_km`; lapisannya dinyalakan atau dimatikan lewat kotak centang di legenda.

| Tingkat | Di peta | Akibatnya di panel |
|---|---|---|
| Teramati stasiun | lingkaran bergaris utuh | skor, riwayat, dan label keyakinan tersedia |
| Diturunkan dari stasiun terdekat | lingkaran putus-putus | skor yang tampil milik lokasi asal bobotnya, dan disebutkan begitu |
| Verifikasi tidak tersedia | arsiran abu-abu | tanpa label keyakinan dan tanpa skor |

Selama peta dasar belum termuat arsirannya dibuat samar, dan di atas laut arsirannya selalu samar. Selama daftar stasiun
belum ada, tidak ada wilayah yang diarsir dan jangkauan tidak disebut.

Lokasi yang berdempetan pada zoom yang sedang tampil digeser supaya semua lingkarannya terbaca dan bisa diklik; garis
dengan titik kecil di ujungnya menunjuk letak yang sebenarnya. Geserannya hilang begitu peta cukup diperbesar.

Perhitungan tingkat untuk koordinat mana pun ada di `src/lib/map/coverage.ts`.

## Pemutar waktu

Satu posisi waktu dipakai bersama oleh peta, kartu, dan timeline. Saat diputar, posisinya bergerak kontinu dan warna
penanda berubah bertahap, tetapi angka di penanda, kartu, dan pemutar selalu milik satu jam data. Bila jam yang dipilih di
timeline tidak ada di data peta, peta menampilkan jam yang sedang berjalan dan keduanya disebutkan. Menyeret bilah menjeda pemutaran
sampai dilepas. Dengan "Berulang", pemutaran berhenti sejenak di ujung rentang lalu kembali ke awal. Jam yang dipilih
disimpan di URL (`?t=`), tetapi tidak selama pemutaran berjalan.

## Pintasan papan ketik

Tekan `?` atau tombol "Pintasan" di kaki halaman untuk melihat daftar yang berlaku di halaman itu.

| Bagian | Tombol | Guna |
|---|---|---|
| Peta | `←` `→` `↑` `↓` (tahan) | Geser peta; dua panah sekaligus = diagonal |
| | `+` `-` (tahan) | Perbesar atau perkecil |
| | `Alt` + tombol di atas | Mode halus: gerak dan perbesaran lebih pelan |
| | `Home` | Kembali ke tampilan awal |
| Waktu | `Spasi` | Putar atau jeda |
| | `,` `.` | Mundur atau maju satu jam |
| | `[` `]` | Pemutaran lebih lambat atau lebih cepat |
| | `N` | Kembali ke sekarang |
| | `L` | Putar berulang |
| Timeline (saat lajur berfokus) | `←` `→` | Kursor satu jam; dengan `Shift` tiga jam |
| | `Enter` | Kunci jam itu, juga di peta |
| | `Home`, `Esc` | Ke jam sekarang; lepas kursor dan kunci |
| Umum | `/` | Pindah ke pemilih lokasi |
| | `D` | Lompat ke rincian |
| | `?` | Daftar pintasan |

Tombol panah tetap milik elemen yang sedang berfokus: di pemilih lokasi, bilah waktu, lajur timeline, dan kolom teks, peta
tidak ikut bergerak. Pintasan tidak berjalan selama pengguna mengetik. Penentuan pemilik tombol ada di `src/lib/keys.ts`;
komponen mendaftarkan pintasannya di sana, sehingga panel bantuan selalu sesuai dengan yang berlaku.

Bila sistem meminta gerak dikurangi (`prefers-reduced-motion`), peta berhenti seketika saat tombol dilepas, "Tampilan awal"
langsung melompat, dan pemutaran berpindah per jam.

## Susunan

```
src/lib/api/        http (timeout, retry, de-dup) -> guards (validasi) -> cache (IndexedDB/memori)
                    -> client (SWR + ETag) -> resource (mesin status + penjadwal) ; mock/ (fixtures + backend tiruan)
src/lib/state/      app.svelte.ts (state global), panel.ts (status panel)
src/lib/map/        engine.ts (MapLibre, dimuat malas), keycam.ts (gerak peta dari papan ketik), coverage.ts (jangkauan
                    observasi), points.ts, view.ts
src/lib/util/       waktu, format angka, sumbu, jarak, deret, kartu, skor, status, URL
src/lib/            keys.ts (pintasan), playback.ts (pemutaran), motion.ts (durasi dan easing), copy.ts (istilah tampilan)
src/lib/components/ TopBar, SourceStatus, MapView, PickNote, TimeSlider, Panel, ShortcutHelp, ChatDrawer, DevPanel,
                    Attribution; kartu: Kesimpulan, AlertNote, NumberBasis, BlockStrip, DayRows, StationNow,
                    ConfidenceBadge; perbandingan: Timeline, LaneRow, LineChart, RainGrid, HeatStrip, WindStrip,
                    TimeMarks, SeriesSwatch, Scoreboard
                    analisis/: bagian-bagian halaman Analisis, dengan DataTable (tabel + CSV), SyncChart (kursor waktu
                    bersama), dan XYChart (sumbu selain waktu); hanya diunduh oleh rute itu
src/routes/         / (prakiraan), /analisis (seluruh data satu lokasi), /riwayat
src/service-worker/ cangkang offline + cadangan cache untuk GET API
tests/              uji lapisan data, kartu, istilah tampilan, logika peta, pintasan, pemutaran, sumbu, dan skor; real-api.test.ts untuk API asli
```

