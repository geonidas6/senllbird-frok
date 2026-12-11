#!/usr/bin/env bash
# Copy only host CLI login files to a private, UID-owned read-only mount.
set -euo pipefail
destination=/var/lib/sellbird-cli
install -d -m 0700 -o 10001 -g 10001 "$destination"
install -d -m 0700 -o 10001 -g 10001 "$destination/codex" "$destination/kilo"
copy_login() {
  local source=$1 target=$2 temporary
  if [[ ! -f "$source" ]]; then return; fi
  temporary="${target}.tmp"
  install -m 0600 -o 10001 -g 10001 "$source" "$temporary"
  mv -f "$temporary" "$target"
}
copy_login /root/.codex/auth.json "$destination/codex/auth.json"
copy_login /root/.local/share/kilo/auth.json "$destination/kilo/auth.json"
