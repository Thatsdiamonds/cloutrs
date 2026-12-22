# Kontrak API Clout v1 — format tunggal

Semua data dari BMKG, Open-Meteo, dan METAR dinormalisasi oleh backend lalu disajikan dalam **satu bentuk** di bawah ini.
Frontend tidak pernah berbicara langsung ke sumber data, dan API tidak pernah menghitung saat request: setiap payload
sudah jadi (dibuat cron), API hanya menyajikannya.

Berkas ini adalah sumber kebenaran. Kalau bentuk payload berubah, ubah berkas ini dulu, naikkan `schema_version`
bila perubahan tidak kompatibel.

## 1. Aturan umum

| Hal | Aturan |
|---|---|
| Waktu | **Epoch detik (UTC), integer**. Tidak ada string waktu kecuali `date` (`YYYY-MM-DD`, hari lokal WIB). |
| Zona tampilan | Selalu WIB. Envelope membawa `tz` dan `utc_offset_s`; frontend memformat dengan offset itu, bukan zona browser. |
| Satuan | `t` °C · `rh` % · `precip` mm · `ws` km/jam · `wd` derajat (arah asal angin) · `tcc` % · peluang dan keyakinan 0..1 |
| Nilai kosong | `null` boleh muncul di **posisi mana pun** pada deret angka. Tipe `N = number \| null`. |
| Deret | Kolumnar: satu array `times` + array nilai sejajar dengan panjang yang sama. |
| `precip[i]` | Akumulasi selama satu jam yang **berakhir** pada `times[i]`. |
| ID | Slug teks: lokasi (`keputih`), sumber (`icon_global`, `bmkg`, `blend`, `obs`). |
| Field tak dikenal | Frontend wajib mengabaikannya (penambahan field bukan perubahan versi). |

## 2. Envelope

Setiap respons `GET` sukses berbentuk:

```ts
type N = number | null;

interface Envelope<K extends string, D> {
  schema_version: 1;
  kind: K;                    // 'locations' | 'map' | 'forecast' | 'compare' | 'scores' | 'history' | 'alerts' | 'insights'
                              // | 'ai_context' | 'analysis'
  key: string;                // '' untuk payload global, id lokasi untuk payload per lokasi
  generated_at: number;       // kapan cron membuat payload ini
  next_update_at: number;     // kapan pembaruan berikutnya diharapkan
  tz: 'Asia/Jakarta';
  utc_offset_s: 25200;
  health: Health;
  attribution: Attribution[];
  data: D;
}

interface Health {
  state: 'ok' | 'degraded' | 'stale' | 'empty';
  message: string | null;     // kalimat pendek Bahasa Indonesia, siap tampil
  sources: SourceHealth[];
}
// ok       : semua sumber aktif segar
// degraded : sebagian sumber gagal/basi, tetapi blend masih dihitung
// stale    : tidak ada sumber prakiraan yang segar; isi payload data lama
// empty    : belum ada data sama sekali (deret boleh kosong)

interface SourceHealth {
  id: string;                 // 'bmkg', 'icon_global', 'metar:WARR', ...
  label: string;              // siap tampil: 'ICON', 'BMKG', 'Stasiun Juanda (WARR)'
  role: 'official' | 'model' | 'observation';
  state: 'ok' | 'stale' | 'error' | 'disabled';
  last_success_at: number | null;
  last_attempt_at: number | null;
  detail: string | null;      // sebab siap tampil bila state bukan 'ok', mis. 'HTTP 403' (lihat di bawah)
}

interface Attribution { name: string; url: string; note: string | null }
```

**Kapan sebuah sumber `ok`.** Tiga syarat, semuanya harus terpenuhi saat payload dibuat:

| Syarat | Batas | `detail` bila gagal |
|---|---|---|
| Pengambilan terakhir berhasil | – | sebab dari sumbernya, mis. `HTTP 503` |
| Sukses terakhir (`last_success_at`) belum lama | 3 jam untuk prakiraan dan stasiun; 90 menit untuk `bmkg_alerts` | `pengambilan terakhir yang berhasil 5 jam lalu` |
| Khusus model cuaca: prakiraannya sendiri tidak macet | dibuat ≤ 24 jam lalu (`[model_age]` di `config/clout.toml`) | `prakiraan terakhirnya dibuat 30 jam lalu` |

Selain itu `stale`, atau `error` bila sukses terakhirnya lebih dari 12 jam lalu atau belum pernah ada. Pada syarat ketiga
`last_success_at` tetap baru, karena server penyedia masih menjawab; yang lama adalah isinya. Model yang prakiraannya
lebih dari 48 jam dikeluarkan dari gabungan selama minimal 2 model lain tersisa: `detail` diakhiri `, jadi tidak ikut gabungan`,
bobotnya hilang dari `weights`, `summary.sources` tidak memuatnya, dan di `compare` serta `scores` barisnya tetap ada dengan
`in_blend: false` (di `scores` juga `weight_t` dan `weight_rain` 0).

Bila pengambilannya gagal dan prakiraan yang tersimpan juga sudah terlalu lama, `detail` memuat kedua sebabnya, dipisah titik
koma: `HTTP 503; prakiraan terakhirnya dibuat 50 jam lalu, jadi tidak ikut gabungan`.

`health.sources` selalu memuat `bmkg_alerts` di setiap payload. `last_success_at`-nya adalah saat terakhir umpan peringatan
**dan** semua peringatan baru di dalamnya terbaca. Selama `state`-nya bukan `ok`, klien tidak boleh menulis bahwa tidak ada
peringatan; tulis "Peringatan dini BMKG belum bisa dicek sejak HH.MM" dari `last_success_at`, atau tanpa jam bila `null`.

Frontend menilai basi sendiri juga: payload dianggap basi bila `now > next_update_at + 1800`.

### HTTP
- `200` dengan `ETag` dan `Cache-Control: public, max-age=60, stale-while-revalidate=600, stale-if-error=86400`.
- `If-None-Match` cocok → `304` tanpa body.
- Header `X-Clout-Age: <detik sejak generated_at>` dan `X-Clout-Served-From: db | disk`.

### Galat
Status non-2xx selalu berbentuk:

```ts
interface ErrorBody {
  schema_version: 1;
  kind: 'error';
  error: { code: ErrorCode; message: string };
}
type ErrorCode =
  | 'bad_request'        // 400 parameter salah
  | 'not_found'          // 404 lokasi tidak dikenal
  | 'rate_limited'       // 429
  | 'internal'           // 500
  | 'ai_failed'          // 502 penyedia AI gagal
  | 'not_ready'          // 503 payload belum pernah dibuat (ada header Retry-After)
  | 'ai_not_configured'; // 503 AI Gateway belum dipasang
```

Frontend juga harus tahan terhadap: body bukan JSON, JSON terpotong, HTML dari proxy, timeout, dan jaringan putus.

## 3. Endpoint

Basis: `/v1`. Parameter `loc` = id lokasi. Tanpa `loc` → lokasi bawaan.

| Endpoint | kind | key |
|---|---|---|
| `GET /v1/locations` | `locations` | `''` |
| `GET /v1/map` | `map` | `''` |
| `GET /v1/forecast?loc=` | `forecast` | id lokasi |
| `GET /v1/compare?loc=` | `compare` | id lokasi |
| `GET /v1/scores?loc=` | `scores` | id lokasi |
| `GET /v1/history?loc=` | `history` | id lokasi |
| `GET /v1/alerts` | `alerts` | `''` |
| `GET /v1/insights?loc=&limit=` | `insights` | id lokasi |
| `GET /v1/ai/context?loc=` | `ai_context` | id lokasi |
| `GET /v1/analysis?loc=` | `analysis` | id lokasi |
| `POST /v1/ai/ask` | `ai_answer` | — |
| `GET /v1/health` | `health` | — |

