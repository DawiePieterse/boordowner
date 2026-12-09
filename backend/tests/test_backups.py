"""owner.db's backups (backup.py, routers/backups.py): a consistent copy of
the database in a zip, the nightly run skipping an unchanged database, the
updater's owner-before-*.db never pruned, and a download that only ever
serves an owner_backup_*.zip."""
import io
import os
import sqlite3
import zipfile

import pytest

import backup


@pytest.fixture()
def backups_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(backup, "BACKUPS_DIR", str(tmp_path))
    monkeypatch.setattr(backup, "LAST_HASH", str(tmp_path / "last_hash.txt"))
    monkeypatch.setattr(backup, "COPY_DEST_FILE", str(tmp_path / "no_copy_to.txt"))
    return tmp_path


def test_backup_now_holds_a_readable_owner_db(client, backups_dir):
    r = client.post("/api/backups")
    name = r.json()["filename"]
    assert name.startswith("owner_backup_") and name.endswith(".zip")
    listed = client.get("/api/backups").json()
    assert [b["filename"] for b in listed] == [name]

    r = client.get(f"/api/backups/{name}/download")
    assert r.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
        assert zf.namelist() == ["owner.db"]
        path = backups_dir / "restored.db"
        path.write_bytes(zf.read("owner.db"))
    conn = sqlite3.connect(str(path))
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert "yieldestimate" in tables
    finally:
        conn.close()


def test_nightly_skips_an_unchanged_database_but_not_an_empty_folder(client, backups_dir):
    first = backup.create_backup(skip_if_unchanged=True)
    assert first
    assert backup.create_backup(skip_if_unchanged=True) is None
    os.remove(backups_dir / first)
    assert backup.create_backup(skip_if_unchanged=True)


def test_pruning_keeps_the_newest_and_never_the_updaters_copies(client, backups_dir, monkeypatch):
    monkeypatch.setattr(backup, "MAX_BACKUPS", 2)
    (backups_dir / "owner-before-20261201-010101.db").write_bytes(b"x")
    for i in range(3):
        (backups_dir / f"owner_backup_2026120{i}_000000.zip").write_bytes(b"x")
    newest = backup.create_backup()
    assert sorted(os.listdir(backups_dir)) == sorted([
        "last_hash.txt", "owner-before-20261201-010101.db", "owner_backup_20261202_000000.zip", newest])


def test_download_serves_only_owner_backups(client, backups_dir):
    (backups_dir / "owner-before-20261201-010101.db").write_bytes(b"x")
    assert client.get("/api/backups/owner-before-20261201-010101.db/download").status_code == 404
    assert client.get("/api/backups/..%2Fowner.db/download").status_code == 404
    assert client.get("/api/backups/owner_backup_none.zip/download").status_code == 404
