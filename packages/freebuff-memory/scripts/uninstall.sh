#!/bin/sh
# Remove the plugin code and knowledge-file blocks. The installation-local
# memory store is preserved unless --purge is passed.
set -eu

HOME_DIR="${HOME:?HOME is required}"
CONFIG_DIR="${FREEBUFF_CONFIG_DIR:-$HOME/.config/manicode}"
if [ -z "${FREEBUFF_CONFIG_DIR:-}" ] && [ -n "${NEXT_PUBLIC_CB_ENVIRONMENT:-}" ] && [ "$NEXT_PUBLIC_CB_ENVIRONMENT" != prod ]; then
  CONFIG_DIR="$HOME/.config/manicode-$NEXT_PUBLIC_CB_ENVIRONMENT"
fi
BIN_DIR=""
PURGE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --config-dir) CONFIG_DIR="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --purge) PURGE=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

PLUGIN_DIR="$CONFIG_DIR/plugins/freebuff-memory"
if [ -f "$PLUGIN_DIR/bin/freebuff-memory.mjs" ]; then
  node "$PLUGIN_DIR/bin/freebuff-memory.mjs" --config-dir "$CONFIG_DIR" --home "$HOME_DIR" mode disabled >/dev/null 2>&1 || true
fi
if [ -n "${PREFIX:-}" ] && [ -L "$PREFIX/var/service/freebuff-memory-scan" ]; then
  TARGET=$(readlink "$PREFIX/var/service/freebuff-memory-scan")
  case "$TARGET" in
    "$PLUGIN_DIR"/*)
      sv stop freebuff-memory-scan >/dev/null 2>&1 || true
      rm -f "$PREFIX/var/service/freebuff-memory-scan"
      ;;
  esac
fi
rm -rf "$PLUGIN_DIR"
if [ -z "$BIN_DIR" ]; then
  if [ -d "$HOME_DIR/bin" ]; then BIN_DIR="$HOME_DIR/bin"; else BIN_DIR="$HOME_DIR/.local/bin"; fi
fi
rm -f "$BIN_DIR/freebuff-memory"
if [ "$PURGE" = "1" ]; then
  rm -rf "$CONFIG_DIR/memory"
  echo "Removed plugin and local memory store."
else
  echo "Removed plugin code, wrapper and ~/.AGENTS.md managed blocks; local store kept at $CONFIG_DIR/memory."
fi
