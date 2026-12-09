"""The Boord Owner service.

One `uvicorn main:app` process, run beside Boord on the farm server. Serves
the four-tab frontend and returns the figures the Boord Admin Dashboard shows
(minus wages) plus the Analysis / Weather / Risk tabs - reading Boord's
data/boord.db read-only.

There is no sign-in. Every endpoint here answers anyone who can reach the
port, and the installer binds it to 127.0.0.1 so that "anyone" means the
tailnet `tailscale serve` publishes it to. Read README.md's Access section
before changing how this is served.
"""
import os
import threading
import time

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

import config
import tunnel_gate
import market_reference
from backup import start_backup_scheduler
from db import boord_engine, init_owner_db
from routers import (ai, analogs, analysis, backups, boord_data, dashboard, estimate, historical,
                     historical_report, market, risk, version, weather)

app = FastAPI(title="Boord Owner")

# Who may reach this app through the Cloudflare Tunnel (tunnel_gate.py): the
# paired-device roles it admits there. Tailscale is not asked anything.
# The owner only. This is the owner's view - the season's money, the
# estimate, the AI - and a device that signed in with the office's admin PIN
# is not thereby the owner. An owner's pairing is made in Boord by another
# owner, or from a device on Tailscale.
TUNNEL_ROLES = ("owner",)
tunnel_gate.install(app, TUNNEL_ROLES)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# analogs before estimate: both live under /api/estimate, and the fixed
# /analogs path must be matched before any /{estimate_id} route could take it.
for module in (dashboard, boord_data, analysis, risk, weather,
               historical, historical_report, analogs, estimate, market, ai, backups, version):
    app.include_router(module.router)


# Every column this app reads from Boord's database. If Boord renames or
# drops one in a migration, the app should refuse to boot with a clear
# message rather than 500 on the first request that touches it mid-harvest.
#
# Verified against Boord v3.0-v3.1. Boord v2.x is NOT supported: v3.0 renamed
# systemsetting.farm_name/farm_location to packhouse_name/packhouse_location
# and gave a block a supplier (commit 477ab72), and this app reads the new
# names. tests/test_boord_schema.py checks this list against a real Boord
# checkout whenever one is beside this repo.
_BOORD_SCHEMA_CHECK = {
    "block": "id, name, variety, trees, hectares, active, supplier_id",
    "worker": "id, name, supplier_id, active",
    "supplier": "id, name, is_own_farm, active",
    "systemsetting": ("id, packhouse_name, packhouse_location, packhouse_code, "
                      "green_to_yellow_minutes, yellow_to_red_minutes, "
                      "current_harvest_year, season_start_month, season_start_day, "
                      "gps_lat, gps_lon"),
    "lot": ("id, slip_number, timestamp, device_id, team_id, supplier_id, driver, "
            "total_crates, total_kg, status, notes, received_at, weather_temp, "
            "weather_humidity, weather_condition, split_from_slip_number"),
    "harvestrecord": ("uuid, timestamp, worker_id, block_id, weight_kg, deduction_kg, "
                      "team_id, lot_id"),
}


def _assert_boord_schema(conn) -> None:
    for table, columns in _BOORD_SCHEMA_CHECK.items():
        try:
            conn.execute(text(f"SELECT {columns} FROM {table} LIMIT 1"))
        except Exception as e:  # noqa: BLE001 - we want to re-raise with context
            raise RuntimeError(
                f"Boord's database at {config.BOORD_DB_PATH} is missing something this "
                f"app reads from `{table}` ({columns}). Boord may have migrated its "
                f"schema past what this Owner release supports. Underlying error: {e}"
            ) from e


def _wait_for_boord() -> None:
    """Blocks until boord.db exists and answers a query, for up to
    config.BOORD_STARTUP_WAIT_SECONDS - a boot race with Boord's own
    startup (see that setting) is transient and must not take this
    service down for the whole uptime. Schema drift is a different case
    and stays a hard failure: see _assert_boord_schema()."""
    deadline = time.monotonic() + config.BOORD_STARTUP_WAIT_SECONDS
    while True:
        try:
            if not os.path.exists(config.BOORD_DB_PATH):
                raise RuntimeError(
                    f"BOORD_DB_PATH not found: {config.BOORD_DB_PATH}\n"
                    f"Install Boord first, or set BOORD_DB_PATH to its data/boord.db."
                )
            with boord_engine.connect() as conn:
                conn.execute(text("SELECT 1"))   # unreadable / locked / query_only can't be set
            return
        except Exception as e:  # noqa: BLE001 - retried, then re-raised as-is
            if time.monotonic() >= deadline:
                raise
            print(f"[startup] Boord's database isn't ready yet ({e}); retrying in 10s", flush=True)
            time.sleep(10)


@app.on_event("startup")
def on_startup():
    _wait_for_boord()
    with boord_engine.connect() as conn:
        _assert_boord_schema(conn)
    init_owner_db()
    # Records the Harvest Forecast's Expected kg for the Risk tab's
    # last-7-days trend (routers/risk.py), and writes the Dashboard's season
    # brief once a day (routers/ai.py write_brief_if_due).
    _start_periodic("forecast-snapshot", risk.snapshot_expected_forecast, config.FORECAST_SNAPSHOT_HOURS, 60)
    _start_periodic("brief", ai.write_brief_if_due, config.BRIEF_HOURS, 120)
    _start_periodic("market", market_reference.sync_joburg_litchi_price, config.MARKET_SYNC_HOURS, 90)
    # 02:00 every night, owner.db zipped when it changed (backup.py).
    start_backup_scheduler()


def _start_periodic(tag: str, fn, hours: float, first_delay_s: int) -> None:
    """A background job on a daemon thread: `fn` every `hours`, after a
    first delay that lets startup and the first requests through. A failed
    run (Open-Meteo down, Boord mid-migration, the AI provider off) is
    logged and retried next cycle; it never stops the loop or the app.
    `hours` <= 0 = no job (tests)."""
    if hours <= 0:
        return

    def loop() -> None:
        time.sleep(first_delay_s)
        while True:
            try:
                fn()
            except Exception as e:  # noqa: BLE001 - see docstring
                print(f"[{tag}] skipped: {e}", flush=True)
            time.sleep(hours * 3600)
    threading.Thread(target=loop, name=tag, daemon=True).start()


class NoCacheStaticFiles(StaticFiles):
    """The dashboard is left open for days on farm devices, so force
    revalidation - a browser must not keep serving JS/HTML from before the
    last deploy. Copied from Boord's main.py."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


# Catch-all, must be last.
app.mount("/", NoCacheStaticFiles(directory=config.FRONTEND_DIR, html=True), name="frontend")
