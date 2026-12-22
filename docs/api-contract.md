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
  label: string;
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
  coverage_radius_km: number;               // ketukan lebih jauh dari ini ke titik terdekat = 'di luar cakupan'
  locations: Location[];
}
interface Location {
  id: string;
  name: string;               // 'Keputih, Surabaya'
  region: string;             // 'Jawa Timur'
  lat: number;
  lon: number;
  adm4: string | null;        // kode wilayah BMKG; null = BMKG tidak diambil untuk titik ini
  station: { icao: string; name: string; lat: number; lon: number; distance_km: number } | null;
  verified: boolean;          // punya stasiun observasi sendiri
  weights_from: string | null;// id lokasi sumber bobot pinjaman bila !verified
}
```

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
  verified: boolean;
  skill: { t_mae: N; rain_bss: N; label: 'baik' | 'sedang' | 'lemah' | null };  // skor blend 30 hari, untuk warna titik
  rain_prob: N[];
  precip: N[];
  t: N[];
  ws: N[];
  wd: N[];
  confidence: N[];
}
```

### 3.3 `forecast`

```ts
type ConfidenceLabel = 'tinggi' | 'sedang' | 'rendah';

interface ForecastData {
  location: Location;
  summary: {
    text: string;                         // satu kalimat kesimpulan
    confidence: N;
    confidence_label: ConfidenceLabel | null;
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
    confidence: N;
    confidence_label: ConfidenceLabel | null;
    text: string;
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
  label: string;
  role: SeriesRole;
  issued_at: number | null;
  in_blend: boolean;
  t: N[]; rh: N[]; precip: N[]; ws: N[]; wd: N[]; tcc: N[];
  rain: (0 | 1 | null)[];                 // kategori hujan (BMKG, observasi); null untuk model
}
```

BMKG hanya terisi tiap 3 jam (sisanya `null`), observasi hanya di masa lalu, model terisi tiap jam.
Observasi membawa `t`, `rh`, `ws`, `wd`, dan `rain`; `precip` dan `tcc`-nya selalu `null`.

Tampilan perbandingan berbentuk **timeline**: satu sumbu waktu bersama, tiap properti (suhu, hujan, peluang hujan,
kelembapan, angin, arah angin, tutupan awan) menjadi satu lajur, semua lajur ditumpuk dalam satu kolom.

### 3.5 `scores`

```ts
interface ScoresData {
  location_id: string;
  station: string | null;
  basis: 'verified' | 'borrowed' | 'none';
  window_days: number;
  window_from: string | null;             // date; null bila basis 'none'
  window_to: string | null;
  rain_base_rate: N;                      // porsi hari hujan dalam jendela
  buckets: Array<{
    lead: 'd0' | 'd1' | 'd2';
    label: string;                        // '0–24 jam' dst.
    n_days: number;
    rows: ScoreRow[];                     // sudah diurutkan, terbaik dulu
  }>;
  notes: string[];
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

Blend dibanding kejadian sebenarnya. Hari lampau dihitung *walk-forward*: bobot untuk hari D hanya memakai data
sebelum D.

```ts
interface HistoryData {
  location_id: string;
  lead: 'd1';
  note: string;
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
    period: string;
    summary: string;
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