Pemilihan rentang waktu, variabel, dan model dilakukan **di klien** terhadap payload yang sama (tidak ada parameter
`from`/`to`/`var`/`models`), supaya satu payload bisa di-cache penuh.

### 3.1 `locations`

```ts
interface LocationsData {
  default_location_id: string;
  bbox: [number, number, number, number];   // [barat, selatan, timur, utara]
  coverage_radius_km: number;               // klik lebih jauh dari ini ke lokasi terdekat = 'di luar cakupan'
  observed_radius_km: number;               // jarak ke stasiun terdekat ≤ ini → area 'observed'
  derived_radius_km: number;                // ≤ ini → 'derived'; lebih jauh → 'none'
  // Stasiun observasi aktif yang dipakai sebagai pembanding. Stasiun tanpa lokasi yang bisa diverifikasi
  // terhadapnya tidak ikut, supaya tidak ada area 'derived' yang sebenarnya tidak punya sumber.
  stations: Array<{ icao: string; name: string; lat: number; lon: number }>;
  locations: Location[];
}
interface Location {
  id: string;
  name: string;               // 'Keputih, Surabaya'
  region: string;             // 'Jawa Timur'
  lat: number;
  lon: number;
  adm4: string | null;        // kode wilayah BMKG; null = BMKG tidak diambil untuk lokasi ini
  // Stasiun yang observasinya mewakili lokasi ini; terisi hanya bila coverage 'observed' (sama dengan nearest_station).
  station: { icao: string; name: string; lat: number; lon: number; distance_km: number } | null;
  verified: boolean;          // true tepat bila coverage 'observed'
  // id lokasi teramati yang bobot dan kalibrasinya dipinjam. Hanya terisi bila coverage 'derived'; null juga
  // pada kasus khusus 'derived' yang disetel langsung terhadap stasiun terdekat (lihat di bawah).
  weights_from: string | null;
  coverage: Coverage;         // jangkauan observasi di lokasi ini, lihat di bawah
  // Stasiun aktif terdekat dan jaraknya, untuk semua tingkat. null hanya bila tidak ada stasiun sama sekali.
  nearest_station: { icao: string; name: string; distance_km: number } | null;
}
type Coverage = 'observed' | 'derived' | 'none';
```

**Jangkauan observasi (`coverage`).** Ditentukan hanya dari jarak lokasi ke stasiun observasi aktif terdekat:

| Nilai | Syarat | Sebutan di layar | Arti bagi isi payload |
|---|---|---|---|
| `observed` | ≤ `observed_radius_km` | Teramati stasiun | Observasi stasiun mewakili lokasi ini. Bias, bobot, dan kalibrasi berasal dari verifikasi setempat (`weights.basis: 'verified'`). `observed_now`, deret `obs`, `history`, dan `skill.by_var` hanya ada di tingkat ini. |
| `derived` | ≤ `derived_radius_km` | Diturunkan dari stasiun terdekat | Tidak ada observasi di lokasi ini. Bobot dan kalibrasi dipinjam dari lokasi teramati milik stasiun terdekat (`weights_from`), tanpa koreksi bias (`'borrowed'`). `scores` menampilkan skor lokasi sumber dengan `basis: 'borrowed'`; `history` kosong. |
| `none` | lebih jauh | Verifikasi tidak tersedia | Gabungan berupa rata-rata sederhana (`'equal'`). Keyakinan tidak dinyatakan sama sekali: `confidence_label` **dan** `confidence` bernilai `null` di `summary`, di tiap baris `daily`, dan di seluruh deret `confidence` (`hourly`, `blocks_3h`, titik peta). `scores.basis` bernilai `'none'`, dan `summary.text` menyebut terus terang bahwa verifikasi tidak tersedia dan angkanya rata-rata sederhana N model cuaca. |

Klien menggambar area yang sama di peta dari `stations` dan kedua radius, dan wajib menyebut `none` apa adanya
("verifikasi tidak tersedia"), bukan menyamarkannya sebagai prakiraan terverifikasi. Dasar pemisahan ini ada di
laporan uji transfer antarstasiun di `notebooks/`.

Isian `station` dan `weights_from` di konfigurasi hanya petunjuk; jarak selalu menang:

- Lokasi dalam `observed_radius_km` dari sebuah stasiun diverifikasi terhadap stasiun terdekat itu, apa pun isiannya.
- `weights_from` dipakai hanya bila lokasi itu teramati oleh stasiun terdekat; kalau tidak, dipakai lokasi teramati
  yang paling dekat dengan stasiun tersebut.
- Lokasi yang menunjuk stasiun lebih jauh dari `observed_radius_km` berstatus `derived`. Bila stasiun itu tidak
  punya lokasi teramati, prakiraan lokasi tersebut disetel langsung terhadap stasiun jauh itu, tetap tanpa koreksi
  bias: `weights.basis: 'borrowed'`, `station: null`, `weights_from: null`, dan `nearest_station` menyebut stasiunnya.
- `weights.basis: 'equal'` juga bisa muncul di luar tingkat `none`, yaitu selama data verifikasi belum cukup.
  Label keyakinan tetap dikirim pada keadaan itu; `summary.text` menyebut bahwa angkanya rata-rata sederhana.

### 3.2 `map`

Seluruh lokasi × seluruh langkah waktu, supaya time slider bekerja tanpa request tambahan.

```ts
interface MapData {
  bbox: [number, number, number, number];
  times: number[];            // per jam, ±72 jam ke depan
  now_index: number;          // indeks times yang paling dekat dengan generated_at
  points: MapPoint[];
}
interface MapPoint {
  location_id: string;
  name: string;
  lat: number;
  lon: number;
  verified: boolean;                     // true tepat bila coverage 'observed'
  coverage: Coverage;
  skill: {                               // rekam jejak gabungan 30 hari; heuristik, bukan jaminan ketepatan
    t_mae: N; rain_bss: N;               // MAE suhu (°C); skill Brier hujan harian terhadap klimatologi
    label: 'baik' | 'sedang' | 'lemah' | null;          // gabungan lama; klien memakai by_var
    by_var: {                             // objek selalu ada; isinya null bila coverage bukan 'observed' atau skor belum ada
      t: 'baik' | 'sedang' | 'lemah' | null;
      rain: 'baik' | 'sedang' | 'lemah' | 'setara' | null;  // 'setara' = tidak lebih baik dari klimatologi (rain_bss ≤ 0)
    };                                    // angin, kelembapan, awan tidak diverifikasi: tidak punya label
  };
  rain_prob: N[];
  precip: N[];
  t: N[];
  ws: N[];
  wd: N[];
  confidence: N[];                       // seluruhnya null bila coverage 'none'
}
```

Ambang `by_var` (sementara, belum divalidasi): suhu `baik` bila `t_mae` ≤ 1,0 °C, `lemah` bila > 1,5 °C, selain itu
`sedang`. Hujan memakai Brier hujan harian: `baik` ≤ 0,15, `lemah` > 0,25, selain itu `sedang`; tetapi bila
`rain_bss` ≤ 0 (atau klimatologi sudah sempurna sehingga `rain_bss` bernilai `null`), labelnya selalu `setara`, tidak
pernah `baik`. Di luar tingkat `observed` semua isi `skill` bernilai `null`.

### 3.3 `forecast`

