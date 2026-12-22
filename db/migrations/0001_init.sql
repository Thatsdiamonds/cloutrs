-- Clout: skema awal. Berlaku untuk Postgres lokal (Docker) dan Neon tanpa perubahan.
-- Prinsip: Postgres hanya untuk data "panas"; run mentah disimpan terkompresi di luar DB (r2_key).

CREATE TABLE stations (
    icao        text PRIMARY KEY,
    name        text NOT NULL,
    lat         double precision NOT NULL,
    lon         double precision NOT NULL
);

CREATE TABLE locations (
    id           smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code         text NOT NULL UNIQUE,              -- slug, mis. 'keputih'
    name         text NOT NULL,
    region       text NOT NULL,
    adm4_bmkg    text,                              -- null = BMKG tidak diambil
    lat          double precision NOT NULL,
    lon          double precision NOT NULL,
    station      text REFERENCES stations (icao),   -- stasiun verifikasi
    weights_from text,                              -- code lokasi sumber bobot pinjaman
    sort         smallint NOT NULL DEFAULT 0,
    active       boolean NOT NULL DEFAULT true
);

CREATE TABLE sources (
    id            smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code          text NOT NULL UNIQUE,             -- 'icon_global', 'bmkg', 'blend', ...
    provider      text NOT NULL,                    -- 'open-meteo' | 'bmkg' | 'clout'
    model         text,
    label         text NOT NULL,
    role          text NOT NULL CHECK (role IN ('model', 'official', 'blend', 'baseline')),
    tier          text NOT NULL DEFAULT 'core' CHECK (tier IN ('core', 'complement', 'none')),
    resolution_km real,
    meta_dir      text,                             -- direktori meta.json Open-Meteo
    sort          smallint NOT NULL DEFAULT 0,
    active        boolean NOT NULL DEFAULT true
);

-- Satu baris per run per sumber per lokasi. Isi mentahnya ada di r2_key.
CREATE TABLE forecast_runs (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id    smallint NOT NULL REFERENCES sources (id),
    location_id  smallint NOT NULL REFERENCES locations (id),
    issued_at    timestamptz NOT NULL,
    issued_est   boolean NOT NULL DEFAULT false,    -- true = waktu terbit diperkirakan
    fetched_at   timestamptz NOT NULL,
    content_hash text NOT NULL,
    r2_key       text,
    n_values     integer NOT NULL DEFAULT 0,
    UNIQUE (source_id, location_id, issued_at)
);
CREATE INDEX forecast_runs_latest ON forecast_runs (source_id, location_id, fetched_at DESC);

-- Nilai prakiraan terpilih: satu baris per sumber x lokasi x waktu berlaku x lead bucket.
-- lead_bucket = floor(lead_jam / 24). Run yang lebih baru menimpa baris dalam bucket yang sama,
-- sehingga bucket 1 = "prakiraan dari kira-kira sehari sebelumnya".
CREATE TABLE forecast_values (
    source_id    smallint NOT NULL,
    location_id  smallint NOT NULL,
    valid_at     timestamptz NOT NULL,
    lead_bucket  smallint NOT NULL,
    lead_h       smallint NOT NULL,
    run_id       bigint,                            -- null = hasil backfill
    t            real,                              -- degC
    rh           real,                              -- %
    precip       real,                              -- mm selama jam yang berakhir di valid_at
    ws           real,                              -- km/jam
    wd           real,                              -- derajat
    tcc          real,                              -- %
    rain         smallint,                          -- kategori hujan 0/1 (sumber kategori, mis. BMKG)
    wx           text,                              -- deskripsi cuaca (BMKG)
    PRIMARY KEY (source_id, location_id, valid_at, lead_bucket)
) PARTITION BY RANGE (valid_at);
CREATE INDEX forecast_values_valid_brin ON forecast_values USING brin (valid_at);

-- Membuat partisi bulanan bila belum ada. Dipanggil ingest sebelum menulis.
CREATE FUNCTION clout_ensure_partitions(p_from timestamptz, p_to timestamptz) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
    m       date := date_trunc('month', p_from AT TIME ZONE 'UTC')::date;
    m_end   date := date_trunc('month', p_to AT TIME ZONE 'UTC')::date;
    made    integer := 0;
    part    text;
BEGIN
    WHILE m <= m_end LOOP
        part := 'forecast_values_' || to_char(m, 'YYYYMM');
        IF to_regclass(part) IS NULL THEN
            EXECUTE format(
                'CREATE TABLE %I PARTITION OF forecast_values FOR VALUES FROM (%L) TO (%L)',
                part, m::timestamp AT TIME ZONE 'UTC', (m + interval '1 month')::timestamp AT TIME ZONE 'UTC');
            made := made + 1;
        END IF;
        m := (m + interval '1 month')::date;
    END LOOP;
    RETURN made;
