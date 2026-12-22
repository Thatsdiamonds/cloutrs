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
4. Periksa log langkah "Satu siklus": semua sumber harus `ok`.

## Batasan yang diketahui

- **BMKG dari alamat IP GitHub belum diuji.** Bila BMKG menolak permintaan dari pusat data di luar negeri, siklus
  tetap jalan dan BMKG tercatat `error` di blok `health`; pengambilan BMKG lalu perlu dijalankan dari tempat lain.
- **Jadwal tidak presisi.** GitHub tidak menjamin menit yang tepat dan bisa melewatkan jadwal saat sibuk. Workflow
  terjadwal di repo publik juga dinonaktifkan otomatis setelah 60 hari tanpa aktivitas repo.
- **Pemakaian database.** Siklus per jam membangunkan database 24 kali sehari; pada paket gratis yang menghitung
  jam komputasi, pemakaiannya perlu dipantau.

## Lapisan penyajian

Payload sudah berupa berkas JSON jadi, sehingga API produksi bisa sangat tipis: cukup membaca payload dari
penyimpanan objek atau database dan menambahkan header sesuai [`api-contract.md`](api-contract.md). Frontend
adalah situs statis hasil `npm run build` di `web/`.
