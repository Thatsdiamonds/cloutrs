# Siklus data terjadwal di GitHub Actions

Workflow `.github/workflows/ingest.yml` menjalankan satu siklus (ambil → verifikasi → blend → payload) tiap jam.
Tujuannya agar tidak ada run BMKG yang terlewat: BMKG tidak menyediakan arsip prakiraan lampau, jadi run yang
tidak diambil pada waktunya hilang.

## Yang perlu disiapkan

| # | Hal | Dipakai untuk | Catatan |
|---|---|---|---|
| 1 | Database Postgres (mis. Neon) | Secret `DATABASE_URL` | Skema dibuat otomatis oleh langkah `clout migrate`. |
| 2 | Variabel `INGEST_ENABLED` bernilai `true` | Mengaktifkan workflow | Tanpa ini job dilewati, jadi jadwal tidak gagal sebelum secret diisi. |
| 3 | Bucket S3-compatible (mis. Cloudflare R2) dan token API-nya | Variabel `R2_BUCKET`, `R2_ENDPOINT`; secret `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Opsional. Tanpa ini payload hanya ada di database. |

Semua diisi di *Settings → Secrets and variables → Actions*: nilai rahasia sebagai *Secrets*, sisanya sebagai
*Variables*. `R2_ENDPOINT` berbentuk `https://<account-id>.r2.cloudflarestorage.com`.

## Urutan

1. Buat database, salin connection string-nya.
2. Dari mesin lokal, isi database dengan riwayat supaya verifikasi langsung punya data. Variabel lingkungan
   mengalahkan isi `.env`, jadi cukup setel `DATABASE_URL` di terminal itu saja; `.env` tetap menunjuk ke
   database lokal:

   ```powershell
   $env:DATABASE_URL = "<connection string>"
   .venv\Scripts\python -m clout migrate
   .venv\Scripts\python -m clout backfill
   .venv\Scripts\python -m clout run
   ```
3. Isi secret `DATABASE_URL`, setel `INGEST_ENABLED` ke `true`, lalu jalankan workflow `ingest` sekali secara manual
   (*Run workflow*).
4. Periksa langkah "Satu siklus": harus hijau dan tanpa anotasi peringatan.

## Bila siklus gagal

`python -m clout run` (sekali jalan) mengakhiri job dengan status merah bila salah satu ini terjadi:

- pengambilan data berhenti karena galat, atau database tidak bisa dihubungi;
- tidak satu pun model cuaca berhasil diambil;
- tidak ada payload prakiraan yang terbentuk.

`clout ingest` dan `clout build` memakai aturan yang sama untuk bagiannya masing-masing. Kegagalan sebagian tidak
membuat job merah: tiap sumber yang bermasalah, termasuk model yang prakiraannya macet, muncul sebagai satu baris
anotasi `warning` di halaman job dan sebagai status sumber di blok `health`.

Unggahan ke penyimpanan objek tetap berjalan setelah siklus gagal, supaya payload dengan status sumber yang jujur
ikut terbit; job-nya tetap merah. GitHub memberi tahu lewat surel sesuai setelan notifikasi Actions akun yang terakhir
mengubah jadwal.

Dengan `--loop` perintah tidak pernah berhenti karena siklus gagal; kegagalannya tercatat di log sebagai `GAGAL`.

## Batasan yang diketahui

- **BMKG dari alamat IP GitHub belum diuji.** Bila BMKG menolak permintaan dari pusat data di luar negeri, siklus
  tetap jalan dan BMKG tercatat `stale` atau `error` di blok `health`; pengambilan BMKG lalu perlu dijalankan dari tempat lain.
- **Jadwal tidak presisi.** GitHub tidak menjamin menit yang tepat dan bisa melewatkan jadwal saat sibuk.
- **Jadwal bisa mati diam-diam.** GitHub menonaktifkan workflow terjadwal di repo publik setelah 60 hari tanpa
  aktivitas repo. Siklus yang tidak pernah dimulai tidak punya kode keluar, jadi tidak ada job merah. Tandanya hanya
  `generated_at` payload yang berhenti maju; klien menandainya tertinggal setelah 1,5 jam. Untuk diberi tahu otomatis
  dibutuhkan pemantau dari luar GitHub yang memeriksa umur itu. Workflow diaktifkan lagi dari tab *Actions*.
- **Pemakaian database.** Siklus per jam membangunkan database 24 kali sehari; pada paket gratis yang menghitung
  jam komputasi, pemakaiannya perlu dipantau.

## Lapisan penyajian

Payload sudah berupa berkas JSON jadi, sehingga API produksi bisa sangat tipis: cukup membaca payload dari
penyimpanan objek atau database dan menambahkan header sesuai [`api-contract.md`](api-contract.md). Frontend
adalah situs statis hasil `npm run build` di `web/`.
