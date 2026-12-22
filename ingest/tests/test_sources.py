"""Parser sumber harus menghasilkan rekaman kanonik dan tahan terhadap isi yang rusak."""
import json
import re
from contextlib import nullcontext
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from clout import db, store
from clout.db import MIGRATIONS_DIR
from clout.http import FetchError
from clout.records import FcPoint, bounded, num
from clout.sources import bmkg, bmkg_alerts, metar, openmeteo

NOW = datetime(2026, 12, 22, 8, 0, tzinfo=UTC)


def test_num_and_bounded_reject_garbage():
    assert num("M") is None and num(None) is None and num(float("nan")) is None and num(True) is None
    assert num("28.5") == 28.5
    assert bounded(999, -20, 55) is None and bounded(-1, 0, 100) is None and bounded("30", -20, 55) == 30.0


@pytest.mark.parametrize("wx,expected", [
    ("+TSRA", 1), ("-RA", 1), ("DZ", 1), ("-DZ BR", 1), ("-SHRA", 1), ("VCTS -RA", 1), ("-TS RA", 1),
    ("TS", 0), ("-TS", 0), ("TS HZ", 0), ("VCTS", 0), ("VCSH", 0), ("VCSHRA", 0), ("RERA", 0), ("RETSRA", 0),
    ("BR", 0), ("HZ", 0), ("", 0), (None, 0), ("M", 0),
])
def test_metar_rain_codes(wx, expected):
    assert metar.is_rain(wx) == expected


def test_metar_csv_units_and_bad_rows():
    text = (
        "station,valid,tmpf,relh,sknt,drct,p01i,wxcodes\n"
        "WARR,2026-12-22 08:00,86.00,79.0,10.00,270.00,0.10,+TSRA\n"
        "WARR,bukan-tanggal,86.00,79.0,10.00,270.00,0.00,M\n"
        "WARR,2026-12-22 08:30,M,M,M,M,M,M\n"
        "WARR,2026-12-22 09:00,9999,150,M,400,M,VCTS\n"
        "WARR,2026-12-22 09:30,86.00,79.0,10.00,270.00,0.00,TS\n"
    )
    obs = metar.parse_csv(text)
    assert len(obs) == 4
    assert obs[3].rain == 0 and obs[3].raw_wx == "TS", "guntur tanpa hujan bukan hujan, tetapi kode mentahnya tetap disimpan"
    first = obs[0]
    assert first.t == pytest.approx(30.0) and first.ws == pytest.approx(18.52) and first.precip == pytest.approx(2.54)
    assert first.rain == 1 and first.raw_wx == "+TSRA"
    assert obs[1].t is None and obs[1].rain == 0 and obs[1].raw_wx is None
    assert obs[2].t is None and obs[2].rh is None and obs[2].wd is None and obs[2].rain == 0


@pytest.mark.parametrize("body", ["Too many requests", "<html>502</html>", ""])
def test_metar_non_csv_is_an_error(body):
    with pytest.raises(FetchError):
        metar.parse_csv(body)


def _bmkg_payload():
    entry = {"t": 28, "tcc": 97, "weather": 61, "weather_desc": "Hujan Ringan", "wd_deg": 297, "ws": 19.2, "hu": 91,
             "analysis_date": "2026-12-22T00:00:00", "utc_datetime": "2026-12-22 09:00:00", "local_datetime": "2026-12-22 16:00:00"}
    later = {**entry, "weather": 3, "weather_desc": "Berawan", "utc_datetime": "2026-12-22 12:00:00", "t": None}
    broken = {**entry, "utc_datetime": "kapan-kapan"}
    thunder = {**entry, "weather": 17, "weather_desc": "Petir", "utc_datetime": "2026-12-22 15:00:00"}
    return {"lokasi": {"adm4": "35.78.09.1001"}, "data": [{"lokasi": {}, "cuaca": [[entry, later, broken], [thunder]]}]}


def test_bmkg_parse_normalises_and_skips_bad_entries():
    run = bmkg.parse(_bmkg_payload(), "keputih", NOW)
    assert run.source == "bmkg" and run.issued_at == datetime(2026, 12, 22, tzinfo=UTC) and not run.issued_est
    assert [p.valid_at.hour for p in run.points] == [9, 12, 15]
    assert [p.rain for p in run.points] == [1, 0, 1]
    assert run.points[0].t == 28.0 and run.points[0].rh == 91.0 and run.points[0].wx == "Hujan Ringan"
    assert run.points[1].t is None and run.points[0].precip is None


