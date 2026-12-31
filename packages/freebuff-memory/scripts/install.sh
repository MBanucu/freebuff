#!/bin/sh
# Install the freebuff-memory plugin into one Freebuff installation.
# One step: copy the package into $FREEBUFF_CONFIG_DIR/plugins/freebuff-memory,
# create its local store directory, install a wrapper, and initialize the
# knowledge-file block in the requested mode (default shadow = prompt unchanged).
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
HOME_DIR="${HOME:?HOME is required}"
CONFIG_DIR="${FREEBUFF_CONFIG_DIR:-$HOME/.config/manicode}"
if [ -z "${FREEBUFF_CONFIG_DIR:-}" ] && [ -n "${NEXT_PUBLIC_CB_ENVIRONMENT:-}" ] && [ "$NEXT_PUBLIC_CB_ENVIRONMENT" != prod ]; then
  CONFIG_DIR="$HOME/.config/manicode-$NEXT_PUBLIC_CB_ENVIRONMENT"
fi
BIN_DIR=""
MODE="shadow"

while [ $# -gt 0 ]; do
  case "$1" in
    --config-dir) CONFIG_DIR="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --mode) MODE="$2"; shift 2 ;;
    --help)
      echo "Usage: install.sh [--config-dir DIR] [--home DIR] [--bin-dir DIR] [--mode shadow|active|disabled]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

case "$CONFIG_DIR" in
  /*) ;;
  *) echo "Config dir must be absolute: $CONFIG_DIR" >&2; exit 2 ;;
esac
case "$MODE" in
  shadow|active|disabled) ;;
  *) echo "Mode must be shadow, active or disabled" >&2; exit 2 ;;
esac

PLUGIN_DIR="$CONFIG_DIR/plugins/freebuff-memory"
MEMORY_DIR="$CONFIG_DIR/memory"
mkdir -p "$PLUGIN_DIR" "$MEMORY_DIR"
chmod 700 "$MEMORY_DIR" 2>/dev/null || true

rm -rf "$PLUGIN_DIR/bin" "$PLUGIN_DIR/src" "$PLUGIN_DIR/scripts" "$PLUGIN_DIR/ops"
cp -R "$SCRIPT_DIR/bin" "$SCRIPT_DIR/src" "$SCRIPT_DIR/scripts" "$SCRIPT_DIR/ops" "$PLUGIN_DIR/"
cp "$SCRIPT_DIR/package.json" "$SCRIPT_DIR/plugin.json" "$SCRIPT_DIR/README.md" "$PLUGIN_DIR/"
chmod 755 "$PLUGIN_DIR/bin/freebuff-memory.mjs" "$PLUGIN_DIR/scripts/"*.sh 2>/dev/null || true

NODE_BIN="${NODE_BIN:-node}"
"$NODE_BIN" "$PLUGIN_DIR/bin/freebuff-memory.mjs" \
  --config-dir "$CONFIG_DIR" --home "$HOME_DIR" init --mode "$MODE"

if [ -z "$BIN_DIR" ]; then
  if [ -d "$HOME_DIR/bin" ]; then BIN_DIR="$HOME_DIR/bin"; else BIN_DIR="$HOME_DIR/.local/bin"; fi
fi
mkdir -p "$BIN_DIR"
WRAPPER="$BIN_DIR/freebuff-memory"
cat > "$WRAPPER" <<'EOF'
#!/bin/sh
CONFIG_DIR="${FREEBUFF_CONFIG_DIR:-$HOME/.config/manicode}"
if [ -z "${FREEBUFF_CONFIG_DIR:-}" ] && [ -n "${NEXT_PUBLIC_CB_ENVIRONMENT:-}" ] && [ "$NEXT_PUBLIC_CB_ENVIRONMENT" != prod ]; then
  CONFIG_DIR="$HOME/.config/manicode-$NEXT_PUBLIC_CB_ENVIRONMENT"
fi
prev=""
for arg in "$@"; do
  if [ "$prev" = "--config-dir" ]; then CONFIG_DIR="$arg"; fi
  case "$arg" in
    --config-dir=*) CONFIG_DIR="${arg#--config-dir=}" ;;
  esac
  prev="$arg"
done
exec node "$CONFIG_DIR/plugins/freebuff-memory/bin/freebuff-memory.mjs" "$@"
EOF
chmod 755 "$WRAPPER"
echo "Installed Freebuff memory plugin: $PLUGIN_DIR"
echo "Wrapper: $WRAPPER"
echo "Store: $MEMORY_DIR (local to this installation)"
echo "Next: node \"$PLUGIN_DIR/bin/freebuff-memory.mjs\" dashboard"
