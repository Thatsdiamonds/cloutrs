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
  detail: string | null;      // mis. 'HTTP 403'
}

interface Attribution { name: string; url: string; note: string | null }
```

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
    rain: 0 | 1 | null;                   // 1 = stasiun melaporkan hujan, gerimis, atau badai petir saat itu
  } | null;
  summary: {
    text: string;                         // kesimpulan siap tampil; tidak memuat label keyakinan (lihat di bawah)
    confidence: N;                        // null bila coverage 'none'
    confidence_label: ConfidenceLabel | null;   // null bila coverage 'none'
    confidence_status: 'experimental' | 'validated';   // 'experimental' → UI wajib menandai label keyakinan
    period_from: number;
    period_to: number;
    sources: string[];                    // id sumber yang ikut dalam blend
    bmkg_text: string | null;             // kondisi BMKG untuk periode yang sama, bila ada
  };
  hourly: {
    times: number[];
    t: N[]; rh: N[]; precip: N[]; ws: N[]; wd: N[]; tcc: N[];
    rain_prob: N[];                       // peluang >= 0,5 mm pada blok 3 jam yang memuat jam ini
    confidence: N[];
    t_spread: N[];                        // simpangan baku antarmodel setelah koreksi bias
    n_models: number[];
  };
  blocks_3h: {
    times: number[];                      // awal blok, sejajar 00/03/06/... WIB
    rain_prob: N[];
    precip: N[];
    confidence: N[];
    bmkg_rain: (0 | 1 | null)[];
    bmkg_desc: (string | null)[];
  };
  daily: Array<{
    date: string;                         // hari lokal WIB
    from: number;
    to: number;
    t_min: N; t_max: N;
    precip: N;
    rain_prob: N;                         // peluang >= 1 mm dalam sehari
    confidence: N;                        // null bila coverage 'none'
    confidence_label: ConfidenceLabel | null;
    text: string;                         // frasa tanpa angka ('Sangat mungkin hujan.'); angkanya ada di field lain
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

`summary.text` berbentuk: "Hari ini di Keputih hampir pasti hujan (96%), paling mungkin pukul 18.00–21.00 WIB; suhu
25–32 °C. 6 dari 6 model memprakirakan hujan (≥ 1 mm)." Kalimat ini hanya memuat fakta yang bisa dihitung. Label
keyakinan tidak ikut karena berasal dari rumus lain dan masih eksperimental; klien menampilkannya terpisah dari
`confidence_label` dengan tanda eksperimental. Bila `weights.basis` bernilai `'equal'`, kalimat ditutup dengan
keterangan bahwa angkanya rata-rata sederhana N model cuaca (dan, pada coverage `none`, bahwa verifikasi tidak
tersedia di lokasi itu).

Frasa peluang hujan **harian** mengikuti persen yang sudah dibulatkan:

| Persen | Frasa | Benar-benar hujan (di luar sampel) |
|---|---|---|
| ≥ 95 | hampir pasti hujan | 93% dari 30 hari |
| 80–94 | sangat mungkin hujan | 85% dari 96 hari |
| 60–79 | kemungkinan besar hujan | 79% dari 56 hari |
| 20–59 | bisa hujan, bisa tidak | 50% dari 32 hari |
| 5–19 | lebih mungkin tidak hujan | 32% dari 22 hari |
| < 5 | sangat mungkin tidak hujan | 6% dari 16 hari |

Skalanya sengaja tidak simetris karena peluang harian yang rendah terbukti meremehkan hujan (4 stasiun, 63 hari uji,
prakiraan sehari sebelumnya; sampel di kelompok bawah masih kecil). Bila `weights.basis` bukan `'verified'`, frasa
terkuat di kedua ujung tidak dipakai: paling jauh "sangat mungkin hujan" dan "lebih mungkin tidak hujan".

Skala ini **tidak berlaku untuk blok 3 jam**. Peluang per blok di atas 40% hanya terjadi sekitar 40% dari waktu, jadi
klien menampilkan angkanya saja, atau paling jauh "mungkin hujan"; jangan "kemungkinan besar" untuk jam tertentu.

`daily[].text` yang tidak punya peluang menyebut sebabnya, misalnya "Peluang hujan belum tersedia: prakiraan untuk
hari itu baru sampai pukul 12.00 WIB."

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
  rain: (0 | 1 | null)[];                 // kategori hujan (BMKG, observasi); null untuk model
}
```

BMKG hanya terisi tiap 3 jam (sisanya `null`), observasi hanya di masa lalu, model terisi tiap jam.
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
  rain_base_rate: N;                      // porsi hari hujan dalam jendela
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
    rain_obs: 0 | 1 | null;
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

## 4. Sumber yang wajib dicantumkan
`attribution` di envelope selalu berisi BMKG (wajib menurut ketentuan BMKG), Open-Meteo, dan Iowa Environmental
Mesonet. Frontend menampilkannya secara tetap, ditambah atribusi peta (OpenFreeMap / OpenStreetMap).
