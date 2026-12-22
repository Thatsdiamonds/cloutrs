# Clout

Clout mengambil prakiraan cuaca dari BMKG dan enam model global, mengecek akurasi tiap sumber terhadap observasi
METAR, lalu menggabungkannya menjadi satu prakiraan berbobot beserta tingkat keyakinan. Cakupan v1: Jawa Timur,
Jawa Tengah, dan DI Yogyakarta, dengan titik utama Keputih, Surabaya.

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
| `notebooks/` | Laporan backtest |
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

Frontend: lihat `web/README.md`.

Perintah lain:

| Perintah | Guna |
|---|---|
| `python -m clout ingest` | Ambil data sekali tanpa membangun payload |
| `python -m clout build` | Bangun ulang payload dari data yang ada |
| `python -m clout backtest` | Uji blend terhadap model tunggal di luar sampel, tulis ke `notebooks/` |
| `python -m pytest ingest` | Uji otomatis backend |
| `ruff check ingest api --config ingest/pyproject.toml` | Lint backend |

## Cara kerja

1. **Ambil**: Open-Meteo (6 model, semua lokasi dalam satu panggilan), BMKG per kelurahan, peringatan dini BMKG,
   dan METAR lewat Iowa Environmental Mesonet. Setiap sumber terisolasi; satu gagal, yang lain tetap jalan.
2. **Normalkan**: semua sumber menjadi rekaman yang sama (°C, mm, km/jam, %, waktu UTC). Isi mentah diarsipkan
   terkompresi sebelum diurai.
3. **Verifikasi**: galat tiap model per lokasi dan per lead, jendela 30 hari.
4. **Blend**: koreksi bias per jam, bobot dari hasil verifikasi, peluang hujan terkalibrasi, dan keyakinan.
5. **Terbitkan**: payload jadi ditulis ke Postgres dan ke disk. API hanya menyajikannya, dan tetap melayani dari
   disk bila database mati.

## Lokasi

Sembilan titik di `config/clout.toml`. Keputih (Surabaya), Semarang, Kulon Progo, dan Banyuwangi punya stasiun
METAR aktif, jadi bobotnya berasal dari verifikasi setempat. Malang, Solo, Pati, Juwana, dan Rembang tidak punya
observasi; titik-titik itu ditandai belum terverifikasi dan meminjam bobot dari stasiun terdekat.

Data hanya ada di titik-titik itu. Ketukan di peta memilih titik terdekat dan menampilkan jaraknya; lebih jauh
dari `coverage_radius_km` (bawaan 25 km) ditandai di luar cakupan.

## Validasi

`python -m clout backtest` menguji blend secara *walk-forward*: parameter disetel hanya dari data sebelum hari uji,
dengan jeda sebesar lead-nya. Laporan terakhir ada di [`notebooks/`](notebooks/). Ringkasnya (±63 hari uji per
stasiun, dibanding model tunggal terbaik yang dipilih setelah melihat hasil):

- **Suhu**: galat blend lebih kecil secara signifikan di tiga dari empat stasiun.
- **Hujan per 3 jam**: skor Brier lebih baik di keempat stasiun. Blend berupa peluang sedangkan model tunggal
  ya/tidak, jadi perbandingan ini menguntungkan blend.
- **Hujan harian**: setara dengan model tunggal terbaik.
- **Label keyakinan**: belum tervalidasi; ditampilkan dengan tanda eksperimental.

## Sumber data

Prakiraan dan peringatan dini: [BMKG](https://www.bmkg.go.id). Model global: [Open-Meteo](https://open-meteo.com)
(paket gratisnya hanya untuk pemakaian non-komersial). Observasi: [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu).

## Lisensi

[MIT](LICENSE). Data dari sumber di atas tetap tunduk pada ketentuan masing-masing penyedia.