@pytest.mark.parametrize("payload", [{}, {"data": []}, {"data": [{"cuaca": []}]}, {"data": "rusak"}])
def test_bmkg_empty_or_malformed_raises(payload):
    with pytest.raises(FetchError):
        bmkg.parse(payload, "keputih", NOW)


def test_bmkg_content_hash_is_stable():
    a, b = bmkg.parse(_bmkg_payload(), "keputih", NOW), bmkg.parse(json.loads(json.dumps(_bmkg_payload())), "keputih", NOW)
    assert a.content_hash == b.content_hash


def test_openmeteo_series_lookup_handles_single_and_multi_model():
    hourly = {"temperature_2m_icon_global": [1, 2], "temperature_2m": [3, 4]}
    assert openmeteo._series(hourly, "temperature_2m", "icon_global", False) == [1, 2]
    assert openmeteo._series(hourly, "temperature_2m", "gfs_global", True) == [3, 4]
    assert openmeteo._series(hourly, "temperature_2m", "gfs_global", False) == []


def test_openmeteo_error_body_raises():
    with pytest.raises(FetchError):
        openmeteo._as_list({"error": True, "reason": "Minutely API request limit exceeded"})
    with pytest.raises(FetchError):
        openmeteo._as_list("teks")


def test_openmeteo_estimated_issue_time_is_on_a_six_hour_cycle():
    issued = openmeteo.estimate_issued(datetime(2026, 12, 22, 8, 40, tzinfo=UTC))
    assert issued == datetime(2026, 12, 22, 0, tzinfo=UTC)
    assert openmeteo.estimate_issued(datetime(2026, 12, 22, 3, 0, tzinfo=UTC)) == datetime(2026, 12, 21, 18, tzinfo=UTC)


CAP = """<?xml version="1.0" ?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>2.49.0.1.360.0.2026.12.22.08.35.003</identifier>
  <info>
    <event>Hujan Lebat dan Petir</event><urgency>Immediate</urgency><severity>Moderate</severity>
    <effective>2026-12-22T15:00:00+07:00</effective><expires>2026-12-22T18:00:00+07:00</expires>
    <headline>Hujan Lebat disertai Petir di Jawa Timur</headline><description>Hujan lebat.</description>
    <area><areaDesc>Jawa Timur</areaDesc>
      <polygon>-7.1,112.6 -7.1,112.9 -7.4,112.9 -7.4,112.6 -7.1,112.6</polygon>
      <polygon>rusak</polygon>
    </area>
  </info>
</alert>"""


def test_cap_parse_converts_polygon_to_lon_lat():
    alert = bmkg_alerts.parse_cap(CAP, "https://contoh/x.xml")
    assert alert.cap_id.endswith(".003") and alert.severity == "Moderate" and alert.areas == ["Jawa Timur"]
    assert alert.onset == datetime(2026, 12, 22, 8, tzinfo=UTC) and alert.expires == datetime(2026, 12, 22, 11, tzinfo=UTC)
    assert len(alert.polygons) == 1 and alert.polygons[0][0] == [112.6, -7.1]


def test_cap_rejects_doctype_and_broken_xml():
    with pytest.raises(FetchError):
        bmkg_alerts.parse_cap('<!DOCTYPE lol [<!ENTITY a "b">]><alert/>')
    with pytest.raises(FetchError):
        bmkg_alerts.parse_cap("<alert><info>")
    with pytest.raises(FetchError):
        bmkg_alerts.parse_cap("<alert xmlns='urn:oasis:names:tc:emergency:cap:1.2'/>")


def test_feed_filters_to_covered_provinces():
    feed = """<rss><channel>
      <item><title>Hujan Lebat di Bali</title><link>https://www.bmkg.go.id/a.xml</link></item>
      <item><title>Hujan Lebat di Jawa Timur</title><link>https://www.bmkg.go.id/b.xml</link></item>
      <item><title>Hujan Lebat di DI Yogyakarta</title><link>https://www.bmkg.go.id/c.xml</link></item>
      <item><title>Hujan Lebat di Jawa Tengah</title><link>javascript:alert(1)</link></item>
    </channel></rss>"""
    assert [link[-5:] for _, link in bmkg_alerts.parse_feed(feed)] == ["b.xml", "c.xml"]


# --------------------------------------------------------------------------- variabel tambahan

