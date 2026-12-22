"""API hanya menyajikan payload jadi: DB dulu, lalu berkas di disk bila DB mati."""
import importlib.util
import json
import sys
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client(monkeypatch, tmp_path):
    """API yang membaca payload dari folder sementara, dengan DB yang selalu gagal."""
    spec = importlib.util.spec_from_file_location("clout_api_disk", Path(__file__).resolve().parents[2] / "api" / "app.py")
    api = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, api)
    spec.loader.exec_module(api)
    monkeypatch.setattr(api, "cfg", replace(api.cfg, data_dir=tmp_path))
    monkeypatch.setattr(api.store, "_db", lambda: (_ for _ in ()).throw(RuntimeError("DB mati")))

    def write(kind: str, key: str, data: dict) -> None:
        path = api.payload_path(tmp_path, kind, key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"kind": kind, "key": key, "generated_at": 1, "data": data}), encoding="utf-8")

    write("locations", "", {"default_location_id": "keputih", "locations": [{"id": "keputih"}, {"id": "pati"}]})
    write("analysis", "keputih", {"location_id": "keputih"})
    return TestClient(api.app)


def test_analysis_is_served_from_disk(client):
    for url in ("/v1/analysis?loc=keputih", "/v1/analysis"):
        res = client.get(url)
        assert res.status_code == 200 and res.json()["data"] == {"location_id": "keputih"} and res.headers["X-Clout-Served-From"] == "disk"
    assert client.get("/v1/analysis", headers={"If-None-Match": res.headers["ETag"]}).status_code == 304


def test_analysis_that_was_never_built_or_does_not_exist(client):
    missing, unknown = client.get("/v1/analysis?loc=pati"), client.get("/v1/analysis?loc=entah")
    assert (missing.status_code, missing.json()["error"]["code"]) == (503, "not_ready")
    assert (unknown.status_code, unknown.json()["error"]["code"]) == (404, "not_found")
