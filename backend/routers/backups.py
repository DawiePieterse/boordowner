"""The Dashboard's Data backup card (backend/backup.py).

Open like every other endpoint here: this app has no sign-in, reaching the
port over Tailscale is the access control, and through the Cloudflare
Tunnel tunnel_gate admits only a paired owner. Packhouse puts the same three
behind its settings PIN because its tablets are shared; the owner's phone
is not.
"""
import os

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

import backup

router = APIRouter(prefix="/api/backups", tags=["backups"])


@router.get("")
def get_backups():
    return backup.list_backups()


@router.post("")
def trigger_backup():
    return {"filename": backup.create_backup()}


@router.get("/{filename}/download")
def download_backup(filename: str):
    safe_name = os.path.basename(filename)
    path = os.path.join(backup.BACKUPS_DIR, safe_name)
    if not (safe_name.startswith(backup.PREFIX) and safe_name.endswith(".zip") and os.path.isfile(path)):
        raise HTTPException(404, "Backup not found")
    return FileResponse(path, media_type="application/zip", filename=safe_name)
