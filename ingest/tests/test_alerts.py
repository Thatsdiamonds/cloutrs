"""Peringatan dini: tidak ada yang hilang diam-diam, dan yang dibatalkan tidak tampil sebagai peringatan aktif."""
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from clout import ingest
from clout.http import FetchError
from clout.pipeline import alerts_data
from clout.sources import bmkg_alerts

NOW = datetime(2026, 12, 22, 14, 0, tzinfo=UTC)
H = timedelta(hours=1)
BASE = "https://www.bmkg.go.id/alerts/nowcast/id/"


def _cap(cap_id: str, msg_type: str = "Alert", refs: str = "", expires: str | None = "2026-12-22T23:00:00+07:00",
         sent: str = "2026-12-22T19:40:00+07:00", info: bool = True) -> str:
    end = f"<expires>{expires}</expires>" if expires else ""
    body = f"<info><event>Hujan Lebat</event><headline>{cap_id}</headline><effective>{sent}</effective>{end}</info>" if info else ""
    ref = f"<references>{refs}</references>" if refs else ""
    return (f'<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>{cap_id}</identifier><sender>x@bmkg.go.id</sender>'
            f"<sent>{sent}</sent><status>Actual</status><msgType>{msg_type}</msgType>{ref}{body}</alert>")


class FakeFetcher:
    def __init__(self, caps: dict[str, str | None]):
        self.caps, self.asked = caps, []

    def get(self, url, params=None, **_):
        if url == bmkg_alerts.FEED_URL:
            items = "".join(f"<item><title>Hujan Lebat di Jawa Timur</title><link>{link}</link></item>" for link in self.caps)
            return f"<rss><channel>{items}</channel></rss>".encode()
        self.asked.append(url)
        if self.caps[url] is None:
            raise FetchError("HTTP 500 dari www.bmkg.go.id", 500)
        if isinstance(self.caps[url], Exception):
            raise self.caps[url]
        return self.caps[url].encode()


class FakeDb:
    """Menyimpan peringatan di memori; rollback membuang yang belum di-commit, seperti Postgres."""

    def __init__(self, known: list[str] = ()):
        self.saved, self.pending, self.status = [], [], None
        cur = SimpleNamespace(execute=lambda *_: None, fetchall=lambda: [(url,) for url in known])
        self.cursor = lambda: nullcontext(cur)

    def commit(self):
        self.saved, self.pending = self.saved + self.pending, []

    def rollback(self):
        self.pending = []

    def save_alerts(self, conn, alerts):
        self.pending += alerts
        return len(alerts)

    def mark_status(self, conn, key, label, role, at, error=None):
        self.status = (key, error)


def _ingest(monkeypatch, db: FakeDb, fetcher: FakeFetcher, now: datetime = NOW) -> dict:
    monkeypatch.setattr(ingest, "store", db)
    return ingest.ingest_alerts(db, fetcher, now)


def test_one_broken_cap_is_reported_while_the_good_ones_are_saved(monkeypatch):
    # Galat jaringan, XML rusak, dan galat yang tidak terduga dari pustaka lain.
    for broken in (None, "<alert><info>", ValueError("tautan cacat")):
        db = FakeDb()
        out = _ingest(monkeypatch, db, FakeFetcher({f"{BASE}1.xml": _cap("i.1"), f"{BASE}2.xml": broken, f"{BASE}3.xml": _cap("i.3")}))
        assert [a.cap_id for a in db.saved] == ["i.1", "i.3"] and out["new"] == 2 and out["ok"] is False
        assert db.status == ("bmkg_alerts", "1 dari 3 peringatan baru belum terbaca")
        assert out["problems"] == {"Peringatan dini BMKG": "1 dari 3 peringatan baru belum terbaca"}


def test_known_items_do_not_use_up_the_per_cycle_limit(monkeypatch):
    links = [f"{BASE}{i}.xml" for i in range(15)]
    db, fetcher = FakeDb(known=links[:12]), FakeFetcher({link: _cap(f"i.{n}") for n, link in enumerate(links)})
    out = _ingest(monkeypatch, db, fetcher)
    assert [a.source_url for a in db.saved] == links[12:] == fetcher.asked
    assert out["ok"] and db.status == ("bmkg_alerts", None)


def test_items_left_for_the_next_cycle_are_not_called_complete(monkeypatch):
    db = FakeDb()
    out = _ingest(monkeypatch, db, FakeFetcher({f"{BASE}{i}.xml": _cap(f"i.{i}") for i in range(14)}))
    assert len(db.saved) == bmkg_alerts.MAX_DETAILS and out["ok"] is False
    assert db.status[1] == "2 dari 14 peringatan baru belum terbaca"


def test_date_at_the_edge_of_the_calendar_does_not_lose_the_alert(monkeypatch):
    db = FakeDb()
    out = _ingest(monkeypatch, db, FakeFetcher({f"{BASE}1.xml": _cap("i.1", sent="0001-01-01T00:00:00+07:00"), f"{BASE}2.xml": _cap("i.2")}))
    assert [a.cap_id for a in db.saved] == ["i.1", "i.2"] and out["ok"]


