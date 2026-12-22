"""Kode keluar siklus sekali jalan: kegagalan total terlihat oleh penjadwal, kegagalan sebagian hanya dicatat."""
from contextlib import nullcontext
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from clout import cli, ingest, pipeline

GOOD_STEP = {"ok": True, "problems": {}}
GOOD_MODELS = {"ok": True, "usable": ["a", "b"], "problems": {}}
GOOD_BUILD = {"payloads": 57, "forecasts": 9, "errors": {}}


def _ingested(models: dict = GOOD_MODELS, **steps) -> dict:
    return {"models": models, "bmkg": GOOD_STEP, "alerts": GOOD_STEP, "metar": GOOD_STEP, **steps}


@pytest.fixture
def run(monkeypatch, capsys):
    """Jalankan `clout <perintah>` dengan ingest dan build tiruan."""
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.setattr(cli, "settings", lambda: None)
    monkeypatch.setattr(cli, "connect", lambda cfg: nullcontext(SimpleNamespace(rollback=lambda: None)))

    def go(ingested=None, built=None, argv=("run",)):
        def fake(result):
            def call(*_args, **_kwargs):
                if isinstance(result, Exception):
                    raise result
                return result
            return call

        monkeypatch.setattr(ingest, "run_ingest", fake(ingested or _ingested()))
        monkeypatch.setattr(pipeline, "build", fake(built or GOOD_BUILD))
        code = cli.main(list(argv))
        return code, [line for line in capsys.readouterr().out.splitlines() if line.startswith(("GAGAL", "PERINGATAN", "::"))]

    return go


def test_healthy_cycle_is_silent_and_returns_zero(run):
    assert run() == (0, [])


def test_all_models_failed_returns_one(run):
    down = {"ok": False, "usable": [], "error": "HTTP 503", "problems": {"ICON": "HTTP 503", "GFS": "HTTP 503"}}
    expected = (1, ["PERINGATAN ICON: HTTP 503", "PERINGATAN GFS: HTTP 503", "GAGAL tidak satu pun model cuaca berhasil diambil"])
    assert run(_ingested(down)) == expected
    assert run(_ingested(down), argv=("ingest",)) == expected


def test_one_failed_source_is_one_line_and_returns_zero(run, monkeypatch):
    part = _ingested(bmkg={"ok": False, "problems": {"BMKG": "2 dari 9 lokasi gagal, 50% sisa"}})
    assert run(part) == (0, ["PERINGATAN BMKG: 2 dari 9 lokasi gagal, 50% sisa"])
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    assert run(part) == (0, ["::warning::BMKG: 2 dari 9 lokasi gagal, 50%25 sisa"])


def test_no_forecast_payload_returns_one_even_if_global_payloads_were_written(run):
    broken = {"payloads": 2, "forecasts": 0, "errors": {"lokasi:pati": "ValueError: a\nb"}}
    expected = (1, ["PERINGATAN lokasi:pati: ValueError: a b", "GAGAL tidak ada payload prakiraan yang terbentuk"])
    assert run(built=broken) == expected
    assert run(built=broken, argv=("build",)) == expected
    assert run(built={**GOOD_BUILD, "forecasts": 8, "errors": {"lokasi:pati": "x"}})[0] == 0


def test_crashed_ingest_still_builds_but_returns_one(run):
    code, lines = run(RuntimeError("koneksi putus"))
    assert code == 1 and lines == ["GAGAL pengambilan data berhenti: RuntimeError: koneksi putus"]


def test_crashed_cycle_returns_one(run):
    code, lines = run(built=RuntimeError("DB hilang"))
    assert code == 1 and lines == ["GAGAL siklus berhenti: RuntimeError: DB hilang"]


def test_loop_keeps_running_after_a_failed_cycle(run, monkeypatch, caplog):
    class Enough(Exception):
        pass

    rounds = []

    def sleep(_seconds):
        rounds.append(datetime.now(UTC))
        if len(rounds) == 2:
            raise Enough

    monkeypatch.setattr(cli.time, "sleep", sleep)
    with caplog.at_level("INFO", logger="clout"), pytest.raises(Enough):
        run(built={**GOOD_BUILD, "forecasts": 0}, argv=("run", "--loop"))
    assert len(rounds) == 2 and sum(r.levelname == "ERROR" and "siklus GAGAL" in r.message for r in caplog.records) == 2