```ts
type ConfidenceLabel = 'tinggi' | 'sedang' | 'rendah';

interface ForecastData {
  location: Location;
  observed_now: {                         // laporan stasiun terakhir (≤ 3 jam); null bila coverage bukan 'observed' atau laporan terlalu lama
    at: number; station: string;          // waktu laporan (epoch detik); ICAO, sama dengan location.station.icao
    t: N; rh: N; ws: N; wd: N;
    rain: 0 | 1 | null;                   // 1 = stasiun melaporkan hujan atau gerimis saat itu; guntur tanpa hujan = 0
  } | null;
  summary: {
    text: string;                         // kesimpulan siap tampil; tidak memuat label keyakinan (lihat di bawah)
    confidence: N;                        // null bila coverage 'none'
    confidence_label: ConfidenceLabel | null;   // null bila coverage 'none'
    confidence_status: 'experimental' | 'validated';   // 'experimental' → UI wajib menandai label keyakinan (saat ini selalu)
    period_from: number;                  // sama dengan from/to baris daily yang dibahas kalimatnya
    period_to: number;
    sources: string[];                    // id sumber yang ikut dalam blend
    bmkg_text: string | null;             // kondisi BMKG untuk periode yang sama, bila ada
  };
  hourly: {
    times: number[];
    t: N[]; rh: N[]; precip: N[]; ws: N[]; wd: N[]; tcc: N[];
    rain_prob: N[];                       // peluang hujan pada blok 3 jam yang memuat jam ini (lihat "Arti peluang hujan")
    confidence: N[];
    t_spread: N[];                        // simpangan baku antarmodel setelah koreksi bias
    n_models: number[];
  };
  blocks_3h: {
    times: number[];                      // awal blok, sejajar 00/03/06/... WIB
    rain_prob: N[];
    precip: N[];
    confidence: N[];
    bmkg_rain: (0 | 1 | null)[];          // dari satu entri BMKG per blok (lihat "Entri BMKG per blok")
    bmkg_desc: (string | null)[];         // entri yang sama dengan bmkg_rain
  };
  daily: Array<{
    date: string;                         // hari lokal WIB
    from: number;                         // awal rentang baris ini; untuk hari ini bisa lebih lambat dari 00.00 (lihat "Sisa hari ini")
    to: number;                           // selalu 24.00 WIB; to - from < 86400 berarti baris ini hanya sisa hari
    t_min: N; t_max: N;                   // semua angka di baris ini dihitung dari rentang from..to saja
    precip: N;
    rain_prob: N;                         // peluang hujan kapan saja di rentang from..to (lihat "Arti peluang hujan")
    confidence: N;                        // null bila coverage 'none'
    confidence_label: ConfidenceLabel | null;
    text: string;                         // frasa tanpa angka ('Kemungkinan besar hujan.'); angkanya ada di field lain
  }>;
  weights: {
    basis: 'verified' | 'borrowed' | 'equal';   // 'equal' = belum ada verifikasi, bobot rata
    window_days: number;
    n_days: number;
    t: Record<string, number>;            // id sumber -> bobot (jumlah = 1)
    rain: Record<string, number>;
  };
}
```

**Teks buatan server.** Semua teks siap tampil memakai format id-ID: koma desimal, pembulatan setengah ke atas, jam
`18.00`, tanggal `Sel, 22 Des`. Klien tidak perlu mengolahnya lagi.

**Arti peluang hujan.** Bila `weights.basis` bernilai `'verified'` atau `'borrowed'`, semua `rain_prob` (`hourly`,
`blocks_3h`, `daily`, titik peta, dan `prob` di `rain_strip`) adalah peluang **hujan tercatat di stasiun**: minimal satu
laporan hujan (RA) atau gerimis (DZ), berapa pun lebatnya, dengan atau tanpa badai. Guntur tanpa hujan dan hujan di
sekitar bandara tidak dihitung. Ini bukan peluang "≥ 1 mm": stasiun tidak melaporkan takaran, jadi klien tidak boleh
menempelkan ambang mm pada angka ini. Pada `'borrowed'` angkanya dikalibrasi di stasiun lokasi sumber. Pada `'equal'` tidak
ada kalibrasi: angkanya porsi model yang memprakirakan hujan (≥ 1 mm sehari, atau ≥ 0,5 mm per blok 3 jam). Ambang mm hanya
berlaku untuk takaran model, seperti di kalimat "k dari n model memprakirakan hujan (≥ 1 mm)". Pada semua `basis` angkanya
dibatasi 0,02–0,98, jadi "6 dari 6 model" pada `'equal'` tampil 98%.

**Harian dan per blok.** Pada `'verified'` dan `'borrowed'`, `rain_prob` di tiap baris `daily` tidak pernah di bawah peluang
blok tertinggi dalam rentangnya, dan tidak pernah di atas jumlah peluang blok-bloknya. Pada `'equal'` tidak ada batas itu,
karena ambang takaran harian dan per blok berbeda: angka harian bisa lebih rendah daripada angka salah satu bloknya.

**Entri BMKG per blok.** BMKG mengirim satu entri per 3 jam, dan jamnya bergeser antarpengambilan. Tiap blok 3 jam memakai
tepat satu entri: dari terbitan terbaru yang punya entri di blok itu, dipilih jam ke-1 dalam blok, lalu jam ke-2, lalu
awal blok (untuk 12.00–15.00: 13.00, 14.00, 12.00). Entri terbitan yang lebih lama tidak pernah menimpa yang baru.
`bmkg_rain`, `bmkg_desc`, `summary.bmkg_text`, deret dan baris `bmkg` di `compare`, serta skor BMKG semuanya memakai entri itu.

**Sisa hari ini.** Baris `daily` untuk hari ini dan `summary` yang membahasnya hanya memakai blok 3 jam yang belum
berakhir saat payload dibuat, dari awal blok itu sampai pukul 24.00 WIB. Blok yang sedang berjalan ikut dihitung utuh,
termasuk jamnya yang sudah lewat: pada pukul 19.57 rentangnya 18.00–24.00. Sebelum pukul 03.00 rentangnya sehari penuh.

- Peluang, jumlah model, `precip`, `confidence`, dan rentang suhu semuanya milik rentang itu. "Paling mungkin pukul ..."
  selalu berada di dalamnya.
- Suara model memakai bobot dan kalibrasi harian, dengan batas yang sama seperti hari penuh (lihat "Harian dan per blok").
  Bila tinggal satu blok, angkanya sama dengan peluang blok itu di `blocks_3h`, kecuali pada `'equal'`.
- Sebuah model ikut dihitung bila jam kosongnya di rentang itu paling banyak 2 (sehari penuh), 1 (12–21 jam), atau 0
  (9 jam ke bawah). Bila yang ikut kurang dari 2 model, `rain_prob`, `precip`, dan `confidence` bernilai `null` dan `text`
  menyebut sebabnya. Syarat 2 model berlaku untuk semua baris `daily`.
- Mulai pukul 20.00 `summary` membahas besok (sehari penuh); baris hari ini tetap dikirim sampai tengah malam. Bila peluang
  hari ini tidak tersedia sebelum pukul 20.00, kalimatnya mengatakan itu dulu, lalu membahas besok, dan `period_from` /
  `period_to` mengikuti besok.
- `confidence_label` pada sisa hari memakai rumus yang sama dengan hari penuh. Ketepatan label hanya pernah diukur untuk hari
  penuh, sehari dan dua hari sebelumnya, dan belum tervalidasi di sana pun.

