#!/bin/sh
# Optional Freebuff launch hook. Use only from a tracked wrapper change.
# Fast, non-fatal, atomic (temp+rename in the CLI); it rewrites only the
# plugin's own marked blocks in ~/.AGENTS.md and never blocks startup.
CONFIG_DIR="${FREEBUFF_CONFIG_DIR:-$HOME/.config/manicode}"
PLUGIN="$CONFIG_DIR/plugins/freebuff-memory/bin/freebuff-memory.mjs"
[ -f "$PLUGIN" ] || exit 0
timeout 2 node "$PLUGIN" --config-dir "$CONFIG_DIR" apply >/dev/null 2>&1 || true
exit 0
