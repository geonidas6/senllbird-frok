"""Headless inbox secrets survive a process restart without plaintext on disk."""

import os

from cryptography.fernet import Fernet

from sellbird.secrets import EncryptedFileBackend, SecretStore


def test_encrypted_secret_store_survives_restart(tmp_path):
    key_file = tmp_path / "outside-workspace.key"
    key_file.write_bytes(Fernet.generate_key())
    data_dir = tmp_path / "workspace" / "data"
    first = SecretStore(backend=EncryptedFileBackend(key_file, data_dir))
    first.set("mailbox:example:smtp", "test-app-password")

    entry = next((data_dir / "inbox-secrets").iterdir())
    assert b"test-app-password" not in entry.read_bytes()
    assert entry.stat().st_mode & 0o077 == 0
    assert (data_dir / "inbox-secrets").stat().st_mode & 0o077 == 0
    assert first.available()
    assert SecretStore(backend=EncryptedFileBackend(key_file, data_dir)).get(
        "mailbox:example:smtp") == "test-app-password"
    assert SecretStore(backend=EncryptedFileBackend(key_file, data_dir)).get(
        "mailbox:missing:smtp") is None


def test_server_key_file_selects_encrypted_backend(monkeypatch, tmp_path):
    from sellbird.workspace_home import Home, use_home

    key_file = tmp_path / "server.key"
    key_file.write_bytes(Fernet.generate_key())
    os.chmod(key_file, 0o600)
    monkeypatch.setenv("SELLBIRD_SECRET_KEY_FILE", str(key_file))
    with use_home(Home.for_root(tmp_path)):
        secrets = SecretStore()
        secrets.set("mailbox:example:smtp", "secret")
        assert secrets.get("mailbox:example:smtp") == "secret"


def test_main_mailbox_uses_encrypted_password_reference(monkeypatch, tmp_path):
    from sellbird.config import load_env
    from sellbird.workspace_home import Home, use_home

    key_file = tmp_path / "server.key"
    key_file.write_bytes(Fernet.generate_key())
    monkeypatch.setenv("SELLBIRD_SECRET_KEY_FILE", str(key_file))
    monkeypatch.setenv("SMTP_PASSWORD_REF", "main:smtp")
    monkeypatch.setenv("IMAP_PASSWORD_REF", "main:smtp")
    monkeypatch.setenv("SMTP_PASSWORD", "stale-password")
    monkeypatch.setenv("IMAP_PASSWORD", "stale-password")
    with use_home(Home.for_root(tmp_path)):
        SecretStore().set("main:smtp", "current-password")
        env = load_env()
    assert env.smtp_password == "current-password"
    assert env.imap_password == "current-password"
