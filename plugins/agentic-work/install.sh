#!/usr/bin/env bash
# Agentic Work — install or remove the VS Code extension, the agent MCP server and the
# short global agent instruction. Everything is add-only and marked, so --remove undoes it.
#   bash install.sh <work-root>     install (work-root holds inbox.md and missions/)
#   bash install.sh --remove        remove what this script added
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node)"
EXT_LINK="$HOME/.vscode/extensions/local.agentic-work-0.1.0"
VSC_MCP="$HOME/Library/Application Support/Code/User/mcp.json"
CODEX_TOML="$HOME/.codex/config.toml"
COPILOT_MCP="$HOME/.copilot/mcp-config.json"
BEGIN="<!-- BEGIN agentic-work -->"
END="<!-- END agentic-work -->"
INSTR_FILES=("$HOME/.claude/CLAUDE.md" "$HOME/.codex/AGENTS.md" "$HOME/.copilot/copilot-instructions.md")
AW_BIN="$HOME/.local/bin/aw"
ROOT_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/agentic-work/root"
BACKUPS="$HOME/.local/share/agentic-work/backups/install-$(date +%Y%m%d-%H%M%S)"
backup() { mkdir -p "$BACKUPS"; [ -f "$1" ] && cp "$1" "$BACKUPS/$(echo "$1" | tr '/ ' '__')" || true; }

strip_block() { # file
  [ -f "$1" ] || return 0
  backup "$1"
  python3 - "$1" "$BEGIN" "$END" <<'PY'
import sys, re
p, b, e = sys.argv[1:]
s = open(p).read()
s = re.sub(r"\n?" + re.escape(b) + r".*?" + re.escape(e) + r"\n?", "\n", s, flags=re.S)
open(p, "w").write(s.rstrip("\n") + "\n" if s.strip() else "")
PY
}

if [ "${1:-}" = "--remove" ]; then
  rm -f "$EXT_LINK" "$ROOT_FILE"
  CS="$HOME/.claude/settings.json"; if [ -f "$CS" ] && jq -e '.permissions.allow // [] | index("Bash(aw *)")' "$CS" >/dev/null; then backup "$CS"; tmp="$(mktemp)"; jq '.permissions.allow -= ["Bash(aw *)"]' "$CS" >"$tmp" && mv "$tmp" "$CS"; fi
  grep -q 'agentic-work' "$AW_BIN" 2>/dev/null && rm -f "$AW_BIN"
  claude mcp remove --scope user agentic-work >/dev/null 2>&1 || true
  if [ -f "$CODEX_TOML" ]; then backup "$CODEX_TOML"; python3 - "$CODEX_TOML" <<'PY'
import sys, re
p = sys.argv[1]; s = open(p).read()
s = re.sub(r"\n?# BEGIN agentic-work\n.*?# END agentic-work\n", "\n", s, flags=re.S)
open(p, "w").write(s)
PY
  fi
  if [ -f "$COPILOT_MCP" ]; then backup "$COPILOT_MCP"; tmp="$(mktemp)"; jq 'del(.mcpServers["agentic-work"])' "$COPILOT_MCP" >"$tmp" && mv "$tmp" "$COPILOT_MCP"; fi
  if [ -f "$VSC_MCP" ]; then backup "$VSC_MCP"; tmp="$(mktemp)"; jq 'del(.servers["agentic-work"])' "$VSC_MCP" >"$tmp" && mv "$tmp" "$VSC_MCP"; fi
  for f in "${INSTR_FILES[@]}"; do strip_block "$f"; done
  echo "Removed. Backups: $BACKUPS"
  exit 0
fi

ROOT="$(cd "${1:?usage: install.sh <work-root>}" && pwd)"
MCP=("$HERE/service/mcp.mjs" --root "$ROOT")

# 1. VS Code extension (symlink; Node resolves it back here, so ../service is found).
mkdir -p "$(dirname "$EXT_LINK")"
ln -sfn "$HERE/extension" "$EXT_LINK"

