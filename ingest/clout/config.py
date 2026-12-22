"""Pengaturan dari .env dan config/clout.toml."""
from __future__ import annotations

import math
import os
import tomllib
from dataclasses import dataclass, field
from datetime import timedelta, timezone
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WIB = timezone(timedelta(hours=7), "WIB")
TZ_NAME = "Asia/Jakarta"
UTC_OFFSET_S = 7 * 3600

# Ambang kejadian hujan: definisi kejadian yang dipakai verifikasi dan blend
RAIN_DAILY_MM = 1.0
RAIN_3H_MM = 0.5
MAX_LEAD_H = 72


def _load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


@dataclass(frozen=True)
class Station:
    icao: str
    name: str
    lat: float
    lon: float
    elevation_m: float | None = None    # hanya untuk keterangan perbandingan tekanan
    short: str | None = None    # nama pendek untuk label deret; bawaan = bagian pertama `name`
    active: bool = True         # false = stasiun tidak lagi melapor; tidak dihitung untuk jangkauan observasi

    @property
    def short_name(self) -> str:
        return self.short or self.name.split(",")[0].split(" (")[0]

    @property
    def status_label(self) -> str:
        """Nama di daftar status sumber data: 'Stasiun Juanda (WARR)'."""
        return f"Stasiun {self.short_name} ({self.icao})"


@dataclass(frozen=True)
class Location:
    code: str
    name: str
    region: str
    lat: float
    lon: float
    adm4: str | None = None
    station: str | None = None
    weights_from: str | None = None


@dataclass(frozen=True)
class Source:
    code: str
    provider: str
    label: str
    role: str
    tier: str = "core"
    resolution_km: float | None = None
    meta_dir: str | None = None
    # Hanya untuk model: umur prakiraan (jam) mulai ditandai tertinggal, lalu mulai dikeluarkan dari gabungan.
    stale_after_h: float = 24.0
    drop_after_h: float = 48.0


@dataclass(frozen=True)
class Settings:
    database_url: str
    data_dir: Path
    user_agent: str
    api_host: str
    api_port: int
    cors_origins: tuple[str, ...]
    ai_base_url: str
    ai_api_key: str
    ai_model: str
    default_location: str
    bbox: tuple[float, float, float, float]
    coverage_radius_km: float
    observed_radius_km: float
    derived_radius_km: float
    bmkg_url_template: str
    bmkg_min_interval_s: float
    stations: tuple[Station, ...] = field(default_factory=tuple)
    locations: tuple[Location, ...] = field(default_factory=tuple)
    sources: tuple[Source, ...] = field(default_factory=tuple)

    @property
    def models(self) -> tuple[Source, ...]:
        return tuple(s for s in self.sources if s.role == "model")

    def station(self, icao: str) -> Station:
        return next(s for s in self.stations if s.icao == icao)

    def location(self, code: str) -> Location:
        return next(loc for loc in self.locations if loc.code == code)

    def source(self, code: str) -> Source:
        return next(s for s in self.sources if s.code == code)


@lru_cache(maxsize=1)
def settings() -> Settings:
    _load_dotenv(ROOT / ".env")
    cfg = tomllib.loads((ROOT / "config" / "clout.toml").read_text(encoding="utf-8"))
    data_dir = Path(os.environ.get("CLOUT_DATA_DIR", "./data"))
    if not data_dir.is_absolute():
        data_dir = ROOT / data_dir
    return Settings(
        database_url=os.environ.get("DATABASE_URL", "postgresql://clout:clout@127.0.0.1:54329/clout"),
        data_dir=data_dir,
        user_agent=os.environ.get("CLOUT_USER_AGENT", "Clout/0.1"),
        api_host=os.environ.get("CLOUT_API_HOST", "127.0.0.1"),
        api_port=int(os.environ.get("CLOUT_API_PORT", "8787")),
        cors_origins=tuple(o.strip() for o in os.environ.get("CLOUT_CORS_ORIGINS", "").split(",") if o.strip()),
        ai_base_url=os.environ.get("AI_BASE_URL", "").rstrip("/"),
        ai_api_key=os.environ.get("AI_API_KEY", ""),
        ai_model=os.environ.get("AI_MODEL", ""),
        default_location=cfg["default_location"],
        bbox=tuple(cfg["bbox"]),
        coverage_radius_km=float(cfg.get("map", {}).get("coverage_radius_km", 25)),
        observed_radius_km=float(cfg.get("map", {}).get("observed_radius_km", 25)),
        derived_radius_km=float(cfg.get("map", {}).get("derived_radius_km", 100)),
        bmkg_url_template=cfg["bmkg"]["url_template"],
        bmkg_min_interval_s=float(cfg["bmkg"].get("min_interval_s", 1.2)),
        stations=tuple(Station(**s) for s in cfg["stations"]),
        locations=tuple(Location(**loc) for loc in cfg["locations"]),
        sources=tuple(Source(**{**cfg.get("model_age", {}), **s}) for s in cfg["sources"]),
    )


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(a))
