"""HTTP yang tahan gagal: timeout, retry berjeda, jeda minimum per host, dan arsip isi mentah."""
from __future__ import annotations

import gzip
import hashlib
import random
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

import httpx


class FetchError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status

    def short(self) -> str:
        return f"HTTP {self.status}" if self.status else str(self)[:120]


def reason(exc: Exception) -> str:
    """Sebab kegagalan dalam satu baris pendek, untuk status sumber dan log."""
    return exc.short() if isinstance(exc, FetchError) else f"{type(exc).__name__}: {exc}"[:160]


class Fetcher:
    def __init__(self, user_agent: str, min_interval: dict[str, float] | None = None):
        self._client = httpx.Client(
            headers={"User-Agent": user_agent, "Accept": "application/json, text/plain, */*"},
            follow_redirects=True,
            timeout=httpx.Timeout(30.0, connect=10.0),
        )
        self._min_interval = min_interval or {}
        self._last_call: dict[str, float] = {}

    def close(self) -> None:
        self._client.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def _throttle(self, host: str) -> None:
        gap = self._min_interval.get(host, 0.0)
        if gap <= 0:
            return
        wait = self._last_call.get(host, 0.0) + gap - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self._last_call[host] = time.monotonic()

    def get(self, url: str, params=None, *, retries: int = 3, timeout: float | None = None) -> bytes:
        """GET dengan retry untuk galat jaringan, 5xx, dan 429. 4xx lain langsung gagal."""
        host = urlsplit(url).hostname or ""
        last: FetchError | None = None
        for attempt in range(retries + 1):
            self._throttle(host)
            try:
                resp = self._client.get(url, params=params, timeout=timeout)
            except httpx.HTTPError as exc:
                last = FetchError(f"{type(exc).__name__}: {exc}")
            else:
                if resp.status_code == 200:
                    return resp.content
                last = FetchError(f"HTTP {resp.status_code} dari {host}: {resp.text[:160]}", resp.status_code)
                if resp.status_code != 429 and resp.status_code < 500:
                    raise last
                retry_after = resp.headers.get("Retry-After", "")
                if retry_after.isdigit() and attempt < retries:
                    time.sleep(min(int(retry_after), 60))
                    continue
            if attempt < retries:
                time.sleep(min(2.0 * 2**attempt, 30.0) + random.uniform(0, 1.0))
        assert last is not None
        raise last


def content_hash(data: bytes | str) -> str:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha1(data).hexdigest()


def archive_raw(data_dir: Path, provider: str, name: str, content: bytes, at: datetime) -> str:
    """Simpan isi mentah terkompresi (pengganti R2 di laptop). Mengembalikan kunci relatif."""
    at = at.astimezone(UTC)
    key = f"raw/{provider}/{at:%Y/%m/%d}/{at:%H%M%S}_{name}.gz"
    path = data_dir / key
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with gzip.open(tmp, "wb", compresslevel=6) as fh:
        fh.write(content)
    tmp.replace(path)
    return key