def test_metar_pressure_returns_the_reported_whole_hpa():
    # 29.80 inHg × 33,86389 = 1009,14; 29.83 → 1010,16; 29.68 → 1005,08
    assert [metar.qnh_hpa(x) for x in ("29.80", "29.83", "29.68")] == [1009.0, 1010.0, 1005.0]
    assert metar.qnh_hpa("M") is None and metar.qnh_hpa(None) is None and metar.qnh_hpa("2.98") is None
    for q in range(990, 1030):
        assert metar.qnh_hpa(f"{q / metar.HPA_PER_INHG:.2f}") == q, "dua desimal inHg cukup untuk mengembalikan hPa bulat"


def test_metar_visibility_returns_the_reported_step_and_is_capped():
    # 3.11 mil × 1609,344 = 5005 m; 0.31 → 499 m; 2.42 → 3895 m; 6.21 → 9994 m (tertulis 9999 = 10 km atau lebih)
    assert [metar.visibility_m(x) for x in ("3.11", "0.31", "2.42", "4.97", "6.21")] == [5000.0, 500.0, 3900.0, 8000.0, 10000.0]
    assert metar.visibility_m("9.00") == 10000.0 and metar.visibility_m("0.00") == 0.0
    assert metar.visibility_m("M") is None and metar.visibility_m("") is None
    for m in [*range(50, 800, 50), *range(800, 5000, 100), *range(5000, 10_000, 1000)]:
        assert metar.visibility_m(f"{m / metar.M_PER_MILE:.2f}") == m


@pytest.mark.parametrize("row,expected", [
    ({"skyc1": "FEW", "skyl1": "1800.00", "skyc2": "BKN", "skyl2": "8000.00", "skyc3": "M", "skyl3": "M"}, "FEW018 BKN080"),
    ({"skyc1": "SCT", "skyl1": "M"}, "SCT///"),
    ({"skyc1": "VV", "skyl1": "200.00"}, "VV002"),
    ({"skyc1": "NSC", "skyl1": "M"}, "NSC"),
    ({"skyc1": "NCD", "skyl1": "M"}, "NCD"),
    ({"skyc1": "M", "skyl1": "M", "metar": "WADY 250000Z 23004KT CAVOK 28/26 Q1012"}, "CAVOK"),
    ({"skyc1": "M", "skyl1": "M", "metar": "WADY 250000Z 23004KT 8000 28/26 Q1012"}, None),
    ({"skyc1": "", "skyl1": ""}, None), ({}, None),
])
def test_metar_cloud_groups(row, expected):
    assert metar.sky_text(row) == expected


def test_metar_without_a_gust_group_is_not_zero_gust():
    head = "station,valid,tmpf,gust,alti,vsby,skyc1,skyl1\n"
    obs = metar.parse_csv(head + "WARR,2026-12-19 07:00,78.80,32.00,29.77,0.25,FEW,1800.00\nWARR,2026-12-19 07:30,78.80,M,M,M,M,M\n")
    assert obs[0].gust == pytest.approx(59.264) and (obs[0].qnh, obs[0].vis, obs[0].sky) == (1008.0, 400.0, "FEW018")
    assert (obs[1].gust, obs[1].qnh, obs[1].vis, obs[1].sky) == (None, None, None, None)
    old = metar.parse_csv("station,valid,tmpf\nWARR,2026-12-19 07:00,78.80\n")[0]
    assert old.t == pytest.approx(26.0) and (old.gust, old.qnh, old.vis, old.sky) == (None, None, None, None)


class _Replies:
    """Pengganti Fetcher: jawaban tetap, parameter permintaannya dicatat."""
    def __init__(self, body: dict):
        self.body, self.params = body, None

    def get(self, url, params=None, **_):
        if "meta.json" in url:
            raise FetchError("tidak ada meta")
        self.params = params
        return json.dumps(self.body).encode()


def _setting(tmp_path):
    from clout.config import Location, Source
    loc = Location("x", "X", "", -7.0, 112.0)
    return loc, [Source("a", "open-meteo", "A", "model"), Source("b", "open-meteo", "B", "model")], tmp_path


