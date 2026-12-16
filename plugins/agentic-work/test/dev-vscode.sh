#!/usr/bin/env bash
# A test VS Code that stays open while iterating on the extension.
# - Own profile and extensions dir: your normal VS Code is untouched.
# - Works on a sandbox COPY of the work root, so experiments never touch real missions.
# - Reads the real agent session stores (read-only) so the outline looks like the real one;
#   archiving never reaches real Codex threads (AGENTIC_WORK_NO_PROVIDER_ARCHIVE).
# - Reloads itself when extension or service code changes, and writes the rendered outline
#   to /tmp/aw-dev/outline.txt.
#
# Usage: bash test/dev-vscode.sh            start (or say it's already running)
#        bash test/dev-vscode.sh --reset    fresh copy of the real work root, then start
#        bash test/dev-vscode.sh --stop     close it
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
W=/tmp/aw-dev   # short on purpose: macOS caps Unix socket paths at ~104 bytes
REAL_ROOT="${AGENTIC_WORK_REAL_ROOT:-$(cat "${XDG_CONFIG_HOME:-$HOME/.config}/agentic-work/root" 2>/dev/null || true)}"
running() { pgrep -f -- "--user-data-dir $W/profile" >/dev/null 2>&1; }

case "${1:-}" in
  --stop)
    if running; then pkill -f -- "--user-data-dir $W/profile" && echo "stopped dev VS Code"; else echo "dev VS Code is not running"; fi
    exit 0 ;;
  --reset)
    if running; then pkill -f -- "--user-data-dir $W/profile" || true; sleep 2; fi
    rm -rf "$W/root" ;;
  "") ;;
  *) echo "usage: $0 [--reset|--stop]"; exit 2 ;;
esac

if running; then echo "dev VS Code already running (sandbox: $W/root)"; exit 0; fi

mkdir -p "$W/profile/User" "$W/exts"
if [ ! -d "$W/root" ]; then
  [ -n "$REAL_ROOT" ] && [ -d "$REAL_ROOT" ] || { echo "no real work root to copy (run install.sh)"; exit 1; }
  rsync -a --exclude .trash "$REAL_ROOT/" "$W/root/"
  echo "copied $REAL_ROOT -> $W/root"
fi
cat >"$W/profile/User/settings.json" <<'EOF'
{
  "security.workspace.trust.enabled": false,
  "workbench.startupEditor": "none",
  "update.mode": "none",
  "extensions.autoCheckUpdates": false,
  "terminal.integrated.allowChords": false,
  "window.title": "AW DEV — ${activeEditorShort}",
  "agenticWork.openOnStartup": true
}
EOF
rm -f "$W/ready"
AGENTIC_WORK_ROOT="$W/root" AGENTIC_WORK_DEV="$W" AGENTIC_WORK_NO_PROVIDER_ARCHIVE=1 \
  code --user-data-dir "$W/profile" --extensions-dir "$W/exts" --extensionDevelopmentPath "$HERE/extension" \
  --new-window --disable-workspace-trust "$W/root" >/dev/null 2>&1 &
for _ in $(seq 1 30); do [ -f "$W/ready" ] && break; sleep 1; done
if [ -f "$W/ready" ]; then echo "dev VS Code is up (window title starts with 'AW DEV'; sandbox: $W/root)"; else echo "started, but the extension hasn't reported ready yet; check the window"; fi
