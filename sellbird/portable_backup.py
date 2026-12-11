"""Password-encrypted, portable backup of one Sellbird installation's state.

The host CLI login, dashboard access tokens, logs and process files belong to
the machine. Everything that configures Sellbird or records its work is copied,
including .env and extra inbox credentials re-encrypted for the destination.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import os
import re
import shutil
import sqlite3
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from dotenv import dotenv_values

from sellbird.config import SellbirdConfig
from sellbird.secrets import SecretStore

FORMAT = "sellbird-portable-backup"
VERSION = 1
MAX_PLAIN_BYTES = 128 * 1024 * 1024
MAX_ARCHIVE_BYTES = 180 * 1024 * 1024
MAX_FILES = 2000
_REF = re.compile(r"^[a-z0-9:_-]{1,128}$")
_ROOT_FILES = (".env", "sellbird.yaml", "sellbird.local.yaml", "linkedin_cookies.json")
_SKIP_DATA = {"dashboard-token", "agent-token", "sellbird.lock", "sellbird.pid",
              "sellbird.log", "sellbird.db-wal", "sellbird.db-shm"}


class BackupError(ValueError):
    """A safe, user-facing backup or restore refusal."""


def _key(passphrase: str, salt: bytes) -> bytes:
    if not isinstance(passphrase, str) or len(passphrase) < 12:
        raise BackupError("Choisissez un mot de passe de sauvegarde d’au moins 12 caractères.")
    return Scrypt(salt=salt, length=32, n=2**15, r=8, p=1).derive(passphrase.encode())


def _allowed(name: str) -> bool:
    if not name or "\\" in name or name.startswith("/") or "//" in name:
        return False
    parts = name.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return False
    if name in _ROOT_FILES or name == "data/sellbird.db":
        return True
    if len(parts) < 2:
        return False
    if parts[0] in ("prompts", "skills"):
        return True
    if parts[0] == "data":
        return (parts[1] not in (_SKIP_DATA | {"backups", "inbox-secrets"})
                and not parts[-1].endswith((".log", ".pid", ".lock", ".tmp", ".db-wal", ".db-shm")))
    return False


def _paths(root: Path):
    for name in _ROOT_FILES:
        path = root / name
        if path.is_file() and not path.is_symlink():
            yield name, path
    for folder in ("prompts", "skills", "data"):
        directory = root / folder
        if not directory.is_dir() or directory.is_symlink():
            continue
        for path in directory.rglob("*"):
            name = path.relative_to(root).as_posix()
            if _allowed(name) and path.is_file() and not path.is_symlink() and name != "data/sellbird.db":
                yield name, path


def _snapshot_db(source: Path, destination: Path) -> bool:
    if not source.is_file() or source.is_symlink():
        return False
    with sqlite3.connect(source) as source_db, sqlite3.connect(destination) as target_db:
        source_db.backup(target_db)
    return True


def _mailbox_refs(db_path: Path) -> set[str]:
    if not db_path.is_file():
        return set()
    with sqlite3.connect(db_path) as db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "mailboxes" not in tables:
            return set()
        refs = {row[0] for row in db.execute(
            "SELECT DISTINCT credential_ref FROM mailboxes WHERE credential_ref != ''")}
    if not all(isinstance(ref, str) and _REF.fullmatch(ref) for ref in refs):
        raise BackupError("Une référence de boîte de réception est invalide.")
    return refs


def _env_secret_refs(content: bytes) -> set[str]:
    refs = set()
    try:
        values = dotenv_values(stream=io.StringIO(content.decode("utf-8")))
    except UnicodeDecodeError as error:
        raise BackupError("Le fichier .env est illisible.") from error
    for key in ("SMTP_PASSWORD_REF", "IMAP_PASSWORD_REF"):
        ref = (values.get(key) or "").strip()
        if ref:
            if not _REF.fullmatch(ref):
                raise BackupError("Une référence SMTP ou IMAP est invalide.")
            refs.add(ref)
    return refs


def _check_db(data: bytes, scratch: Path) -> set[str]:
    scratch.write_bytes(data)
    try:
        with sqlite3.connect(scratch) as db:
            result = db.execute("PRAGMA integrity_check").fetchone()
        if result != ("ok",):
            raise BackupError("La base de données de la sauvegarde est corrompue.")
        return _mailbox_refs(scratch)
    except sqlite3.DatabaseError as error:
        raise BackupError("La base de données de la sauvegarde est illisible.") from error


def _capture_referenced_files(files: dict[str, bytes], root: Path) -> None:
    """Make configured logo/email-rule paths work after moving to another host."""
    config_name = "sellbird.local.yaml" if "sellbird.local.yaml" in files else "sellbird.yaml"
    try:
        document = yaml.safe_load(files[config_name])
        if not isinstance(document, dict):
            raise BackupError("La configuration Sellbird est invalide.")
        email = (document.get("channels") or {}).get("email") or {}
        signature = email.get("signature") or {}
        writer = document.get("writer") or {}
        references = ((signature, "logo", "signature-logo"),
                      (writer, "email_rules", "email-rules"))
        changed = False
        for section, key, label in references:
            value = str(section.get(key) or "").strip()
            if not value:
                continue
            source = Path(value).expanduser()
            if not source.is_absolute():
                source = root / source
            if source.is_symlink() or not source.is_file():
                raise BackupError(f"Le fichier configuré « {key} » est introuvable.")
            name = "data/portable-assets/" + label + source.suffix.lower()
            files[name] = source.read_bytes()
            section[key] = name
            changed = True
        if changed:
            files[config_name] = yaml.safe_dump(document, sort_keys=False, allow_unicode=True).encode()
    except (yaml.YAMLError, TypeError, AttributeError) as error:
        raise BackupError("La configuration Sellbird est invalide.") from error


def create_backup(root: Path, passphrase: str, secrets: SecretStore | None = None) -> bytes:
    """Return an encrypted JSON archive; plaintext never reaches the browser."""
    root = Path(root)
    store = secrets or SecretStore()
    files: dict[str, bytes] = {}
    total = 0
    for name, path in _paths(root):
        content = path.read_bytes()
        total += len(content)
        if total > MAX_PLAIN_BYTES or len(files) >= MAX_FILES:
            raise BackupError("La sauvegarde dépasse la taille maximale de 128 Mo.")
        files[name] = content
    if not ("sellbird.local.yaml" in files or "sellbird.yaml" in files):
        raise BackupError("Aucune configuration Sellbird à sauvegarder.")
    _capture_referenced_files(files, root)
    total = sum(len(content) for content in files.values())
    if total > MAX_PLAIN_BYTES or len(files) > MAX_FILES:
        raise BackupError("La sauvegarde dépasse la taille maximale de 128 Mo.")
    with tempfile.TemporaryDirectory() as temporary:
        snapshot = Path(temporary) / "sellbird.db"
        if _snapshot_db(root / "data" / "sellbird.db", snapshot):
            content = snapshot.read_bytes()
            total += len(content)
            if total > MAX_PLAIN_BYTES:
                raise BackupError("La sauvegarde dépasse la taille maximale de 128 Mo.")
            files["data/sellbird.db"] = content
            refs = _mailbox_refs(snapshot)
        else:
            refs = set()
    refs.update(_env_secret_refs(files.get(".env", b"")))
    credentials = {}
    for ref in sorted(refs):
        value = store.get(ref)
        if not value:
            raise BackupError("Un identifiant de boîte de réception est inaccessible ; export annulé.")
        credentials[ref] = value
    if not files:
        raise BackupError("Aucune configuration à sauvegarder.")
    manifest = {
        "format": FORMAT, "version": VERSION,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "files": {name: hashlib.sha256(content).hexdigest() for name, content in files.items()},
        "mailbox_credentials": credentials,
    }
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
    salt, nonce = os.urandom(16), os.urandom(12)
    encrypted = AESGCM(_key(passphrase, salt)).encrypt(nonce, buffer.getvalue(), FORMAT.encode())
    result = json.dumps({"format": FORMAT, "version": VERSION,
                         "salt": base64.b64encode(salt).decode(),
                         "nonce": base64.b64encode(nonce).decode(),
                         "payload": base64.b64encode(encrypted).decode()}).encode()
    if len(result) > MAX_ARCHIVE_BYTES:
        raise BackupError("La sauvegarde chiffrée dépasse la taille maximale autorisée.")
    return result


def _decode_archive(archive_bytes: bytes, passphrase: str) -> tuple[dict[str, bytes], dict[str, str]]:
    if len(archive_bytes) > MAX_ARCHIVE_BYTES:
        raise BackupError("Fichier de sauvegarde trop volumineux.")
    try:
        envelope = json.loads(archive_bytes)
        if not isinstance(envelope, dict):
            raise BackupError("Format de sauvegarde non reconnu.")
        if envelope.get("format") != FORMAT or envelope.get("version") != VERSION:
            raise BackupError("Format de sauvegarde non reconnu.")
        salt = base64.b64decode(envelope["salt"], validate=True)
        nonce = base64.b64decode(envelope["nonce"], validate=True)
        ciphertext = base64.b64decode(envelope["payload"], validate=True)
        if len(salt) != 16 or len(nonce) != 12:
            raise BackupError("En-tête de sauvegarde invalide.")
        plain = AESGCM(_key(passphrase, salt)).decrypt(nonce, ciphertext, FORMAT.encode())
    except (InvalidTag, binascii.Error, KeyError, TypeError, ValueError) as error:
        if isinstance(error, BackupError):
            raise
        raise BackupError("Mot de passe incorrect ou sauvegarde endommagée.") from None
    try:
        with zipfile.ZipFile(io.BytesIO(plain)) as archive:
            entries = archive.infolist()
            names = [entry.filename for entry in entries]
            if len(names) != len(set(names)) or len(names) > MAX_FILES + 1:
                raise BackupError("Liste de fichiers de sauvegarde invalide.")
            if sum(entry.file_size for entry in entries) > MAX_PLAIN_BYTES + 2_000_000:
                raise BackupError("Sauvegarde décompressée trop volumineuse.")
            if any(name != "manifest.json" and not _allowed(name) for name in names):
                raise BackupError("La sauvegarde contient un chemin non autorisé.")
            manifest = json.loads(archive.read("manifest.json"))
            if not isinstance(manifest, dict):
                raise BackupError("Manifeste de sauvegarde invalide.")
            expected = manifest.get("files")
            if manifest.get("format") != FORMAT or manifest.get("version") != VERSION or not isinstance(expected, dict):
                raise BackupError("Manifeste de sauvegarde invalide.")
            if set(names) != set(expected) | {"manifest.json"}:
                raise BackupError("La sauvegarde est incomplète.")
            files = {name: archive.read(name) for name in expected}
            if any(hashlib.sha256(content).hexdigest() != expected[name]
                   for name, content in files.items()):
                raise BackupError("Un fichier de sauvegarde est corrompu.")
            credentials = manifest.get("mailbox_credentials", {})
            if not isinstance(credentials, dict) or any(
                not isinstance(ref, str) or not _REF.fullmatch(ref) or not isinstance(value, str)
                for ref, value in credentials.items()
            ):
                raise BackupError("Les identifiants de sauvegarde sont invalides.")
            return files, credentials
    except (zipfile.BadZipFile, KeyError, TypeError, ValueError) as error:
        if isinstance(error, BackupError):
            raise
        raise BackupError("Archive de sauvegarde illisible.") from None


def restore_backup(root: Path, archive_bytes: bytes, passphrase: str,
                   secrets: SecretStore | None = None) -> dict[str, Any]:
    """Validate everything, then replace config/state and re-key inbox secrets."""
    root = Path(root)
    files, credentials = _decode_archive(archive_bytes, passphrase)
    store = secrets or SecretStore()
    config = files.get("sellbird.local.yaml") or files.get("sellbird.yaml")
    if config is None:
        raise BackupError("La sauvegarde ne contient pas de configuration Sellbird.")
    try:
        SellbirdConfig.model_validate(yaml.safe_load(config))
    except Exception as error:
        raise BackupError("La configuration de la sauvegarde est invalide.") from error
    with tempfile.TemporaryDirectory(dir=root, prefix=".sellbird-restore-") as temporary:
        scratch = Path(temporary)
        refs = _check_db(files["data/sellbird.db"], scratch / "check.db") if "data/sellbird.db" in files else set()
        refs.update(_env_secret_refs(files.get(".env", b"")))
        if refs != set(credentials):
            raise BackupError("Les identifiants des boîtes ne correspondent pas à la base de données.")
        if credentials and not store.available():
            raise BackupError("Le coffre à secrets du serveur doit être configuré avant la restauration.")
        originals: dict[str, Path | None] = {}
        staged: dict[str, Path] = {}
        existing_names = {name for name, _ in _paths(root)}
        if (root / "data" / "sellbird.db").is_file():
            existing_names.add("data/sellbird.db")
        for index, name in enumerate(sorted(set(files) | existing_names)):
            destination = root / name
            parent = destination.parent
            while parent != root:
                if parent.is_symlink():
                    raise BackupError("Un dossier de destination est un lien symbolique.")
                parent = parent.parent
            if destination.is_symlink() or (destination.exists() and not destination.is_file()):
                raise BackupError("Un fichier de destination n’est pas régulier.")
            if name in files:
                staged_file = scratch / f"new-{index}"
                staged_file.write_bytes(files[name])
                os.chmod(staged_file, 0o600)
                staged[name] = staged_file
            if destination.exists():
                old_file = scratch / f"old-{index}"
                shutil.copyfile(destination, old_file)
                originals[name] = old_file
            else:
                originals[name] = None
        previous_secrets = {ref: store.get(ref) for ref in credentials}
        written_secrets: list[str] = []
        replaced: list[str] = []
        try:
            for ref, value in credentials.items():
                store.set(ref, value)
                written_secrets.append(ref)
            for name, source in staged.items():
                destination = root / name
                destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                os.replace(source, destination)
                replaced.append(name)
            for name in sorted(existing_names - set(files)):
                (root / name).unlink()
                replaced.append(name)
        except Exception:
            for name in reversed(replaced):
                destination = root / name
                old = originals[name]
                if old is None:
                    destination.unlink(missing_ok=True)
                else:
                    os.replace(old, destination)
            for ref in written_secrets:
                if previous_secrets[ref] is not None:
                    store.set(ref, previous_secrets[ref])
            raise
    return {"files": len(files), "secrets": len(credentials)}
