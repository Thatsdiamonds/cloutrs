# Clout

Clout mengambil prakiraan cuaca dari BMKG dan enam model global, mengecek akurasi tiap sumber terhadap observasi
METAR, lalu menggabungkannya menjadi satu prakiraan berbobot beserta tingkat keyakinan. Cakupan v1: Jawa Timur,
Jawa Tengah, dan DI Yogyakarta, dengan lokasi utama Keputih, Surabaya.

> **Status: eksperimental.** Blend sudah diuji di luar sampel (lihat [Validasi](#validasi)), tetapi label
> keyakinannya belum terbukti membedakan hari yang mudah dan sulit diprakirakan. Bukan pengganti prakiraan
> dan peringatan resmi BMKG.

## Susunan

| Folder | Isi |
|---|---|
| `ingest/` | Paket Python `clout`: konektor sumber, normalisasi, verifikasi, blend, backtest, dan pembuat payload |
| `api/` | FastAPI tipis yang hanya menyajikan payload jadi |
| `web/` | Frontend SvelteKit |
| `db/migrations/` | Skema Postgres |
| `config/clout.toml` | Daftar lokasi, stasiun, dan sumber |
| `docs/api-contract.md` | Bentuk tunggal semua payload; sumber kebenaran untuk backend dan frontend |
| `notebooks/` | Laporan backtest dan uji transfer antarstasiun |
| `docs/cloud.md` | Menjalankan siklus data terjadwal di GitHub Actions |
| `data/` | Arsip run mentah dan salinan payload (tidak ikut git) |

## Menjalankan secara lokal

Butuh Docker, Python 3.12+, dan Node 22+. Contoh di bawah memakai PowerShell; di Linux/macOS ganti
`.venv\Scripts\python` dengan `.venv/bin/python`.

```powershell
copy .env.example .env
docker compose up -d
python -m venv .venv
.venv\Scripts\python -m pip install -e "ingest[dev]"
.venv\Scripts\python -m clout migrate      # skema + lokasi/sumber dari config
.venv\Scripts\python -m clout backfill     # sekali saja: 75 hari prakiraan lampau + METAR
.venv\Scripts\python -m clout run --loop   # tiap jam: ambil data → verifikasi → blend → payload
.venv\Scripts\python -m clout serve        # API di http://127.0.0.1:8787
```

Frontend: `cd web`, `npm install`, lalu `npm run dev`. Rinciannya, termasuk mode simulasi tanpa backend, ada di
[`web/README.md`](web/README.md).

Perintah lain:

| Perintah | Guna |
|---|---|
| `python -m clout ingest` | Ambil data sekali tanpa membangun payload |
| `python -m clout build` | Bangun ulang payload dari data yang ada |
| `python -m clout backtest` | Uji blend terhadap model tunggal di luar sampel, tulis ke `notebooks/` |
| `python -m clout transfer` | Uji parameter satu stasiun di stasiun lain, tulis ke `notebooks/` |
| `python -m pytest ingest` | Uji otomatis backend |
| `ruff check ingest api --config ingest/pyproject.toml` | Lint backend |

## Cara kerja

1. **Ambil**: Open-Meteo (6 model, semua lokasi dalam satu panggilan), BMKG per kelurahan, peringatan dini BMKG,
   dan METAR lewat Iowa Environmental Mesonet. Setiap sumber terisolasi; satu gagal, yang lain tetap jalan.
   Model yang prakiraannya macet lebih dari 24 jam ditandai tertinggal, dan lebih dari 48 jam tidak ikut digabungkan.
2. **Normalkan**: semua sumber menjadi rekaman yang sama (°C, mm, km/jam, %, waktu UTC). Isi mentah diarsipkan
   terkompresi sebelum diurai.
3. **Verifikasi**: galat tiap model per lokasi dan per lead, jendela 30 hari.
4. **Blend**: koreksi bias per jam, bobot dari hasil verifikasi, peluang hujan terkalibrasi, dan keyakinan.
   Angka untuk hari ini hanya memakai blok 3 jam yang belum berakhir, bukan jam yang sudah lewat.
5. **Terbitkan**: payload jadi ditulis ke Postgres dan ke disk. API hanya menyajikannya, dan tetap melayani dari
   disk bila database mati.

## Tampilan

- **Peta dan pemutar waktu**: peluang hujan per blok 3 jam, suhu, atau angin di tiap lokasi, bisa diputar jam demi jam.
- **Kartu kesimpulan**: apakah hujan, kapan, seberapa banyak, seberapa yakin, dan apa kata BMKG. Peringatan dini BMKG yang
  mencakup lokasi itu tampil paling atas.
- **Perbandingan**: semua model, BMKG, dan catatan stasiun pada satu sumbu waktu, disusul papan skor. Dimuat setelah sebuah
  lokasi dipilih.
- **Riwayat**: hasil uji harian Gabungan Clout terhadap stasiun, termasuk status validasi label keyakinan.

Peta dan waktu bisa dikendalikan penuh dari papan ketik: tahan tombol panah untuk menggeser, `+` dan `-` untuk
memperbesar atau memperkecil, `Alt` untuk gerak halus, `Spasi` untuk memutar waktu. Tekan `?` untuk
[daftar lengkapnya](web/README.md#pintasan-papan-ketik).

## Lokasi

Sembilan lokasi di `config/clout.toml`. Prakiraan hanya dihitung di lokasi-lokasi itu. Klik di peta memilih lokasi
terdekat dan menampilkan jaraknya; lebih jauh dari `coverage_radius_km` (bawaan 25 km) ditandai di luar cakupan.

Hanya empat stasiun METAR di wilayah ini yang masih melapor: Juanda (Surabaya), Ahmad Yani (Semarang), YIA
(Kulon Progo), dan Banyuwangi. Seberapa jauh tiap lokasi dari stasiun terdekat menentukan apa yang boleh diklaim
tentang prakiraannya.

## Jangkauan observasi

Peta menampilkan ketiga tingkat ini sebagai lapisan yang bisa dimatikan lewat legenda.

Tiap lokasi masuk salah satu dari tiga tingkat, hanya berdasarkan jarak ke stasiun aktif terdekat. Kedua batas ada
di `config/clout.toml` (`[map]`).

| Tingkat | Jarak ke stasiun | Yang dilakukan | Lokasi saat ini |
|---|---|---|---|
| **Teramati stasiun** | ≤ 25 km (`observed_radius_km`) | Koreksi bias, bobot, dan kalibrasi dari verifikasi terhadap stasiun itu. Skor dan riwayat ketepatan tersedia. | Keputih, Semarang, Kulon Progo, Banyuwangi |
| **Diturunkan dari stasiun terdekat** | ≤ 100 km (`derived_radius_km`) | Bobot dan kalibrasi dipinjam dari lokasi teramati milik stasiun itu, tanpa koreksi bias. Ketepatan di lokasi itu sendiri tidak pernah diukur. | Malang, Solo, Pati, Juwana |
| **Verifikasi tidak tersedia** | lebih jauh | Rata-rata sederhana semua model. Tidak ada label keyakinan dan tidak ada skor; tampilan menyebutnya apa adanya. | Rembang (111 km dari Semarang) |

Dasarnya adalah uji transfer antarstasiun (`python -m clout transfer`, laporan terakhir:
[`notebooks/transfer-20261222.md`](notebooks/transfer-20261222.md)): parameter disetel di satu stasiun, diterapkan
di stasiun lain, lalu dibandingkan dengan rata-rata sederhana pada hari yang sama.

- Bobot dan kalibrasi hujan per 3 jam tetap berguna di stasiun lain: lebih baik daripada rata-rata sederhana di
  semua 12 pasangan.
- Hujan harian: belum terbukti berbeda dari rata-rata sederhana di 8 dari 12 pasangan (2 lebih baik, 2 lebih buruk).
- Perbaikan suhu tidak ikut berpindah, karena berasal dari koreksi bias setempat. Itu sebabnya lokasi turunan tidak
  memakai koreksi bias.

Batasannya: keempat stasiun adalah bandara dataran rendah dekat pantai, jadi dataran tinggi (Malang) dan pedalaman
belum teruji; jarak antarstasiun terpendek 109 km, jadi transfer pada jarak yang lebih pendek belum pernah diukur
langsung; dan radius 25 km untuk "teramati" adalah ketetapan, bukan hasil uji.

## Validasi

`python -m clout backtest` menguji blend secara *walk-forward*: parameter disetel hanya dari data sebelum hari uji,
dengan jeda sebesar lead-nya. Laporan terakhir: [`notebooks/backtest-20261222.md`](notebooks/backtest-20261222.md).

Hujan berarti stasiun **melaporkan** hujan atau gerimis (kode METAR RA atau DZ). Guntur tanpa hujan tidak dihitung, dan
stasiun tidak melaporkan takaran, jadi peluang hujan di sini bukan peluang "≥ 1 mm". Semua sumber dinilai pada kasus yang
sama. Sebuah selisih baru disebut terbukti bila bootstrap blok 7 hari dan uji Diebold-Mariano sepakat.

Angka = berapa dari 8 kasus (4 stasiun × prakiraan 1 dan 2 hari sebelumnya, ±62 hari uji) yang Gabungan Clout-nya terbukti
lebih baik. Sisanya belum terbukti berbeda; tidak ada yang terbukti lebih buruk.

| Skor | vs model tunggal terbaik | vs rata-rata semua model | vs klimatologi |
|---|---|---|---|
| Suhu (MAE) | 6 | 6 | 8 |
| Hujan per 3 jam (Brier) | 8 | 8 | **0** |
| Hujan harian (Brier) | 0 | 0 | 2 |

- **Suhu**: unggul di Keputih, Semarang, dan Banyuwangi. Di Kulon Progo baru terbukti mengalahkan klimatologi.
- **Hujan per 3 jam**: lebih baik daripada model dan rata-ratanya, tetapi di stasiun mana pun belum terbukti lebih baik
  daripada klimatologi, yaitu sekadar tahu seberapa sering biasanya hujan pada jam itu. Peluang per blok di atas 40%
  juga terlalu tinggi: hujan tercatat hanya pada sekitar sepertiganya.
- **Hujan harian**: belum terbukti lebih baik daripada model tunggal terbaik maupun rata-rata sederhana. Terhadap
  klimatologi baru terbukti di Semarang.
- **Peluang harian**: hujan tercatat pada 80% kasus berpeluang ≥ 60%, 44% kasus berpeluang 20–59%, dan 14% kasus di
  bawah 20%. Kalimat prakiraan karena itu hanya memakai tiga frasa dan tidak pernah menulis "hampir pasti".
- **Label keyakinan**: belum tervalidasi. "Tinggi" benar 8 poin lebih sering daripada "sedang" untuk prakiraan sehari
  sebelumnya, tetapi selangnya (1 sampai 17 poin) hampir menyentuh nol, dan untuk dua hari sebelumnya bedanya belum
  terbukti. Label ditampilkan dengan tanda eksperimental, dan tidak ditampilkan sama sekali di lokasi tanpa verifikasi.

Model tunggal terbaik dipilih setelah melihat hasil uji, jadi pembandingnya sengaja dibuat berat. Sebaliknya, skor Brier
model tunggal dihitung dari tebakan ya/tidak, sehingga perbandingan hujan dengan model tunggal menguntungkan Gabungan Clout.

Angka di atas hanya berlaku di lokasi yang teramati stasiun. Untuk lokasi lain lihat
[Jangkauan observasi](#jangkauan-observasi).

## Sumber data

Prakiraan dan peringatan dini: [BMKG](https://www.bmkg.go.id). Model global: [Open-Meteo](https://open-meteo.com)
(paket gratisnya hanya untuk pemakaian non-komersial). Observasi: [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu).

## Lisensi

[MIT](LICENSE). Data dari sumber di atas tetap tunduk pada ketentuan masing-masing penyedia.