END $$;

CREATE TABLE observations (
    station      text NOT NULL REFERENCES stations (icao),
    observed_at  timestamptz NOT NULL,
    t            real,
    rh           real,
    ws           real,
    wd           real,
    precip       real,
    rain         smallint,                          -- 1 = kode cuaca RA/DZ/TS tanpa VC
    raw_wx       text,
    PRIMARY KEY (station, observed_at)
);

-- Skor verifikasi (format panjang, datanya kecil).
CREATE TABLE verification_scores (
    source_id    smallint NOT NULL REFERENCES sources (id),
    location_id  smallint NOT NULL REFERENCES locations (id),
    lead_bucket  smallint NOT NULL,
    var          text NOT NULL,                     -- 't' | 'rain_daily' | 'rain_3h'
    metric       text NOT NULL,                     -- 'mae' | 'bias' | 'csi' | 'brier' | ...
    window_end   date NOT NULL,
    window_days  smallint NOT NULL,
    value        double precision,
    n            integer NOT NULL,
    PRIMARY KEY (source_id, location_id, lead_bucket, var, metric, window_end)
);

-- Parameter blend hasil verifikasi (bobot, koreksi bias per jam, kalibrasi), satu JSON per lokasi per hari.
CREATE TABLE blend_params (
    location_id  smallint NOT NULL REFERENCES locations (id),
    window_end   date NOT NULL,
    window_days  smallint NOT NULL,
    params       jsonb NOT NULL,
    PRIMARY KEY (location_id, window_end)
);

-- Hasil blend. Aturan bucket sama seperti forecast_values, supaya blend bisa diverifikasi juga.
CREATE TABLE blends (
    location_id  smallint NOT NULL REFERENCES locations (id),
    valid_at     timestamptz NOT NULL,
    lead_bucket  smallint NOT NULL,
    issued_at    timestamptz NOT NULL,
    hindcast     boolean NOT NULL DEFAULT false,    -- true = dihitung mundur (walk-forward)
    t            real,
    rh           real,
    precip       real,
    ws           real,
    wd           real,
    tcc          real,
    rain_prob    real,                              -- peluang >= 0,5 mm pada blok 3 jam
    confidence   real,
    t_spread     real,
    n_models     smallint,
    PRIMARY KEY (location_id, valid_at, lead_bucket)
);
CREATE INDEX blends_valid_brin ON blends USING brin (valid_at);

-- Blend harian (peluang hujan >= 1 mm per hari lokal) + hasil sebenarnya bila sudah ada.
CREATE TABLE blend_daily (
    location_id  smallint NOT NULL REFERENCES locations (id),
    day          date NOT NULL,                     -- hari lokal WIB
    lead_bucket  smallint NOT NULL,
    hindcast     boolean NOT NULL DEFAULT false,
    rain_prob    real,
    precip       real,
    t_min        real,
    t_max        real,
    confidence   real,
    detail       jsonb,
    PRIMARY KEY (location_id, day, lead_bucket)
);

CREATE TABLE insights (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    location_id  smallint NOT NULL REFERENCES locations (id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    periode      text NOT NULL,
    ringkasan    text NOT NULL,
    metrik_json  jsonb,
    model_ai     text,                              -- null = kesimpulan otomatis berbasis aturan
    prompt_hash  text
);
CREATE INDEX insights_loc_created ON insights (location_id, created_at DESC);

CREATE TABLE alerts (
    cap_id       text PRIMARY KEY,
    event        text,
    headline     text,
    description  text,
    area         text,
    severity     text,
    urgency      text,
    onset        timestamptz,
    expires      timestamptz,
    polygons     jsonb,
    source_url   text,
    raw          text,
    fetched_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX alerts_expires ON alerts (expires);

-- Status tiap sumber, dipakai untuk blok `health` pada payload.
CREATE TABLE source_status (
    source_key           text PRIMARY KEY,          -- 'bmkg', 'icon_global', 'metar:WARR', ...
    label                text NOT NULL,
    role                 text NOT NULL,             -- 'official' | 'model' | 'observation'
    last_attempt_at      timestamptz,
    last_success_at      timestamptz,
    last_error           text,
    consecutive_failures integer NOT NULL DEFAULT 0
);

-- Payload jadi untuk API. Hanya versi terbaru per (kind, key).
CREATE TABLE payloads (
    kind         text NOT NULL,
    key          text NOT NULL DEFAULT '',
    generated_at timestamptz NOT NULL,
    etag         text NOT NULL,
    body         text NOT NULL,                     -- JSON siap kirim
    PRIMARY KEY (kind, key)
);
