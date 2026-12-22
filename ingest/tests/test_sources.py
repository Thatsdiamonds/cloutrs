"""Parser sumber harus menghasilkan rekaman kanonik dan tahan terhadap isi yang rusak."""
import json
from datetime import UTC, datetime

import pytest
from clout.http import FetchError
from clout.records import bounded, num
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
