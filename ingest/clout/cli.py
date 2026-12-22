"""Perintah: python -m clout <perintah>."""
from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from datetime import UTC, datetime, timedelta

from clout.config import settings
from clout.db import connect, migrate, seed

log = logging.getLogger("clout")


def cmd_migrate(args) -> int:
    cfg = settings()
    with connect(cfg) as conn:
        applied = migrate(conn)
        seed(conn, cfg)
    print("migrasi baru:", ", ".join(applied) if applied else "(tidak ada)")
    print(f"seed: {len(cfg.locations)} lokasi, {len(cfg.sources)} sumber, {len(cfg.stations)} stasiun")
    return 0


def cmd_ingest(args) -> int:
    from clout.ingest import run_ingest

    cfg = settings()
    with connect(cfg) as conn:
        result = run_ingest(conn, cfg)
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


def cmd_backfill(args) -> int:
    from clout.ingest import run_backfill

    cfg = settings()
    with connect(cfg) as conn:
        result = run_backfill(conn, cfg, days=args.days, only=set(args.only.split(",")) if args.only else None)
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 1 if result["errors"] else 0


def cmd_build(args) -> int:
    """Verifikasi → blend → payload, tanpa mengambil data baru."""
    from clout.pipeline import build

    cfg = settings()
    with connect(cfg) as conn:
        result = build(conn, cfg)
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    return 0


def cmd_run(args) -> int:
    """Satu siklus penuh, atau berulang tiap jam dengan --loop."""
    from clout.pipeline import cycle

    cfg = settings()
    while True:
        started = time.monotonic()
        try:
            with connect(cfg) as conn:
                result = cycle(conn, cfg)
            print(json.dumps(result, ensure_ascii=False, default=str), flush=True)
        except Exception:
            log.exception("siklus gagal")
            if not args.loop:
                return 1
        if not args.loop:
            return 0
        now = datetime.now(UTC)
        nxt = now.replace(minute=args.minute, second=0, microsecond=0)
        if nxt <= now:
            nxt += timedelta(hours=1)
        log.info("siklus selesai dalam %.1f dtk; berikutnya %s", time.monotonic() - started, nxt.isoformat())
        time.sleep(max(5.0, (nxt - datetime.now(UTC)).total_seconds()))


def cmd_backtest(args) -> int:
    from clout.backtest import run_backtest

    cfg = settings()
    with connect(cfg) as conn:
        report = run_backtest(conn, cfg, write=not args.no_write)
    sys.stdout.reconfigure(encoding="utf-8")
    print(report)
    return 0


def cmd_transfer(args) -> int:
    from clout.transfer import run_transfer

    cfg = settings()
    with connect(cfg) as conn:
        report = run_transfer(conn, cfg, write=not args.no_write)
    sys.stdout.reconfigure(encoding="utf-8")
    print(report)
    return 0


def cmd_serve(args) -> int:
    import uvicorn

    from clout.config import ROOT

    cfg = settings()
    uvicorn.run("app:app", app_dir=str(ROOT / "api"), host=cfg.api_host, port=cfg.api_port, log_level="info")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="clout", description="Clout: ingest, verifikasi, blend, dan payload")
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("migrate", help="terapkan skema dan seed konfigurasi").set_defaults(fn=cmd_migrate)
    sub.add_parser("ingest", help="ambil data dari semua sumber sekali").set_defaults(fn=cmd_ingest)
    p = sub.add_parser("backfill", help="isi prakiraan lampau + METAR")
    p.add_argument("--days", type=int, default=75)
    p.add_argument("--only", help="kode lokasi dipisah koma; kosong = semua")
    p.set_defaults(fn=cmd_backfill)
    sub.add_parser("build", help="verifikasi → blend → payload dari data yang ada").set_defaults(fn=cmd_build)
    p = sub.add_parser("run", help="ingest + build; --loop untuk tiap jam")
    p.add_argument("--loop", action="store_true")
    p.add_argument("--minute", type=int, default=10, help="menit ke berapa tiap jam (bawaan 10)")
    p.set_defaults(fn=cmd_run)
    p = sub.add_parser("backtest", help="uji blend vs model tunggal di luar sampel")
    p.add_argument("--no-write", action="store_true")
    p.set_defaults(fn=cmd_backtest)
    p = sub.add_parser("transfer", help="uji parameter satu stasiun di stasiun lain (dasar jangkauan observasi)")
    p.add_argument("--no-write", action="store_true")
    p.set_defaults(fn=cmd_transfer)
    sub.add_parser("serve", help="jalankan API").set_defaults(fn=cmd_serve)
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )
    logging.getLogger("httpx").setLevel(logging.WARNING)
    return args.fn(args)
