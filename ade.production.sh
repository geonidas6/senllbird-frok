#!/bin/sh

set -eu

# ADE mounts the repository read-only and removes network access. All mutable
# Sellbird state therefore lives in a precise temporary directory, while the
# checked-in UI, Python runtime and package dependencies are read in place.
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PORT=${PORT:-8765}
RUNTIME_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sellbird-production.XXXXXX")
TOKEN_FILE="$RUNTIME_DIR/data/dashboard-token"
TOKEN_EXPORT_FILE=/tmp/sellbird-production-token

cleanup() {
  rm -f "$TOKEN_EXPORT_FILE"
  rm -rf "$RUNTIME_DIR"
}
trap cleanup EXIT INT TERM

mkdir -p "$RUNTIME_DIR/data" "$RUNTIME_DIR/prompts" "$RUNTIME_DIR/skills"
umask 077
if command -v python3 >/dev/null 2>&1; then
  TOKEN=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
else
  TOKEN=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n' | cut -c1-64)
fi
printf '%s\n' "$TOKEN" >"$TOKEN_FILE"
printf '%s\n' "$TOKEN" >"$TOKEN_EXPORT_FILE"
chmod 600 "$TOKEN_FILE" "$TOKEN_EXPORT_FILE"

# The real config and prompt assets are copied so setup writes cannot touch the
# read-only checkout. The database starts absent and is created by the actual
# dashboard state layer on its first request.
cp "$SCRIPT_DIR/sellbird.yaml" "$RUNTIME_DIR/sellbird.yaml"
cp -R "$SCRIPT_DIR/prompts/." "$RUNTIME_DIR/prompts/"
cp -R "$SCRIPT_DIR/skills/." "$RUNTIME_DIR/skills/"

export APP_ENV=production
export SELLBIRD_HOME="$RUNTIME_DIR"
export SELLBIRD_PUBLIC_HOST="127.0.0.1"
export SELLBIRD_PUBLIC_ORIGIN="http://127.0.0.1:$PORT"
export PYTHONPATH="$SCRIPT_DIR${PYTHONPATH:+:$PYTHONPATH}"

PYTHON=${SELLBIRD_PYTHON:-}
if [ -z "$PYTHON" ] && [ -x "$SCRIPT_DIR/backend/.runtime/python/bin/python3.12" ]; then
  PYTHON="$SCRIPT_DIR/backend/.runtime/python/bin/python3.12"
fi
if [ -z "$PYTHON" ] && [ -x /opt/ade/backend/.venv/bin/python ]; then
  PYTHON=/opt/ade/backend/.venv/bin/python
fi
if [ -z "$PYTHON" ]; then PYTHON=python3; fi

if ! PYTHONPATH="$SCRIPT_DIR/backend/.runtime/site-packages:$PYTHONPATH" "$PYTHON" -c 'import fastapi, uvicorn' >/dev/null 2>&1; then
  printf '%s\n' "Sellbird production dependencies are not prepared offline." >&2
  exit 1
fi

exec env PYTHONPATH="$SCRIPT_DIR/backend/.runtime/site-packages:$PYTHONPATH" \
  "$PYTHON" -m uvicorn backend.app:app --host 127.0.0.1 --port "$PORT" \
  --proxy-headers --forwarded-allow-ips="*" --no-server-header --log-level warning