`summary.text` berbentuk: "Hari ini di Keputih kemungkinan besar hujan (86%), paling mungkin pukul 18.00–21.00 WIB; suhu
25–32 °C. 6 dari 6 model memprakirakan hujan (≥ 1 mm)." Begitu sebagian hari sudah lewat, awalannya menjadi "Sisa hari
ini di Keputih ...". Bagian "paling mungkin pukul ..." hanya ada bila peluang blok itu ≥ 40% dan frasanya bukan
"kemungkinan besar tidak hujan". Kalimat ini hanya memuat fakta yang bisa dihitung. Label
keyakinan tidak ikut karena berasal dari rumus lain dan masih eksperimental; klien menampilkannya terpisah dari
`confidence_label` dengan tanda eksperimental. Bila `weights.basis` bernilai `'equal'`, kalimat ditutup dengan
keterangan bahwa angkanya rata-rata sederhana N model cuaca (dan, pada coverage `none`, bahwa verifikasi tidak
tersedia di lokasi itu).

Frasa peluang hujan **harian** mengikuti persen yang sudah dibulatkan:

| Persen | Frasa | Hujan tercatat (di luar sampel) | Selang 95% |
|---|---|---|---|
| ≥ 60 | kemungkinan besar hujan | 80% dari 357 kasus | 74–84% |
| 20–59 | bisa hujan, bisa tidak | 44% dari 84 kasus | 28–59% |
| < 20 | kemungkinan besar tidak hujan | 14% dari 59 kasus | 6–23% |

Diukur di 4 stasiun dengan prakiraan satu dan dua hari sebelumnya. Hanya tiga frasa, karena hanya tiga kelompok yang
frekuensinya terbukti berbeda. Tidak ada frasa "hampir pasti": peluang ≥ 95% jarang terjadi (12 kasus) dan hujan
tercatat hanya pada 58% di antaranya. Frasa yang sama dipakai untuk semua `weights.basis`; pada parameter pinjaman dan rata-rata
sederhana frekuensinya di keempat stasiun itu mirip (berurutan dari atas: 78%, 46%, 18% dan 79%, 42%, 15%).

Skala ini **tidak berlaku untuk blok 3 jam**. Dari blok berpeluang 40% ke atas, hujan tercatat hanya pada sekitar sepertiganya, jadi
klien menampilkan angkanya saja, atau paling jauh "mungkin hujan"; jangan "kemungkinan besar" untuk jam tertentu.

`daily[].text` untuk sisa hari berbentuk "Sisa hari ini bisa hujan, bisa tidak." Bila rentangnya tinggal satu blok 3 jam,
frasanya paling jauh "bisa hujan, bisa tidak". `daily[].text` yang tidak punya peluang menyebut sebabnya, misalnya
"Peluang hujan belum tersedia: prakiraan untuk hari itu baru sampai pukul 12.00 WIB."

### 3.4 `compare`

Deret per sumber untuk meteogram dan strip hujan.

```ts
interface CompareData {
  location_id: string;
  times: number[];                        // per jam, dari ~24 jam lalu sampai ~72 jam ke depan
  now_index: number;
  series: CompareSeries[];
  rain_strip: {
    threshold_mm: number;                 // 0.5
    times: number[];                      // awal blok 3 jam
    rows: Array<{
      id: string; label: string; role: SeriesRole;
      precip: N[];                        // mm per blok (null untuk sumber kategori)
      rain: (0 | 1 | null)[];             // 1 = hujan menurut sumber itu
    }>;
  };
}
type SeriesRole = 'model' | 'official' | 'blend' | 'observation';
interface CompareSeries {
  id: string;                             // 'icon_global' | 'bmkg' | 'blend' | 'obs'
  label: string;                          // 'ICON', 'BMKG', 'Gabungan Clout', 'Stasiun Juanda'
  role: SeriesRole;
  issued_at: number | null;
  in_blend: boolean;
  t: N[]; rh: N[]; precip: N[]; ws: N[]; wd: N[]; tcc: N[];
  rain: (0 | 1 | null)[];                 // kategori hujan (BMKG, observasi: hujan atau gerimis tercatat); null untuk model
}
```

BMKG hanya terisi satu jam per blok 3 jam, yaitu entri terpilih blok itu (sisanya `null`), observasi hanya di masa lalu, model terisi tiap jam.
Observasi membawa `t`, `rh`, `ws`, `wd`, dan `rain`; `precip` dan `tcc`-nya selalu `null`.
Deret `obs` hanya ada bila coverage `observed`: bacaan stasiun yang jauh tidak dipinjam untuk lokasi lain.

Tampilan perbandingan berbentuk **timeline**: satu sumbu waktu bersama, tiap properti (suhu, hujan, peluang hujan,
kelembapan, angin, arah angin, tutupan awan) menjadi satu lajur, semua lajur ditumpuk dalam satu kolom.

### 3.5 `scores`

```ts
interface ScoresData {
  location_id: string;
  station: string | null;                 // ICAO pembanding; terisi hanya bila coverage 'observed'
  basis: 'verified' | 'borrowed' | 'none';// 'borrowed' = skor milik lokasi sumber; 'none' = tidak ada skor (buckets kosong)
  window_days: number;
  window_from: string | null;             // date; null bila basis 'none'
  window_to: string | null;
  rain_base_rate: N;                      // porsi hari dengan hujan tercatat di stasiun, dalam jendela
  buckets: Array<{
    lead: 'd0' | 'd1' | 'd2';
    label: string;                        // 'Beberapa jam sebelumnya' | 'Sehari sebelumnya' | 'Dua hari sebelumnya'
    n_days: number;
    rows: ScoreRow[];                     // sudah diurutkan, terbaik dulu
  }>;
  notes: string[];                        // kalimat siap tampil; yang pertama menjelaskan asal skor bila bukan milik lokasi ini
}
interface ScoreRow {
  id: string; label: string;
  role: 'model' | 'official' | 'blend' | 'baseline';
  in_blend: boolean;
  n_hours: number;
  t_mae: N; t_bias: N; t_mae_debiased: N;
  n_days: number;
  rain_csi_daily: N; rain_pod_daily: N; rain_far_daily: N; rain_acc_daily: N; rain_brier_daily: N;
  n_blocks: number;
  rain_csi_3h: N; rain_brier_3h: N;
  weight_t: N; weight_rain: N;
}
```

Baris `climatology` memakai porsi hari hujan dan porsi hujan tiap blok 3 jam menurut jamnya, dari jendela latih yang sama
dengan Gabungan Clout; `rain_brier_3h`-nya karena itu sudah tahu kapan biasanya hujan.

### 3.6 `history`

Gabungan dibanding kejadian sebenarnya. Hari lampau dihitung *walk-forward*: bobot untuk hari D hanya memakai data
sebelum D. Hanya terisi bila coverage `observed`; selain itu `days` kosong dan `note` menjelaskan sebabnya.

```ts
interface HistoryData {
  location_id: string;
  lead: 'd1';
  note: string;                           // kalimat siap tampil
  totals: {
    n_days: number;
    t_mae_blend: N;
    t_mae_best_single: N;
    best_single_id: string | null;
    brier_blend: N;
    brier_climatology: N;
    brier_best_single: N;
    csi_blend: N;
    csi_best_single: N;
  };
  days: Array<{
    date: string;
    t_obs_min: N; t_obs_max: N;
    t_blend_mae: N;
    t_best_single_mae: N;
    rain_obs: 0 | 1 | null;               // 1 = hujan atau gerimis tercatat di stasiun pada hari itu
    rain_prob: N;
    outcome: 'hit' | 'miss' | 'false_alarm' | 'correct_negative' | null;
    confidence_label: ConfidenceLabel | null;
  }>;
  hourly: { times: number[]; t_obs: N[]; t_blend: N[] };   // 7 hari terakhir
  // Validasi label keyakinan di luar sampel: porsi prakiraan hujan/tidak harian yang benar pada tiap label.
  confidence_check: Array<{ label: ConfidenceLabel; n_days: number; accuracy: N }>;
}
```

