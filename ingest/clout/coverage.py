"""Jangkauan observasi: seberapa jauh tiap lokasi dari stasiun aktif, dan dari mana parameter blend-nya berasal.

Tiga tingkat, ditentukan hanya dari jarak ke stasiun aktif terdekat:

- ``observed``: stasiun mewakili lokasi. Prakiraan lokasi diverifikasi terhadap stasiun itu.
- ``derived``: tidak ada observasi di lokasi. Bobot dan kalibrasi dipinjam dari lokasi teramati milik stasiun
  terdekat; koreksi bias tidak ikut karena bias suhu bersifat setempat.
- ``none``: stasiun terdekat terlalu jauh. Tidak ada yang dipinjam dan tidak ada yang bisa diverifikasi.

Isian ``station`` dan ``weights_from`` di konfigurasi hanya petunjuk: jarak selalu menang.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from clout.config import Location, Settings, Station, distance_km

OBSERVED, DERIVED, NONE = "observed", "derived", "none"


@dataclass(frozen=True)
class Plan:
    coverage: str                   # OBSERVED | DERIVED | NONE
    nearest: Station | None         # stasiun aktif terdekat
    distance_km: float | None
    station: str | None             # ICAO pembanding untuk memverifikasi prakiraan lokasi ini sendiri
    donor: str | None               # lokasi yang verifikasinya menjadi sumber parameter; lokasi ini sendiri bila `station` terisi

    @property
    def weights_from(self) -> str | None:
        """Lokasi lain yang parameternya dipinjam (None bila teramati, tanpa verifikasi, atau memakai stasiun sendiri)."""
        return self.donor if self.coverage == DERIVED and self.station is None else None


@dataclass(frozen=True)
class Resolved:
    stations: tuple[Station, ...]   # stasiun aktif yang benar-benar dipakai sebagai pembanding
    plans: dict[str, Plan]          # kode lokasi → rencana


def classify(distance: float | None, observed_km: float, derived_km: float) -> str:
    if distance is None:
        return NONE
    return OBSERVED if distance <= observed_km else DERIVED if distance <= derived_km else NONE


def _distance(loc: Location, station: Station) -> float:
    return distance_km(loc.lat, loc.lon, station.lat, station.lon)


def resolve(locations: Sequence[Location], stations: Sequence[Station], observed_km: float, derived_km: float) -> Resolved:
    """Tentukan tingkat jangkauan, stasiun pembanding, dan sumber parameter untuk tiap lokasi.

    Stasiun hanya dihitung bila ada lokasi yang bisa diverifikasi terhadapnya: lokasi dalam radius teramati, atau
    (bila tidak ada) lokasi lebih jauh yang menunjuk stasiun itu lewat ``station``. Yang terakhir memverifikasi
    prakiraannya sendiri terhadap stasiun jauh itu, tetapi tetap berstatus ``derived`` dan tanpa koreksi bias.
    Stasiun tanpa lokasi pembanding dibuang lalu jarak dihitung ulang, supaya tidak ada area "diturunkan" yang
    sebenarnya tidak punya sumber.
    """
    pool = [s for s in stations if s.active]
    while True:
        near: dict[str, tuple[Station, float] | None] = {}
        for loc in locations:
            near[loc.code] = min(((s, _distance(loc, s)) for s in pool), key=lambda pair: pair[1], default=None)
        tier = {code: classify(hit[1] if hit else None, observed_km, derived_km) for code, hit in near.items()}

        refs: dict[str, list[tuple[float, str]]] = {s.icao: [] for s in pool}
        for loc in locations:
            if tier[loc.code] == OBSERVED:
                station, dist = near[loc.code]
                refs[station.icao].append((dist, loc.code))
        own: set[str] = set()       # lokasi 'derived' yang memverifikasi dirinya terhadap stasiun yang ditunjuknya
        for loc in locations:
            if tier[loc.code] != DERIVED:
                continue
            station, dist = near[loc.code]
            if loc.station == station.icao and not any(code not in own for _, code in refs[station.icao]):
                refs[station.icao].append((dist, loc.code))
                own.add(loc.code)

        kept = [s for s in pool if refs[s.icao]]
        if len(kept) == len(pool):
            break
        pool = kept

    plans: dict[str, Plan] = {}
    for loc in locations:
        hit = near[loc.code]
        if hit is None:
            plans[loc.code] = Plan(NONE, None, None, None, None)
            continue
        station, dist = hit
        if tier[loc.code] == OBSERVED or loc.code in own:
            plans[loc.code] = Plan(tier[loc.code], station, dist, station.icao, loc.code)
        elif tier[loc.code] == DERIVED:
            candidates = refs[station.icao]
            codes = {code for _, code in candidates}
            donor = loc.weights_from if loc.weights_from in codes else min(candidates)[1]
            plans[loc.code] = Plan(DERIVED, station, dist, None, donor)
        else:
            plans[loc.code] = Plan(NONE, station, dist, None, None)
    return Resolved(tuple(pool), plans)


def resolve_settings(settings: Settings) -> Resolved:
    return resolve(settings.locations, settings.stations, settings.observed_radius_km, settings.derived_radius_km)