# 1b. `aw` CLI on PATH + default work root, for agents that can't load MCP (Claude) and scripts.
mkdir -p "$(dirname "$AW_BIN")" "$(dirname "$ROOT_FILE")"
if [ -e "$AW_BIN" ] && ! grep -q 'agentic-work' "$AW_BIN"; then echo "aw: $AW_BIN exists and isn't ours; skipped"; else
  printf '#!/bin/sh\n# agentic-work CLI (installed by install.sh)\nexec "%s" "%s" "$@"\n' "$NODE" "$HERE/service/cli.mjs" >"$AW_BIN"
  chmod +x "$AW_BIN"; echo "aw: installed at $AW_BIN"
fi
echo "$ROOT" >"$ROOT_FILE"

# 1c. The outline uses Ctrl+C chords (org style). VS Code's terminal hands any chord's first key
#     to VS Code unless chords are off there, which would swallow Ctrl+C in the shell.
VSC_SETTINGS="$HOME/Library/Application Support/Code/User/settings.json"
if [ -f "$VSC_SETTINGS" ] && ! grep -q '"terminal.integrated.allowChords"' "$VSC_SETTINGS"; then
  backup "$VSC_SETTINGS"
  python3 - "$VSC_SETTINGS" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read(); i = s.rfind("}")
body = s[:i].rstrip(); sep = "" if body.endswith(("{", ",")) else ","
open(p, "w").write(body + sep + '\n  "terminal.integrated.allowChords": false\n' + s[i:])
PY
  echo "vscode: terminal.integrated.allowChords = false (keeps Ctrl+C in the terminal)"
fi

# 2. MCP server for each provider.
claude mcp remove --scope user agentic-work >/dev/null 2>&1 || true
CLAUDE_OK=0
if out="$(claude mcp add --scope user agentic-work -- "$NODE" "${MCP[@]}" 2>&1)"; then echo "claude: MCP registered"; CLAUDE_OK=1
else echo "claude: MCP NOT registered — $(echo "$out" | grep -v NODE_EXTRA | tail -1)"; fi

mkdir -p "$(dirname "$CODEX_TOML")"; backup "$CODEX_TOML"
python3 - "$CODEX_TOML" "$NODE" "${MCP[@]}" <<'PY'
import sys, re, json
p, node, *args = sys.argv[1:]
s = open(p).read() if __import__("os").path.exists(p) else ""
s = re.sub(r"\n?# BEGIN agentic-work\n.*?# END agentic-work\n", "\n", s, flags=re.S)
block = "# BEGIN agentic-work\n[mcp_servers.agentic-work]\ncommand = %s\nargs = %s\n# END agentic-work\n" % (json.dumps(node), json.dumps(args))
open(p, "w").write(s.rstrip("\n") + "\n\n" + block)
PY
echo "codex: MCP registered"

# VS Code Copilot and the Copilot CLI: the organization's MCP policy blocks local servers
# there ("MCP server 'agentic-work' is blocked by policy"), so they use `aw` like Claude.
# Remove registrations left by earlier installs.
unregister() { # file jq-path
  [ -f "$1" ] && jq -e "$2 | has(\"agentic-work\")" "$1" >/dev/null 2>&1 || return 0
  backup "$1"; tmp="$(mktemp)"; jq "del($2[\"agentic-work\"])" "$1" >"$tmp" && mv "$tmp" "$1"
}
unregister "$VSC_MCP" ".servers"
unregister "$COPILOT_MCP" ".mcpServers"
echo "vscode + copilot: MCP blocked by policy there; they use the aw CLI"