### 3.7 `alerts`

```ts
interface AlertsData {
  alerts: Array<{
    id: string;
    event: string;
    headline: string;
    description: string | null;
    severity: string | null;
    urgency: string | null;
    onset: number | null;
    expires: number | null;
    areas: string[];
    polygons: number[][][];               // daftar cincin [lon, lat]; boleh kosong
    source_url: string | null;
  }>;
}
```

Isinya hanya peringatan yang masih aktif saat payload dibuat. Pesan pembatalan (CAP `Cancel`) tidak pernah tampil dan
mengakhiri peringatan yang dirujuknya; pembaruan (`Update`) menggantikan yang dirujuknya. Peringatan tanpa waktu berakhir
(`expires: null`) dikirim paling lama 6 jam sejak mulai berlaku. Daftar kosong belum berarti aman: periksa dulu
`bmkg_alerts` di `health.sources` (bagian 2).

### 3.8 `insights`

```ts
interface InsightsData {
  insights: Array<{
    id: number;
    location_id: string;
    created_at: number;
    period: string;                       // date (hari lokal WIB) yang dibahas
    summary: string;                      // untuk catatan otomatis: salinan summary.text saat itu
    model_ai: string | null;              // null = kesimpulan otomatis berbasis aturan
  }>;
}
```

### 3.9 AI

```ts
// GET /v1/ai/context?loc=   → Envelope<'ai_context', AiContextData>
interface AiContextData {
  configured: boolean;                    // false → UI menonaktifkan input, tetap menampilkan chip
  chips: Array<{ label: string; value: string }>;   // data yang akan dikirim ke AI
}
// Chip "Periode" adalah rentang yang dibahas chip "Kesimpulan". Chip prakiraan hari ini menyebut awal rentangnya bila
// sebagian hari sudah lewat: "Prakiraan Sel, 22 Des mulai pukul 18.00 WIB". Selain chip, konteks yang dikirim ke AI
// memuat jam sekarang, umur prakiraan, dan status sumber data.

// POST /v1/ai/ask
interface AiAskRequest {
  location_id: string;
  question: string;                       // maks 1000 karakter
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;   // maks 10 giliran
}
// 200:
interface AiAnswerBody {
  schema_version: 1;
  kind: 'ai_answer';
  data: {
    answer: string;
    model: string;
    chips: Array<{ label: string; value: string }>;
    insight_id: number | null;
    generated_at: number;
  };
}
// 503 ai_not_configured, 502 ai_failed, 429 rate_limited
```

### 3.10 `health`

```ts
interface HealthBody {
  schema_version: 1;
  kind: 'health';
  data: {
    api: 'ok';
    db: 'ok' | 'down';
    serving_from: 'db' | 'disk';
    payloads: Array<{ kind: string; key: string; generated_at: number; age_s: number }>;
  };
}
```

### 3.11 `analysis`

Rincian untuk halaman Analisis: angka yang dihitung pipeline tetapi tidak dimuat payload lain. Isinya pelengkap, bukan
pengganti: deret mentah tiap model tetap di `compare`, skor utama di `scores`, prakiraan gabungan di `forecast`.