@pytest.mark.parametrize("broken", [12, 23, 40])
def test_unreadable_files_cannot_block_a_valid_alert_behind_them(monkeypatch, broken):
    links = {f"{BASE}rusak{i}.xml": None for i in range(broken)} | {f"{BASE}baru.xml": _cap("i.baru")}
    db = FakeDb()
    for hour in range(-(-len(links) // bmkg_alerts.MAX_DETAILS)):
        fetcher = FakeFetcher(links)
        assert _ingest(monkeypatch, db, fetcher, NOW + hour * H)["ok"] is False
        assert len(fetcher.asked) == bmkg_alerts.MAX_DETAILS, "batas permintaan per siklus tetap berlaku"
    assert "i.baru" in [a.cap_id for a in db.saved]


def test_failed_feed_marks_the_source(monkeypatch):
    db, fetcher = FakeDb(), FakeFetcher({})
    fetcher.get = lambda *_, **__: (_ for _ in ()).throw(FetchError("HTTP 503", 503))
    out = _ingest(monkeypatch, db, fetcher)
    assert out["ok"] is False and db.status == ("bmkg_alerts", "HTTP 503")


# --------------------------------------------------------------------------- yang ditampilkan

def _shown(*caps: str, now: datetime = NOW, fetched: datetime | None = None) -> list[str]:
    """Jalankan alerts_data atas CAP tersimpan, dengan penyaringan SQL ditiru di sini."""
    rows, found = [], []
    for raw in caps:
        a = bmkg_alerts.parse_cap(raw, BASE)
        at = fetched or now
        rows.append((a.cap_id, a.event, a.headline, a.description, a.severity, a.urgency, a.onset, a.expires, "", a.polygons, a.source_url, raw, at))

    def execute(sql, args):
        found[:] = ([(r[11],) for r in rows if "references>" in r[11]] if sql.startswith("SELECT raw")
                    else [r for r in rows if r[7] is None or r[7] > now])

    cur = SimpleNamespace(execute=execute, fetchall=lambda: list(found))
    return [a["id"] for a in alerts_data(SimpleNamespace(cursor=lambda: nullcontext(cur)), now)["alerts"]]


REF = "x@bmkg.go.id,{},2026-12-22T19:40:00+07:00"


def test_cancel_ends_what_it_references_and_is_never_shown():
    a, b = _cap("i.35.008"), _cap("i.35.009")
    cancel = _cap("i.35.010", "Cancel", REF.format("i.35.008"), sent="2026-12-22T20:30:00+07:00")
    assert _shown(a, b) == ["i.35.008", "i.35.009"]
    assert _shown(a, b, cancel) == ["i.35.009"] == _shown(cancel, a, b), "urutan tersimpan tidak berpengaruh"
    bare = _cap("i.35.010", "Cancel", REF.format("i.35.008"), info=False)
    assert _shown(a, b, bare) == ["i.35.009"], "pembatalan tanpa blok info tetap berlaku"


def test_update_replaces_what_it_references():
    update = _cap("i.35.010", "Update", REF.format("i.35.008"), sent="2026-12-22T20:30:00+07:00")
    assert _shown(_cap("i.35.008"), _cap("i.35.009"), update) == ["i.35.009", "i.35.010"]


def test_update_that_reuses_the_identifier_it_replaces_stays_visible():
    # Baris lama sudah tertimpa karena identifier-nya kunci; yang tersisa hanya pembaruannya.
    assert _shown(_cap("i.35.008", "Update", REF.format("i.35.008"), sent="2026-12-22T20:30:00+07:00")) == ["i.35.008"]
    assert _shown(_cap("i.35.008", "Update", "x@bmkg.go.id,i.35.008,tidak-jelas", sent="2026-12-22T20:30:00+07:00")) == ["i.35.008"]
    # Pesan lain yang merujuk versi lama tidak mengakhiri versi barunya.
    newer = _cap("i.35.008", sent="2026-12-22T20:30:00+07:00")
    assert _shown(newer, _cap("i.35.011", "Update", REF.format("i.35.008"), sent="2026-12-22T20:40:00+07:00")) == ["i.35.008", "i.35.011"]


def test_reference_still_matches_when_the_identifier_hour_differs():
    # Berkas yang sama memberi …15.33.008 saat dibuka pukul 15 UTC dan …16.33.008 satu jam kemudian.
    stored = _cap("2.49.0.1.360.0.2026.12.22.15.33.008")
    other = _cap("2.49.0.1.360.0.2026.12.22.15.35.008")
    cancel = _cap("2.49.0.1.360.0.2026.12.22.16.33.009", "Cancel", REF.format("2.49.0.1.360.0.2026.12.22.16.33.008"))
    assert _shown(stored, other, cancel) == ["2.49.0.1.360.0.2026.12.22.15.35.008"]


def test_alert_without_expiry_has_a_maximum_life():
    raw = _cap("i.35.008", expires=None)            # berlaku mulai 12.40 UTC
    assert _shown(raw) == ["i.35.008"]
    assert _shown(raw, now=datetime(2026, 12, 22, 19, 0, tzinfo=UTC), fetched=NOW) == []


def test_unreadable_stored_cap_is_kept_as_an_ordinary_alert():
    header = bmkg_alerts.read_header("rusak")
    assert header.msg_type == "Alert" and bmkg_alerts.is_active(header, NOW - H, NOW + H, NOW, [], NOW)
