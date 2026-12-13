#!/usr/bin/env bash
# Put new investor files into the vault on the server, without ever locking investors out.
#
#   bash vault-publish.sh ~/Downloads/vault.json ~/Downloads/AF-2026-BZY-014_….xlsx
#
# Runs from any Mac that can ssh to the server (the AI mini, a laptop), or on the server itself.
#   - checks a vault.json reads as JSON before anything moves
#   - copies each file in under a hidden name, then swaps it in with one rename (never a moment without it)
#   - keeps the vault.json it replaces in "Bazzy TV/vault-archive" (dated), out of investors' sight
# The server also keeps serving the last good vault.json if the file ever goes missing.
#
# Server: VAULT_HOST (default greenmini@100.64.112.6, the live Mac mini over Tailscale); "local" = this Mac.
set -euo pipefail

HOST="${VAULT_HOST:-greenmini@100.64.112.6}"
VAULT='Bazzy TV/vault'
ARCHIVE='Bazzy TV/vault-archive'

[ $# -gt 0 ] || { echo "Usage: bash vault-publish.sh FILE [FILE…]   (e.g. ~/Downloads/vault.json)"; exit 1; }

for f in "$@"; do
  [ -f "$f" ] || { echo "✗ No such file: $f"; exit 1; }
  base="$(basename "$f")"
  case "$base" in .*|*/*) echo "✗ Bad name: $base"; exit 1 ;; esac
  if [[ "$base" == *.json ]]; then
    python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$f" 2>/dev/null \
      || { echo "✗ $base isn't valid JSON: nothing was changed"; exit 1; }
  fi
  if [[ "$base" == vault*.json && "$base" != "vault.json" ]]; then
    echo "✗ $base: the vault reads only a file named exactly vault.json (rename it, e.g. 'vault (1).json' → vault.json)"; exit 1
  fi
done

stamp="$(date +%Y%m%d-%H%M%S)"
run() { if [ "$HOST" = local ]; then bash -c "$1"; else ssh "$HOST" "$1"; fi; }

run "mkdir -p ~/'$VAULT' ~/'$ARCHIVE'"
for f in "$@"; do
  base="$(basename "$f")"
  tmp=".incoming-$stamp-$base"
  if [ "$HOST" = local ]; then cp "$f" ~/"$VAULT/$tmp"; else scp -q "$f" "$HOST:$VAULT/$tmp"; fi
  if [ "$base" = vault.json ]; then
    run "cd ~/'$VAULT' && { [ ! -f vault.json ] || cp -p vault.json ~/'$ARCHIVE'/vault-$stamp.json; } && mv -f '$tmp' vault.json"
  else
    run "cd ~/'$VAULT' && mv -f '$tmp' '$base'"
  fi
  echo "✓ $base"
done

echo "--- in the vault now ---"
run "ls ~/'$VAULT'; grep -o 'AF-20[0-9][0-9]-BZY-[0-9]*' ~/'$VAULT'/vault.json 2>/dev/null | head -1 | sed 's/^/vault.json: /'"