```ts
// Matriks angka [baris][kolom]; urutan barisnya disebut di tiap field.
type Matrix = N[][];

interface AnalysisData {
  location_id: string;
  // urutan baris untuk semua matriks [model][…]
  model_ids: string[];
  method: AnalysisMethod;
  // model cuaca (urut `model_ids`), lalu BMKG bila diambil untuk lokasi ini
  sources: AnalysisSource[];
  // paling banyak 8 run terbaru per sumber, terbaru dulu
  runs: AnalysisRun[];
  inventory: AnalysisInventory;
  hourly: AnalysisHourly;
  blocks_3h: AnalysisBlocks;
  daily: AnalysisDaily;
  archive: AnalysisArchive;
  published: AnalysisPublished;
  // null bila tidak ada verifikasi, milik sendiri maupun pinjaman; sebabnya di `notes.verification`
  verification: AnalysisVerification | null;
  // null bila jangkauan bukan 'observed'; sebabnya di `notes.station`
  station: AnalysisStation | null;
  // null atau tidak ada pada payload yang dibuat sebelum variabel ini disimpan (23 Des 2026)
  extra: AnalysisExtra | null;
  alert_log: AnalysisAlertLog;
  // kalimat siap tampil; null bila bloknya terisi dan tidak ada yang perlu dijelaskan
  notes: { verification: string | null; station: string | null };
}

// Tetapan perhitungan, supaya keterangan di layar tidak menulis angkanya sendiri.
interface AnalysisMethod {
  window_days: number;
  min_train_days: number;
  rain_block_mm: number;
  rain_day_mm: number;
  // jam prakiraan minimal agar angka satu hari penuh dihitung
  min_hours_day: number;
  min_reports_day: number;
  min_reports_block: number;
  bias_shrink: number;
  calibration_strength: number;
  bootstrap_block_days: number;
  bootstrap_n: number;
  alpha: number;
  confidence: {
    status: ConfidenceStatus;
    // batas bawah label 'tinggi' dan 'sedang'
    high: number;
    mid: number;
    agreement_weight: number;
    history_weight: number;
    spread_zero_c: number;
    mae_zero_c: number;
    brier_zero: number;
    borrowed_factor: number;
  };
}

interface AnalysisSource {
  id: string;
  label: string;
  role: 'model' | 'official';
  provider: string;
  tier: 'core' | 'complement' | 'none';
  // jarak kisi model; null untuk BMKG
  resolution_km: N;
  in_blend: boolean;
  stale_after_h: N;
  drop_after_h: N;
  // pengambilan gagal berturut-turut sampai payload dibuat
  consecutive_failures: number;
}

interface AnalysisRun {
  source: string;
  issued_at: number;
  // true = waktu dijalankannya diperkirakan, bukan dilaporkan penyedia
  issued_est: boolean;
  // terakhir kali isi run ini terlihat, bukan pertama kali tersedia
  fetched_at: number;
  n_values: number;
}

interface AnalysisInventory {
  forecasts: Array<{
    source: string;
    lead: Lead;
    // 'backfill' = arsip penyedia (tanpa kelembapan, angin rata-rata, dan awan), 'live' = diambil sendiri tiap jam
    origin: 'live' | 'backfill';
    rows: number;
    from: number;
    to: number;
    // jumlah baris yang terisi per variabel; variabel tambahan tidak ada pada payload lama
    filled: Record<'t' | 'rh' | 'precip' | 'ws' | 'wd' | 'tcc' | 'rain', number> & Record<ExtraVar, N>;
  }>;
  // null bila jangkauan bukan 'observed'
  observations: {
    station: string;
    rows: number;
    from: number;
    to: number;
    filled: Record<'t' | 'rh' | 'ws' | 'wd' | 'wx', number> & Record<'qnh' | 'gust' | 'vis' | 'sky', N>;
  } | null;
}

// Statistik antarmodel per jam, tanpa bobot dan tanpa koreksi bias; hanya model yang ikut gabungan.
interface HourlyStat {
  n: number[];
  // min, max, median, dan sd null bila kurang dari 2 model
  min: N[];
  max: N[];
  median: N[];
  mean: N[];
  sd: N[];
}
type HourlyStatKey = 't' | 'rh' | 'precip' | 'ws' | 'tcc' | 'dew' | 'heat';

interface AnalysisHourly {
  // per jam, 24 jam lalu sampai 72 jam ke depan
  times: number[];
  now_index: number;
  // parameter gabungan yang dipakai jam itu: 1 = 'd1', 2 = 'd2'; null = tidak ada data
  param_lead: (1 | 2 | null)[];
  stats: Record<HourlyStatKey, HourlyStat>;
  // [model][jam] suhu setelah koreksi bias; null bila koreksi tidak dipakai di lokasi ini
  t_corrected: Matrix | null;
  // [model][jam] titik embun, °C
  dew: Matrix;
  // [model][jam] indeks panas, °C
  heat: Matrix;
  wind: {
    // komponen rata-rata antarmodel, km/jam: u positif bertiup ke timur, v positif ke utara
    u: N[];
    v: N[];
    // laju dan arah asal vektor rata-rata itu; `dir` null bila lajunya nol
    speed: N[];
    dir: N[];
    // kesepakatan arah antarmodel: 1 = searah, 0 = saling meniadakan
    dir_agreement: N[];
    // semua model × jam yang belum lewat
    rose: WindRose;
  };
}

interface WindRose {
  from: number;
  to: number;
  // arah tengah tiap sektor, derajat: 0, 30, … 330
  sectors: number[];
  // batas bawah tiap kelas kecepatan, km/jam (Beaufort 1–6); di bawah yang pertama = teduh
  edges_kmh: number[];
  // [kelas][sektor] jumlah laporan atau model-jam
  counts: number[][];
  calm: number;
  // ada kecepatan tetapi arahnya berubah-ubah atau tidak dilaporkan
  variable: number;
  n: number;
}

interface AnalysisBlocks {
  // awal blok, dari blok yang sedang berjalan
  times: number[];
  // model yang memprakirakan hujan ≥ `method.rain_block_mm`, dan yang punya prakiraan lengkap
  votes_yes: number[];
  votes_n: number[];
  // porsi suara berbobot sebelum kalibrasi
  raw: N[];
  // sesudah kalibrasi; angka yang sama dengan `forecast.blocks_3h.rain_prob`
  rain_prob: N[];
  // porsi hujan stasiun pada jam blok itu dalam jendela latih; null bila tanpa verifikasi
  climatology: N[] | null;
  param_lead: (1 | 2 | null)[];
}

// Angka SEHARI PENUH, juga untuk hari ini (berbeda dari `forecast.daily`, yang hanya memuat sisa hari).
interface AnalysisDaily {
  dates: string[];
  // [model][hari] jumlah jam yang punya suhu
  hours: number[][];
  t_min: Matrix;
  t_max: Matrix;
  precip: Matrix;
  ws_mean: Matrix;
  ws_max: Matrix;
  rh_mean: Matrix;
  tcc_mean: Matrix;
  dew_mean: Matrix;
  heat_max: Matrix;
  blend: {
    t_min: N[];
    t_max: N[];
    precip: N[];
    rain_prob: N[];
    votes_yes: number[];
    votes_n: number[];
    // null bila jangkauan 'none'
    confidence: N[];
  };
}

interface AnalysisArchive {
  // paling banyak 90 hari terakhir, lalu hari ini dan dua hari berikutnya
  dates: string[];
  // urut 'd0', 'd1', 'd2'
  leads: Array<{ lead: Lead; t_min: Matrix; t_max: Matrix; precip: Matrix }>;
  // seberapa jauh tiap model mengubah prakiraannya sendiri, dalam `method.window_days` hari terakhir
  change: Array<{
    from: Lead;
    to: Lead;
    // per model: rata-rata |selisih suhu per jam|, °C
    t_abs: N[];
    n_hours: number[];
    // per model: hari yang tebakan hujan/tidaknya berbalik
    rain_flips: number[];
    n_days: number[];
  }>;
}

// Angka Gabungan Clout seperti yang benar-benar terbit, menurut jarak prakiraannya.
interface AnalysisPublished {
  leads: Lead[];
  // [lead][jam], sejajar `hourly.times`
  hourly: { t: Matrix; precip: Matrix; rain_prob: Matrix };
  daily: Array<{ date: string; lead: Lead; t_min: N; t_max: N; precip: N; rain_prob: N }>;
}

interface AnalysisVerification {
  basis: 'verified' | 'borrowed';
  // tempat semua angka di blok ini diukur; `distance_km` = jarak stasiun ke lokasi yang diminta
  measured_at: { location_id: string; location_name: string; icao: string; station_name: string; distance_km: number };
  // false = koreksi bias di bawah tidak dipakai di lokasi ini (parameter pinjaman, atau belum disetel)
  bias_applied: boolean;
  // urut 'd0', 'd1', 'd2'; dari `method.window_days` hari terakhir
  leads: VerificationLead[];
  // 'd1' dan 'd2'; semua hari uji di luar sampel. Kosong selama hari latihnya belum cukup
  evaluation: Evaluation[];
  reliability: Reliability[];
  // korelasi galat suhu antarmodel [model][model], 'd1', setelah galat rata-rata tiap jam dibuang;
  // model yang datanya kurang dari 80% kasus tidak ikut: baris dan kolomnya null
  error_corr: { n_hours: number; r: Matrix } | null;
}

interface VerificationLead {
  lead: Lead;
  // false untuk 'd0': dihitung tetapi tidak dipakai prakiraan mana pun
  in_use: boolean;
  // false = hari latih belum cukup, bobotnya rata
  tuned: boolean;
  window_from: string;
  window_to: string;
  n_days: number;
  // `model_ids` lalu 'bmkg'; urutan `weights.rain_block` dan `weights.rain_daily`
  voter_ids: string[];
  weights: { t: N[]; rain_block: N[]; rain_daily: N[] };
  // per model: MAE suhu setelah koreksi bias, di dalam jendela latih (dasar bobot suhu)
  t_mae_fit: N[];
  // rekam jejak gabungan di dalam jendela latih (masukan rumus keyakinan)
  blend_fit: { t_mae: N; brier_block: N; brier_daily: N };
  // porsi blok dan hari dengan hujan tercatat dalam jendela; `by_block` urut 00, 03, … 21
  rain_rate: { block: N; daily: N; by_block: N[] };
  // [model][24] bias suhu yang dipakai (prakiraan − stasiun, disusutkan); kolom k = pukul (k+1).00 WIB
  bias: Matrix;
  bias_n: number[][];
  // null bila belum disetel
  calibration: { block: CalibrationBin[]; daily: CalibrationBin[] } | null;
  scores: ScoreDetail[];
}

interface CalibrationBin {
  // batas porsi suara, 0..1
  lo: number;
  hi: number;
  n: number;
  // porsi kasus dengan hujan tercatat; null bila n = 0
  observed: N;
  // titik kurva yang dipakai: porsi suara → peluang
  x: number;
  y: number;
}

// Pelengkap baris `scores` dengan `id` dan lead yang sama.
interface ScoreDetail {
  id: string;
  n_hours: number;
  t_rmse: N;
  // persentil 5, 25, 50, 75, 95 dari galat suhu (prakiraan − stasiun), °C
  t_err_q: [number, number, number, number, number] | null;
  daily: Contingency;
  block: Contingency;
  // 1 − Brier / Brier klimatologi
  bss_daily: N;
  bss_block: N;
}

// Sumber berupa peluang dihitung "hujan" bila ≥ 50%.
interface Contingency {
  n: number;
  hits: number;
  misses: number;
  false_alarms: number;
  correct_negatives: number;
  // (kena + alarm palsu) / (kena + terlewat); 1 = sesering kejadiannya
  freq_bias: N;
  // skor ancaman adil (Gilbert); 0 = setara tebakan acak
  ets: N;
}

type EvaluationMetric = 't_mae' | 'rain_brier_3h' | 'rain_brier_daily';
type EvaluationVerdict = 'better' | 'unproven' | 'worse' | 'too_few';

interface Evaluation {
  lead: Lead;
  n_test: number;
  from: string;
  to: string;
  rain_days: number;
  obs_days: number;
  // selisih = Gabungan Clout − pembanding; negatif = Gabungan Clout lebih baik
  tests: Array<{
    metric: EvaluationMetric;
    against: 'single' | 'ens_mean' | 'climatology';
    id: string;
    diff: N;
    lo: N;
    hi: N;
    p: N;
    n_days: number;
    verdict: EvaluationVerdict;
  }>;
  // model yang datanya terlalu bolong untuk ikut dibandingkan
  left_out: Record<EvaluationMetric, string[]>;
  // 'blend', 'ens_mean', 'climatology', lalu `model_ids`; urutan baris semua matriks [sumber][…] di bawah
  ids: string[];
  // galat suhu; kolom k = pukul (k+1).00 WIB
  by_hour: { mae: Matrix; bias: Matrix; n: number[][] };
  // hujan per blok 3 jam, urut 00, 03, … 21; `n` = kasus yang sama untuk ketiga Brier
  by_block: { n: number[]; observed: N[]; mean_prob: N[]; brier: { blend: N[]; ens_mean: N[]; climatology: N[] } };
  // paling banyak 90 hari uji terakhir
  by_day: {
    dates: string[];
    // jam dengan suhu Gabungan Clout dan stasiun
    n_hours: number[];
    t_mae: Matrix;
    rain_obs: Bit[];
    rain_prob: { blend: N[]; ens_mean: N[]; climatology: N[] };
    // [model][hari] 1 = model memprakirakan ≥ `method.rain_day_mm`
    rain_model: Bit[][];
  };
  // skor bergulir `method.window_days` hari yang berakhir pada tiap tanggal, paling banyak 90 tanggal terakhir
  rolling: { dates: string[]; n_days: number[]; t_mae: Matrix; brier_daily: Matrix; brier_3h: Matrix };
}

interface Reliability {
  // 'here' = stasiun `measured_at`; 'all' = semua lokasi teramati digabung
  scope: 'here' | 'all';
  kind: 'daily' | 'block';
  leads: Lead[];
  n_stations: number;
  from: string;
  to: string;
  bins: Array<{
    // batas kelompok dalam persen bulat, keduanya termasuk
    lo: number;
    hi: number;
    n: number;
    mean_prob: N;
    observed: N;
    // selang 95%; null bila kasusnya kurang atau kejadiannya 0% / 100%
    ci_lo: N;
    ci_hi: N;
  }>;
}

interface AnalysisStation {
  icao: string;
  name: string;
  from: number;
  to: number;
  n_reports: number;
  n_days: number;
  // 24 kolom; kolom h = laporan pukul h.00 sampai h.59 WIB
  by_hour: {
    n_reports: number[];
    n_days: number[];
    t_mean: N[];
    t_min: N[];
    t_max: N[];
    rh_mean: N[];
    ws_mean: N[];
    // hari dengan sedikitnya satu laporan hujan / guntur pada jam itu
    rain_days: number[];
    thunder_days: number[];
  };
  by_month: Array<{ month: string; n_days: number; rain_days: number; thunder_days: number; t_mean: N; t_min: N; t_max: N }>;
  // paling banyak 90 hari terakhir; angka cuaca null bila laporannya kurang dari `method.min_reports_day`
  days: {
    dates: string[];
    n_reports: number[];
    t_min: N[];
    t_max: N[];
    rh_mean: N[];
    ws_max: N[];
    rain_reports: (number | null)[];
    thunder_reports: (number | null)[];
  };
  rose: WindRose;
  // kode cuaca mentah METAR, tersering dulu; laporan tanpa kode tidak termasuk
  codes: Array<{ code: string; n: number; rain: 0 | 1 }>;
  // laporan 48 jam terakhir
  recent: { times: number[]; t: N[]; rh: N[]; dew: N[]; heat: N[]; ws: N[]; wd: N[]; wx: (string | null)[]; rain: Bit[] };
}

type ExtraVar = 'pmsl' | 'gust' | 'vis' | 'cape' | 'lcc' | 'mcc' | 'hcc';

// Tekanan, hembusan, jarak pandang, CAPE, dan awan per lapisan. Tidak satu pun ikut gabungan, keyakinan, atau kesimpulan.
// Satuan: pmsl hPa, gust km/jam (tertinggi selama jam itu), vis m, cape J/kg, lcc/mcc/hcc %.
interface AnalysisExtra {
  // batas atas jarak pandang METAR: nilai stasiun sebesar ini berarti "10 km atau lebih"
  vis_cap_m: number;
  // [model][jam] sejajar `hourly.times`; baris model yang tidak punya variabelnya seluruhnya null
  hourly: Record<ExtraVar, Matrix> & {
    // tanpa `cape`: nilainya tidak sebanding antarmodel
    stats: Record<Exclude<ExtraVar, 'cape'>, HourlyStat>;
  };
  // [model][hari] sejajar `daily.dates`, sehari penuh
  daily: Record<'pmsl_mean' | 'gust_max' | 'vis_min' | 'cape_max' | 'lcc_mean' | 'mcc_mean' | 'hcc_mean', Matrix>;
  // null bila `station` null
  station: {
    // 24 kolom seperti `station.by_hour`; `vis_below` = laporan di bawah `vis_cap_m` dari `vis_n` laporan
    by_hour: { qnh_mean: N[]; vis_n: number[]; vis_below: number[] };
    // sejajar `station.days.dates`
    days: { qnh_mean: N[]; vis_min: N[] };
    // sejajar `station.recent.times`. `gust` null = tidak dilaporkan, bukan nol; `sky` = notasi METAR; `base_m` = dasar terendah
    recent: { qnh: N[]; gust: N[]; vis: N[]; sky: (string | null)[]; base_m: N[] };
  } | null;
  // galat mentah model terhadap stasiun; null bila jangkauan bukan 'observed' atau belum ada pasangan
  check: {
    station: string;
    elevation_m: N;
    from: number;
    to: number;
    // bias dan MAE null selama harinya kurang dari ini
    min_days: number;
    rows: Array<{
      var: 'pmsl' | 'vis';
      lead: Lead;
      id: string;
      n_hours: number;
      n_days: number;
      // prakiraan − stasiun: hPa, atau m sesudah model dipotong pada `vis_cap_m`
      bias: N;
      mae: N;
      // hanya 'vis': jam saat stasiun melaporkan di bawah batas, dan MAE bila selalu ditebak sebesar batas itu
      n_below: N;
      mae_cap: N;
    }>;
  } | null;
}

interface AnalysisAlertLog {
  // peringatan pertama yang tersimpan; null bila belum ada satu pun
  since: number | null;
  // peringatan 30 hari terakhir yang poligonnya mencakup lokasi ini, terbaru dulu
  items: Array<{
    id: string;
    event: string;
    headline: string;
    severity: string | null;
    urgency: string | null;
    certainty: string | null;
    sent: number | null;
    onset: number | null;
    expires: number | null;
    // masih berlaku saat payload dibuat
    active: boolean;
  }>;
  // peringatan dalam periode yang sama tanpa poligon, jadi tidak bisa dicocokkan dengan lokasi
  unmapped: number;
}
```

