-- Variabel tambahan: tekanan, hembusan angin, jarak pandang, CAPE, dan awan per lapisan.
-- Semua kolom boleh kosong: baris lama dan sumber yang tidak memilikinya tetap NULL, bukan 0.
-- Kode versi lama tetap jalan karena setiap INSERT dan COPY menyebut nama kolomnya.
SET LOCAL lock_timeout = '15s';     -- lebih baik gagal dan diulang daripada menahan siklus yang sedang berjalan

ALTER TABLE forecast_values
    ADD COLUMN IF NOT EXISTS pmsl real,             -- hPa, tekanan permukaan laut, sesaat
    ADD COLUMN IF NOT EXISTS gust real,             -- km/jam, hembusan tertinggi selama jam yang berakhir di valid_at
    ADD COLUMN IF NOT EXISTS vis  real,             -- m, jarak pandang, sesaat
    ADD COLUMN IF NOT EXISTS cape real,             -- J/kg, sesaat; tidak sebanding antarmodel
    ADD COLUMN IF NOT EXISTS lcc  smallint,         -- %, awan rendah (di bawah 3 km)
    ADD COLUMN IF NOT EXISTS mcc  smallint,         -- %, awan menengah (3-8 km)
    ADD COLUMN IF NOT EXISTS hcc  smallint;         -- %, awan tinggi (di atas 8 km)

ALTER TABLE observations
    ADD COLUMN IF NOT EXISTS qnh  real,             -- hPa bulat seperti di METAR (dibulatkan ke bawah oleh pelapor)
    ADD COLUMN IF NOT EXISTS gust real,             -- km/jam; NULL = tidak ada kelompok hembusan, bukan nol
    ADD COLUMN IF NOT EXISTS vis  real,             -- m; 10000 = "10 km atau lebih"
    ADD COLUMN IF NOT EXISTS sky  text;             -- lapisan awan seperti di METAR, dasar dalam ratusan kaki: 'FEW018 BKN080', 'NSC'