def test_openmeteo_model_without_a_variable_stays_empty(tmp_path):
    loc, models, data_dir = _setting(tmp_path)
    hourly = {"time": ["2026-12-22T09:00"], "temperature_2m_a": [28.0], "temperature_2m_b": [27.0], "pressure_msl_a": [1009.4], "pressure_msl_b": [2.0],
              "wind_gusts_10m_a": [31.3], "wind_gusts_10m_b": [None], "cape_a": [0.0], "visibility_a": [24140.0], "cloud_cover_low_a": [45]}
    runs, errors = openmeteo.fetch_forecast(_Replies({"hourly": hourly}), [loc], models, data_dir, NOW)
    a, b = (r.points[0] for r in runs)
    assert not errors and (a.pmsl, a.gust, a.cape, a.vis, a.lcc, a.mcc) == (1009.4, 31.3, 0.0, 24140.0, 45.0, None)
    assert (b.t, b.pmsl, b.gust, b.cape, b.vis, b.lcc) == (27.0, None, None, None, None, None), "2 hPa bukan tekanan yang mungkin"


def test_previous_runs_extra_only_asks_for_the_new_variables(tmp_path):
    loc, models, data_dir = _setting(tmp_path)
    hourly = {"time": ["2026-12-20T00:00", "2026-12-20T01:00"], "pressure_msl_previous_day1_a": [1009.0, None], "cape_previous_day1_a": [120.0, None]}
    replies = _Replies({"hourly": hourly})
    out = openmeteo.fetch_previous_runs(replies, loc, models, NOW.date(), NOW.date(), data_dir, NOW, extra_only=True)
    assert "temperature_2m" not in replies.params["hourly"] and "wind_gusts_10m_previous_day2" in replies.params["hourly"]
    assert [(s.source, s.lead_bucket, len(s.points)) for s in out] == [("a", 1, 1)]
    assert (out[0].points[0].pmsl, out[0].points[0].cape, out[0].points[0].vis, out[0].points[0].t) == (1009.0, 120.0, None, None)
    assert openmeteo.fetch_previous_runs(replies, loc, models, NOW.date(), NOW.date(), data_dir, NOW) == [], "jam tanpa suhu dan hujan tidak dibuat"


def test_unchanged_run_is_recognised_when_the_stored_row_has_no_extra_values():
    points = [FcPoint(NOW, t=28.0, rh=80.0, precip=0.0, ws=5.0, wd=90.0, tcc=50.0, pmsl=1009.0)]
    assert openmeteo.same_values(points, {NOW: (28.0, 80.0, 0.0, 5.0, 90.0, 50.0)})
    assert openmeteo._digest(points) != openmeteo._digest([FcPoint(NOW, t=28.0, rh=80.0, precip=0.0, ws=5.0, wd=90.0, tcc=50.0)]), (
        "isi tambahan harus membuat run disimpan ulang")


def test_new_columns_follow_the_canonical_fields():
    p = FcPoint(NOW, t=28.0, rain=1, wx="x", pmsl=1009.4, lcc=44.6, hcc=0.0)
    row = dict(zip(store._FV_FIELDS, store._fv_values(p), strict=True))
    assert (row["t"], row["pmsl"], row["lcc"], row["mcc"], row["hcc"], row["gust"]) == (28.0, 1009.4, 45, None, 0, None)


def test_every_migration_only_adds_nullable_columns_after_the_first():
    first, *later = sorted(MIGRATIONS_DIR.glob("*.sql"))
    assert first.name == "0001_init.sql" and later
    for path in later:
        sql = re.sub(r"--.*", "", path.read_text(encoding="utf-8")).upper()
        assert not re.search(r"\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME|NOT NULL|DEFAULT|ALTER COLUMN)\b", sql), path.name
        assert sql.count("ADD COLUMN") == sql.count("ADD COLUMN IF NOT EXISTS") > 0, "aman dijalankan ulang"


def test_migrate_runs_each_file_once(tmp_path, monkeypatch):
    (tmp_path / "0001_a.sql").write_text("A")
    (tmp_path / "0002_b.sql").write_text("B")
    monkeypatch.setattr(db, "MIGRATIONS_DIR", tmp_path)
    done, ran = {"0001_a.sql"}, []

    class Cursor:
        def execute(self, sql, args=()):
            if args:
                done.add(args[0])
            elif sql in ("A", "B"):
                ran.append(sql)

        def fetchall(self):
            return [(name,) for name in done]

    conn = SimpleNamespace(cursor=lambda: nullcontext(Cursor()), commit=lambda: None)
    assert db.migrate(conn) == ["0002_b.sql"] and db.migrate(conn) == [] and ran == ["B"]
