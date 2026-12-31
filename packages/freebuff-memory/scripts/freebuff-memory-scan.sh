#!/bin/sh
# One scan of Freebuff's local chat logs. Safe to call from a timer or a
# launch hook. It never blocks long and always exits 0. When the plugin is
# off, the CLI returns before reading or writing the memory store.
CONFIG_DIR="${FREEBUFF_CONFIG_DIR:-$HOME/.config/manicode}"
if [ -z "${FREEBUFF_CONFIG_DIR:-}" ] && [ -n "${NEXT_PUBLIC_CB_ENVIRONMENT:-}" ] && [ "$NEXT_PUBLIC_CB_ENVIRONMENT" != prod ]; then
  CONFIG_DIR="$HOME/.config/manicode-$NEXT_PUBLIC_CB_ENVIRONMENT"
fi
PLUGIN="$CONFIG_DIR/plugins/freebuff-memory/bin/freebuff-memory.mjs"
[ -f "$PLUGIN" ] || exit 0
node "$PLUGIN" --config-dir "$CONFIG_DIR" scan --json 2>/dev/null || true
exit 0
