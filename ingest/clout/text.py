"""Format angka, waktu, dan frasa Bahasa Indonesia untuk teks yang dibangun server.

Semua teks payload lewat sini supaya penulisannya seragam dengan tampilan klien (id-ID): koma desimal,
pembulatan setengah ke atas, jam bertitik (18.00), dan tanggal pendek (Sel, 22 Des).
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal

from clout.config import WIB

DAY_NAMES = ("Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu")
DAY_SHORT = ("Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min")
MONTHS = ("Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des")
COMPASS = ("U", "TL", "T", "TG", "S", "BD", "B", "BL")     # utara, timur laut, timur, tenggara, selatan, barat daya, barat, barat laut

# Batas bawah tiap frasa peluang hujan HARIAN, dalam persen yang sudah dibulatkan (angka yang juga tampil di kalimat).
# Hanya tiga kelompok, karena hanya tiga yang terbukti berbeda di luar sampel (4 stasiun, lead 1–2 hari, 500 kasus):
# hujan tercatat pada 80% kasus berpeluang ≥ 60%, 44% kasus berpeluang 20–59%, dan 14% kasus berpeluang < 20%.
# Peluang ≥ 95% pun tidak diikuti hujan lebih sering daripada 60–94%, jadi tidak ada frasa "hampir pasti".
# `python -m clout backtest` menghitung ulang angka-angka ini.
RAIN_PHRASES = (
    (60, "kemungkinan besar hujan"),
    (20, "bisa hujan, bisa tidak"),
    (0, "kemungkinan besar tidak hujan"),
)


def half_up(value: float, digits: int = 0) -> Decimal:
    """Bulatkan setengah ke atas dari nilai biner persisnya, sama seperti pemformat angka di peramban."""
    return Decimal(float(value)).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)


def num(value: float, digits: int = 0) -> str:
    """Angka dengan koma desimal: num(0.834, 2) → '0,83'."""
    out = half_up(value, digits)
    if out == 0:
        out = abs(out)          # hindari '-0'
    return f"{out:.{digits}f}".replace(".", ",")


def signed(value: float, digits: int = 0) -> str:
    """Selisih dengan tanda eksplisit: signed(0.0071, 3) → '+0,007'."""
    out = num(value, digits)
    return out if out.startswith("-") else f"+{out}"


def percent(p: float) -> str:
    return f"{int(half_up(p * 100))}%"


def rain_phrase(p: float, single_block: bool = False) -> str:
    """Frasa peluang hujan harian.

    `single_block`: rentangnya tinggal satu blok 3 jam. Peluang setinggi apa pun pada rentang sependek itu di luar
    sampel hanya diikuti hujan pada sekitar sepertiga kasus, jadi frasanya paling jauh "bisa hujan, bisa tidak".
    """
    pc = int(half_up(p * 100))
    if single_block:
        pc = min(pc, 50)
    return next(phrase for floor, phrase in RAIN_PHRASES if pc >= floor)


def temp_range(tmin: float, tmax: float) -> str:
    """Rentang suhu dari nilai satu desimal yang juga dikirim di payload, supaya teks dan kolom angka selalu sama."""
    low, high = num(round(tmin, 1)), num(round(tmax, 1))
    return f"{low} °C" if low == high else f"{low}–{high} °C"


def clock(ts: int) -> str:
    return f"{datetime.fromtimestamp(ts, WIB):%H.%M}"


def clock_range(start: int, end: int) -> str:
    """Rentang jam dalam satu hari; akhir tepat tengah malam ditulis 24.00, sama dengan tampilan klien."""
    until = clock(end)
    return f"{clock(start)}–{'24.00' if until == '00.00' and end > start else until} WIB"


def short_date(day: date) -> str:
    return f"{DAY_SHORT[day.weekday()]}, {day.day} {MONTHS[day.month - 1]}"


def long_date(day: date) -> str:
    return f"{day.day} {MONTHS[day.month - 1]} {day.year}"


def day_word(day: date, today: date) -> str:
    delta = (day - today).days
    if delta in (0, 1, 2):
        return ("Hari ini", "Besok", "Lusa")[delta]
    return f"{DAY_NAMES[day.weekday()]} {day.day} {MONTHS[day.month - 1]}"


def period(start: int, end: int) -> str:
    """Rentang waktu lintas hari: 'Sel 18.00 – Rab 00.00 WIB'."""
    a, z = datetime.fromtimestamp(start, WIB), datetime.fromtimestamp(end, WIB)
    if a.date() == z.date():
        return f"{DAY_SHORT[a.weekday()]} {a:%H.%M}–{z:%H.%M} WIB"
    return f"{DAY_SHORT[a.weekday()]} {a:%H.%M} – {DAY_SHORT[z.weekday()]} {z:%H.%M} WIB"


def compass(deg: float) -> str:
    return COMPASS[int((deg % 360 + 22.5) // 45) % 8]


def km(distance: float) -> str:
    """Jarak: satu desimal di bawah 10 km, bulat di atasnya."""
    if distance < 1:
        return "kurang dari 1 km"
    return f"{num(distance, 1) if distance < 9.95 else num(distance)} km"