**Status verifikasi.** Hanya suhu dan hujan yang dicocokkan dengan stasiun. Kelembapan, angin, tutupan awan, serta
turunannya (`dew`, `heat`, `wind`, dan statistiknya) belum pernah diverifikasi dan harus ditandai "belum diverifikasi" di
layar. Label keyakinan tetap eksperimental (`method.confidence.status`).

Isi `extra` tidak pernah masuk gabungan, keyakinan, atau kesimpulan. Tekanan dan jarak pandang punya galat mentah di
`extra.check` (lokasi 'observed' saja); hembusan, CAPE, dan awan per lapisan belum diverifikasi.

**Bila kosong.**

| Bagian | `null` atau kosong bila | Yang ditampilkan |
|---|---|---|
| `verification` | jangkauan 'none', atau stasiunnya belum punya data yang bisa dicocokkan | `notes.verification` |
| `verification.evaluation`, `reliability` | hari ujinya belum ada; `reliability` menunggu 'd1' dan 'd2' | "hari uji belum cukup" |
| `verification.leads[].calibration` | parameter belum disetel (`tuned: false`) | bobot rata, tanpa kalibrasi |
| `hourly.t_corrected` | koreksi bias tidak dipakai (`bias_applied: false` atau tanpa verifikasi) | sebabnya |
| `blocks_3h.climatology` | tanpa verifikasi | tidak digambar |
| `station`, `inventory.observations` | jangkauan bukan 'observed'. Pengamatan stasiun jauh tidak dipinjamkan | `notes.station` |
| `extra` | payload dibuat oleh versi sebelum 23 Des 2026 | keterangan bahwa datanya belum ada |
| `extra.station`, `extra.check` | jangkauan bukan 'observed'; `check` juga bila belum ada pasangan jam | `notes.station` |
| `extra.check.rows[].bias`, `mae`, `mae_cap` | harinya kurang dari `min_days` | "–" |
| `extra.hourly.*[model]`, `extra.daily.*[model]` | model itu tidak menyediakan variabelnya | "–", sebut modelnya |
| `daily`, `archive` | jam prakiraan hari itu kurang dari `method.min_hours_day` (`daily.t_min`/`t_max`: kurang dari 12) | "–" |
| `daily.blend.confidence` | jangkauan 'none' | tidak ada label |
| `daily.blend.precip`, `rain_prob`, `confidence` | kurang dari 2 model punya prakiraan lengkap hari itu | "–" |

