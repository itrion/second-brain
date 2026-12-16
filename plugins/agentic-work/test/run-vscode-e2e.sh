#!/usr/bin/env bash
# End-to-end test in an isolated VS Code instance (own profile and extensions dir, so your
# normal VS Code is untouched). Uses a fake HOME for session stores.
# Usage: bash test/run-vscode-e2e.sh [scratch-dir]
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
W="${1:-$(mktemp -d /tmp/aw-e2e-XXXX)}"
rm -rf "$W"; mkdir -p "$W/root" "$W/home" "$W/profile/User" "$W/exts"

# Fake Codex session whose branch carries the Jira key the test mission will get.
SID="01a2654a-4276-7110-a34b-98eed3e4f79a"
R="$W/home/.codex/sessions/2026/12/11/rollout-2026-12-11T14-00-00-$SID.jsonl"
mkdir -p "$(dirname "$R")"
NOW=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
cat >"$R" <<EOF
{"timestamp":"$NOW","type":"session_meta","payload":{"id":"$SID","cwd":"/w/ABC-436412-json","originator":"Codex Desktop","source":"vscode","git":{"branch":"fix/ABC-436412-json-block"}}}
{"timestamp":"$NOW","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Investigate the markdown json block bug"}]}}
{"timestamp":"$NOW","type":"event_msg","payload":{"type":"task_started"}}
{"timestamp":"$NOW","type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Root cause found in the fence parser. Should I open a PR?"}}
EOF
# Attention baseline before the fake turn, so it counts as new.
mkdir -p "$W/home/.local/state/agentic-work"

echo '{"security.workspace.trust.enabled": false, "workbench.startupEditor": "none", "update.mode": "none", "extensions.autoCheckUpdates": false, "agenticWork.notify": false}' >"$W/profile/User/settings.json"

export AGENTIC_WORK_ROOT="$W/root"
export AGENTIC_WORK_HOME="$W/home"
export AGENTIC_WORK_SELFTEST="$W/result.json"
export AGENTIC_NODE="$(command -v node)"
# Baseline the attention clock 1 minute in the past by pre-creating service state.
node --input-type=module -e "
import { servicePaths } from '$HERE/service/client.mjs';
import fs from 'node:fs';
const { dir } = servicePaths('$W/root', '$W/home');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(dir + '/state.json', JSON.stringify({ attentionSince: Date.now() - 60000, acks: {} }));
"
code --user-data-dir "$W/profile" --extensions-dir "$W/exts" --extensionDevelopmentPath "$HERE/extension" \
  --new-window --disable-workspace-trust "$W/root" >/dev/null 2>&1 &

for _ in $(seq 1 120); do [ -f "$W/result.json" ] && break; sleep 1; done
if [ -f "$W/result.json" ]; then cat "$W/result.json"; else echo "NO RESULT after 120s (scratch: $W)"; fi
# Always close this test instance, even when the self-test failed or hung.
for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -f "$W/profile" >/dev/null || break; sleep 1; done
pkill -f "$W/profile" 2>/dev/null || true; sleep 2
pkill -9 -f "$W/profile" 2>/dev/null || true
pkill -f -- "--root $W/root" 2>/dev/null || true # the test's own work service