# 3. Short global instruction so every provider links itself and reports progress:
#    MCP tools where the provider can load them (Codex), the `aw` CLI where policy blocks them.
# Every block ends with the same title rules, copied from the one canonical file.
NAMING_POLICY="$(cat "$HERE/service/naming-policy.md")"
add_block() { # file body
  mkdir -p "$(dirname "$1")"; touch "$1"; strip_block "$1"
  printf '\n%s\n## Agentic work items\n\n%s\n\n### Clear work-item titles\n\n%s\n%s\n' "$BEGIN" "$2" "$NAMING_POLICY" "$END" >>"$1"
}
CREATE_RULE='If no mission clearly matches, create one and work in it; don'"'"'t leave the task untracked. Give it a plain title and put the Jira key in its jira field, not in the title. Write every mission and subtask title by the rules below'
MCP_TEXT='Johan tracks his work in the `agentic-work` MCP server. At the start of a task, call `work_list` (or `work_find_for_session` if you know your session id) to find the mission this task belongs to. If one clearly matches, call `work_link_session` once. While working, record meaningful progress with `work_progress` (one line), add or tick subtasks (pass the PR, Jira or Teams URL to `work_add_subtask`, or attach it later with `work_add_link`; clarify an unclear one with `work_rename_subtask`), and put long evidence in `work_write_note`. Attach the main pull requests of the mission (the ones that deliver it) to the mission itself with a short label, the same way its Jira issue is on it: `work_add_link` with `url` set to `[PR: <what it does>](<url>)` and no subtask. Only those main ones go on the mission; other links go on their subtask. If you start background or dedicated sessions for subtasks, link each one to the mission and its subtask with `work_link_session` (its own thread id, plus `subtask`). Change the business state with `work_set_state` only when the work itself moves (for example, PR opened → FOLLOWING). Never use state to signal that you are waiting on Johan; that is tracked automatically. '"$CREATE_RULE"' (`work_create_mission`, then link). If the `agentic-work` tools are not available in this session, use the `aw` command in a terminal instead: same operations (`aw help`; `aw new <title>` creates a mission). Never drive the VS Code UI or ask for computer use to change work items. Don'"'"'t edit mission files directly.'
CLI_TEXT='Johan tracks his work with the `aw` command (run it with Bash; `aw help` lists everything). At the start of a task, run `aw find` or `aw list` to find the mission this task belongs to. If one clearly matches, run `aw link <mission>` once; your session id is picked up automatically. While working, record meaningful progress with `aw progress <mission> "<one line>"`, add or tick subtasks with `aw subtask` / `aw check`, clarify an unclear one with `aw rename <mission> --subtask "<current text>" "<new title>"` (when a subtask is about a PR, Jira issue or Teams message, add its URL: `aw subtask <mission> "<text>" --url <url>`, or later `aw ref <mission> <url> --subtask "<text>"`), and put long evidence in a note with `aw note <mission> <name.md>` (content on stdin). Attach the main pull requests of the mission (the ones that deliver it) to the mission itself with a short label, the same way its Jira issue is on it: `aw ref <mission> "[PR: <what it does>](<url>)"`. Only those main ones go on the mission; other links go on their subtask. If you start background or dedicated sessions for subtasks, link each one to the mission and its subtask (`aw link <mission> --subtask "<text>" --provider <p> --session <thread id>`). Change the business state with `aw state <mission> <STATE>` only when the work itself moves (for example, PR opened → FOLLOWING). Never use state to signal that you are waiting on Johan; that is tracked automatically. '"$CREATE_RULE"' (`aw new "<title>" --jira <KEY>` creates it and links your session). Don'"'"'t edit mission files directly; always go through `aw`.'
# Copilot runs `aw` in its terminal, but aw can't see a Copilot session id there.
COPILOT_TEXT="${CLI_TEXT/run it with Bash/run it in a terminal}"
COPILOT_TEXT="${COPILOT_TEXT/your session id is picked up automatically/aw cannot see your session id, so pass it: get it with get_current_session and add \`--session <id>\` to \`aw find\`, \`aw link\` and \`aw new\`}"
add_block "$HOME/.codex/AGENTS.md" "$MCP_TEXT"
add_block "$HOME/.copilot/copilot-instructions.md" "$COPILOT_TEXT"
if [ "$CLAUDE_OK" = 1 ]; then add_block "$HOME/.claude/CLAUDE.md" "$MCP_TEXT"; else add_block "$HOME/.claude/CLAUDE.md" "$CLI_TEXT"; fi
TARGETS=("$HOME/.codex/AGENTS.md" "$HOME/.copilot/copilot-instructions.md" "$HOME/.claude/CLAUDE.md")
echo "instructions added to: ${TARGETS[*]}"
echo "Done. Reload VS Code, then set 'agenticWork.root' to $ROOT if it asks. Backups: $BACKUPS"