Bila `verification.basis` = 'borrowed', semua angkanya diukur di `measured_at`, bukan di lokasi yang diminta. Layar wajib
menyebut nama stasiunnya di dekat angka. `notes.verification` terisi pada basis ini, `verification` tetap ada.

**Arti dan batas angka.**
- `hourly.stats` menghitung nilai mentah tanpa bobot, jadi `mean` suhu berbeda dari `forecast.hourly.t` dan `sd` berbeda
  dari `forecast.hourly.t_spread` (berbobot, sesudah koreksi bias). `sd` = simpangan baku populasi.
- `dew` memakai rumus Magnus (17,625; 243,04 °C). `heat` memakai regresi Rothfusz dari NWS beserta koreksinya, dan rumus
  sederhana Steadman di bawah 80 °F. Keduanya dihitung per model dari suhu dan kelembapan model itu sendiri. Tidak ada
  kelas bahaya: ambangnya belum diuji untuk lokasi ini.
- `WindRose` memakai 12 sektor karena METAR melaporkan arah per 10°; 16 sektor akan terisi tidak merata. Mawar stasiun
  hanya memakai laporan rutin (menit 00 dan 30), supaya laporan khusus saat cuaca buruk tidak dihitung ganda.
- `blocks_3h.raw` → `rain_prob` memperlihatkan pengaruh kalibrasi. Tanpa kalibrasi keduanya sama, kecuali peluang selalu
  dibatasi 0,02–0,98.
- `published.*.rain_prob` null untuk angka yang terbit sebelum 23 Des 2026 00.00 UTC: saat itu guntur tanpa hujan masih
  dihitung hujan, jadi tidak bisa dibandingkan dengan yang sekarang. Angka harian tidak menyimpan waktu terbit, jadi
  batasnya memakai tanggal dikurangi jarak prakiraan.
- `archive.leads` 'd0' berasal dari run terakhir di hari yang sama. Hanya run terakhir per jarak prakiraan yang disimpan,
  sehingga `change` membandingkan jarak, bukan run demi run.
- `evaluation.tests` berisi banyak uji sekaligus tanpa koreksi uji berganda: satu "better" yang berdiri sendiri bukan
  bukti kuat. `p` = 0 ditampilkan "< 0,001".
- `evaluation` memakai semua hari uji, sedangkan `leads[].scores` hanya jendela latih. Angkanya boleh berbeda.
- `by_hour.rain_days` dan `by_month` adalah pola selama stasiun direkam (`from`–`to`), bukan normal iklim 30 tahun.
- `extra` memakai satuan yang disimpan: tekanan hPa, hembusan km/jam (tertinggi selama jam yang berakhir pada `valid_at`),
  jarak pandang m, CAPE J/kg, awan % (rendah sampai 3 km, menengah 3–8 km, tinggi di atas 8 km), dasar awan m
  (kaki METAR × 0,3048, dari permukaan lapangan terbang).
- Yang tidak disediakan: hembusan dan CAPE oleh ECMWF AIFS; jarak pandang oleh ICON, ARPEGE, dan ECMWF AIFS. Arsip
  penyedia untuk 'd1' dan 'd2' hanya punya hembusan ICON, UKMO, ARPEGE, dan GFS, jarak pandang UKMO, serta CAPE UKMO,
  ARPEGE, dan GFS; awan per lapisan tidak ada di arsip mana pun.
- CAPE tidak punya `stats` dan tidak boleh dirata-ratakan antarmodel: penyedia tidak menjelaskan parsel udara yang dipakai
  tiap model, dan nilainya bisa berbeda beberapa kali lipat pada jam yang sama. Tidak ada batas bahaya.
- `extra.station.recent.gust` null berarti laporan tidak menyebut hembusan, **bukan** nol. Karena itu hembusan tidak
  diverifikasi.
- Jarak pandang METAR berhenti di `vis_cap_m`; nilai sebesar itu berarti "10 km atau lebih". `extra.check` memotong nilai
  model di batas yang sama. `mae_cap` = MAE bila selalu ditebak 10 km: model baru berguna bila MAE-nya lebih kecil.
- `extra.check` membandingkan prakiraan apa adanya dengan laporan pada jam bulat, tanpa parameter yang disetel dari data
  itu. Tekanan stasiun adalah QNH: dibulatkan ke bawah ke 1 hPa (konvensi ICAO), sehingga bias sekitar +0,5 hPa bisa
  berasal dari pembulatan. Beda QNH dan tekanan permukaan laut di stasiun ini kira-kira kurang dari 0,2 hPa
  (`elevation_m` 2–27 m menurut daftar stasiun IEM).
- BMKG mengirim kolom jarak pandang, tetapi kosong di semua entri saat diperiksa 23 Des 2026, jadi tidak disimpan.
- Jumlah hujan (mm) stasiun tidak pernah dikirim: stasiun di wilayah ini tidak melaporkannya.

**Ukuran.** ± 90–190 kB per lokasi (± 20–40 kB terkompresi). Deret yang tumbuh dibatasi 90 hari.

**Kegagalan.** Pembuatannya terpisah: bila gagal, payload lain tetap terbit dan payload `analysis` yang lama tetap
disajikan. Frontend membaca umurnya dari `generated_at`, dan harus siap menerima 404 atau 503 `not_ready`.

## 4. Sumber yang wajib dicantumkan
`attribution` di envelope selalu berisi BMKG (wajib menurut ketentuan BMKG), Open-Meteo, dan Iowa Environmental
Mesonet. Frontend menampilkannya secara tetap, ditambah atribusi peta (OpenFreeMap / OpenStreetMap).
