"""A backup moves credentials and state without carrying the server's vault key."""

import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

from sellbird.portable_backup import BackupError, create_backup, restore_backup
from sellbird.secrets import MemorySecretBackend, SecretStore
from sellbird.dashboard import export_portable_backup, import_portable_backup
import sellbird.dashboard as dashboard


def _home(path: Path):
    (path / "data").mkdir()
    (path / "skills").mkdir()
    (path / "sellbird.local.yaml").write_text(
        (Path(__file__).parents[1] / "sellbird.yaml").read_text())
    (path / ".env").write_text("SMTP_PASSWORD_REF=main:smtp\nIMAP_PASSWORD=another-secret\n")
    (path / "skills" / "email_rules.md").write_text("Rédiger en français.\n")
    (path / "data" / "gmail_token.json").write_text('{"access_token":"oauth-token"}')
    with sqlite3.connect(path / "data" / "sellbird.db") as db:
        db.execute("CREATE TABLE mailboxes (credential_ref TEXT)")
        db.execute("INSERT INTO mailboxes VALUES ('mailbox:test:smtp')")
        db.commit()


def test_backup_restores_config_db_and_smtp_secrets(tmp_path):
    origin, target = tmp_path / "origin", tmp_path / "target"
    origin.mkdir()
    target.mkdir()
    _home(origin)
    _home(target)
    (target / ".env").write_text("SMTP_PASSWORD=old\n")
    (target / "data" / "gmail_token.json").write_text("old token")
    (target / "data" / "dashboard-token").write_text("target-session-token")
    source_secrets = SecretStore(MemorySecretBackend())
    source_secrets.set("mailbox:test:smtp", "extra-inbox-password")
    source_secrets.set("main:smtp", "main-smtp-password")
    target_secrets = SecretStore(MemorySecretBackend())
    archive = create_backup(origin, "portable-password-123", source_secrets)
    assert b"main-smtp-password" not in archive
    assert b"oauth-token" not in archive

    with pytest.raises(BackupError, match="Mot de passe incorrect"):
        restore_backup(target, archive, "wrong-password-123", target_secrets)
    assert (target / ".env").read_text() == "SMTP_PASSWORD=old\n"

    result = restore_backup(target, archive, "portable-password-123", target_secrets)
    assert result["secrets"] == 2
    assert (target / ".env").read_text() == (origin / ".env").read_text()
    assert (target / "skills" / "email_rules.md").read_text() == "Rédiger en français.\n"
    assert target_secrets.get("mailbox:test:smtp") == "extra-inbox-password"
    assert target_secrets.get("main:smtp") == "main-smtp-password"
    assert (target / "data" / "gmail_token.json").read_text() == '{"access_token":"oauth-token"}'
    assert (target / "data" / "dashboard-token").read_text() == "target-session-token"
    with sqlite3.connect(target / "data" / "sellbird.db") as db:
        assert db.execute("SELECT credential_ref FROM mailboxes").fetchone()[0] == "mailbox:test:smtp"


@pytest.mark.asyncio
async def test_agent_token_cannot_export_or_restore_secrets():
    request = SimpleNamespace(state=SimpleNamespace(principal="agent"))
    assert (await export_portable_backup(request)).status_code == 403
    assert (await import_portable_backup(request)).status_code == 403


@pytest.mark.asyncio
async def test_restore_requires_stopped_engine(monkeypatch):
    monkeypatch.setattr(dashboard, "_check_sellbird_pid", lambda: 123)
    request = SimpleNamespace(state=SimpleNamespace(principal="user"))
    assert (await import_portable_backup(request)).status_code == 409
