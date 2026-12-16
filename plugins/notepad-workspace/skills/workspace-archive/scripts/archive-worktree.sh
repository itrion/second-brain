#!/usr/bin/env bash
# Archives a worktree's context/ folder plus linked Copilot/Codex sessions in one shot.
# Consolidates workspace-archive SKILL.md Steps 1-9 into a single invocation so the
# calling agent only needs one terminal confirmation instead of one per step.
#
# Usage:
#   archive-worktree.sh <worktree-folder> [scope-description] [--ticket TICKET-ID] [--group NAME]
#
# <worktree-folder>    absolute path to worktrees/<name>/
# [scope-description]  3-4 word kebab-case label (already confirmed with the user
#                      by the calling agent). Defaults to the worktree name with
#                      the leading ticket ID stripped.
# --ticket TICKET-ID   override the auto-detected ticket ID (or force "none")
# --group NAME         archive group when no mission matches: work/archive/<NAME>/ (default: general;
#                      the client's group is in client.md, "Archive group for worktree archives")

set -euo pipefail

# macOS ships bash 3.2 (no associative arrays) — use a linear-search helper instead.
contains() {
  local needle="$1"; shift
  local item
  for item in "$@"; do [ "$item" = "$needle" ] && return 0; done
  return 1
}

WORKTREE_FOLDER="${1:?Usage: archive-worktree.sh <worktree-folder> [scope-description] [--ticket TICKET-ID]}"
shift || true

SCOPE_OVERRIDE=""
TICKET_OVERRIDE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --ticket)
      TICKET_OVERRIDE="$2"
      shift 2
      ;;
    --group)
      GROUP="$2"
      shift 2
      ;;
    *)
      SCOPE_OVERRIDE="$1"
      shift
      ;;
  esac
done

WORK_ROOT="${AGENTIC_WORK_ROOT:-$HOME/notepad/work}"
VSCODE_STORAGE="$HOME/Library/Application Support/Code/User/workspaceStorage"
CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"

# --- Step 1: locate the worktree ---
WORKSPACE_FILE=$(find "$WORKTREE_FOLDER" -maxdepth 1 -name "*.code-workspace" 2>/dev/null | head -1)
if [ -z "$WORKSPACE_FILE" ]; then
  echo "Could not locate a .code-workspace file in $WORKTREE_FOLDER" >&2
  exit 1
fi
WORKTREE_NAME=$(basename "$WORKTREE_FOLDER")
WS_FILENAME=$(basename "$WORKSPACE_FILE")

# --- Step 2: workspace birth date ---
CREATED=$(stat -f "%SB" -t "%Y-%m-%d" "$WORKSPACE_FILE" 2>/dev/null || date '+%Y-%m-%d')

# --- Step 3: ticket ID ---
if [ -n "$TICKET_OVERRIDE" ]; then
  TICKET="$TICKET_OVERRIDE"
  [ "$TICKET" = "none" ] && TICKET=""
else
  TICKET=$(echo "$WORKTREE_NAME" | grep -oE '[A-Z]+-[0-9]+' | head -1 || true)
  if [ -z "$TICKET" ]; then
    for repo in "$WORKTREE_FOLDER"/*/; do
      if git -C "$repo" rev-parse --git-dir &>/dev/null 2>&1; then
        BRANCH=$(git -C "$repo" branch --show-current 2>/dev/null)
        FOUND=$(echo "$BRANCH" | grep -oE '[A-Z]+-[0-9]+' | head -1 || true)
        [ -n "$FOUND" ] && TICKET="$FOUND" && break
      fi
    done
  fi
fi

# --- Compute archive name/path ---
SCOPE="$SCOPE_OVERRIDE"
if [ -z "$SCOPE" ]; then
  SCOPE=$(echo "$WORKTREE_NAME" | sed -E 's/^[A-Z]+-[0-9]+-?//')
fi
if [ -n "$TICKET" ]; then
  ARCHIVE_NAME="${CREATED}-${TICKET}-${SCOPE}"
else
  ARCHIVE_NAME="${CREATED}-${SCOPE}"
fi
# Destination: the mission whose Jira key matches the ticket, else the general work archive.
# (debugs/ is a read-only archive since 2026-12-11.)
MISSION=""
if [ -n "$TICKET" ] && command -v aw >/dev/null 2>&1; then
  MISSION=$(aw list --all --json 2>/dev/null | jq -r --arg t "$TICKET" '[.missions[] | select((.jira // []) | index($t))][0].id // empty' 2>/dev/null || true)
fi
if [ -n "$MISSION" ]; then DEST_ROOT="$WORK_ROOT/missions/$MISSION/archive"; else DEST_ROOT="$WORK_ROOT/archive/${GROUP:-general}"; fi
ARCHIVE_PATH="$DEST_ROOT/$ARCHIVE_NAME"

echo "Worktree folder  : $WORKTREE_FOLDER"
echo "Created          : $CREATED"
echo "Ticket           : ${TICKET:-none}"
echo "Archive name     : $ARCHIVE_NAME"
echo "Mission          : ${MISSION:-none (general work archive)}"
echo "Archive path     : $ARCHIVE_PATH"
echo ""

# --- Step 4: copy context/ as-is ---
CONTEXT_DIR="$WORKTREE_FOLDER/context"
if [ ! -d "$CONTEXT_DIR" ]; then
  echo "No context/ folder found in $WORKTREE_FOLDER" >&2
  exit 1
fi
mkdir -p "$ARCHIVE_PATH"
cp -R "$CONTEXT_DIR"/. "$ARCHIVE_PATH/"
COUNT=$(find "$ARCHIVE_PATH" \
  \( -path "$ARCHIVE_PATH/copilot" -o -path "$ARCHIVE_PATH/codex" \) -prune \
  -o -type f -print | wc -l | tr -d ' ')
echo "Archived $COUNT context files"

# --- Step 7: discover Copilot sessions ---
HASH_SESSIONS=()
if [ -d "$VSCODE_STORAGE" ]; then
  while IFS= read -r -d '' f; do
    if grep -qlF "$WS_FILENAME" "$f" 2>/dev/null; then
      HASH_SESSIONS+=("$f")
    fi
  done < <(find "$VSCODE_STORAGE" \
    \( -path "*/chatSessions/*.jsonl" -o -path "*/chatEditingSessions/*/state.json" \) \
    -type f -print0 2>/dev/null)
fi

MANUAL_SESSIONS=()
STAGING_FILE="$CONTEXT_DIR/.archive-sessions"
if [ -f "$STAGING_FILE" ]; then
  while IFS= read -r line; do
    [[ "$line" =~ ^# ]] && continue
    [[ -z "${line// }" ]] && continue
    sid=$(echo "$line" | awk '{print $1}')
    while IFS= read -r -d '' f; do
      MANUAL_SESSIONS+=("$f")
    done < <(find "$VSCODE_STORAGE" -name "$sid" -print0 2>/dev/null)
  done < "$STAGING_FILE"
fi
if [ -d "$VSCODE_STORAGE" ]; then
  while IFS= read -r -d '' f; do
    if head -c 512 "$f" 2>/dev/null | grep -qE '"title"\s*:\s*"\[(archive|ops)\]'; then
      MANUAL_SESSIONS+=("$f")
    fi
  done < <(find "$VSCODE_STORAGE" -path "*/chatSessions/*.jsonl" -print0 2>/dev/null)
fi

ALL_SESSIONS=()
for f in "${HASH_SESSIONS[@]:-}" "${MANUAL_SESSIONS[@]:-}"; do
  [ -z "$f" ] && continue
  contains "$f" "${ALL_SESSIONS[@]:-}" || ALL_SESSIONS+=("$f")
done

COPILOT_RAW="$ARCHIVE_PATH/copilot/raw"
mkdir -p "$COPILOT_RAW"
INDEX_FILE="$ARCHIVE_PATH/copilot/copilot-session-index.md"
{
  echo "# Copilot Session Index"
  echo ""
  echo "Generated : $(date '+%Y-%m-%d')"
  echo "Archive   : $ARCHIVE_NAME"
  echo "Ticket    : ${TICKET:-n/a}"
  echo "Sessions  : ${#ALL_SESSIONS[@]}"
  echo ""
  if [ ${#ALL_SESSIONS[@]} -eq 0 ]; then
    echo "> No Copilot sessions matched this worktree."
  else
    for session_file in "${ALL_SESSIONS[@]}"; do
      ws_hash=$(echo "$session_file" | sed "s|$VSCODE_STORAGE/||" | cut -d'/' -f1 | cut -c1-8)
      parent_dir=$(basename "$(dirname "$session_file")")
      if [[ "$(basename "$session_file")" == "state.json" ]]; then
        safe_name="${ws_hash}-${parent_dir}-state.json"
      else
        safe_name="${ws_hash}-$(basename "$session_file")"
      fi
      cp "$session_file" "$COPILOT_RAW/$safe_name"

      match_class="content-match"
      for h in "${HASH_SESSIONS[@]:-}"; do [[ "$h" == "$session_file" ]] && match_class="workspace-hash" && break; done
      for m in "${MANUAL_SESSIONS[@]:-}"; do [[ "$m" == "$session_file" ]] && match_class="manual-flag" && break; done

      echo "## $safe_name"
      echo ""
      echo "- **Source:** \`$session_file\`"
      echo "- **Match class:** $match_class"
      echo "- **Archived as:** \`copilot/raw/$safe_name\`"
      echo ""
    done
  fi
} > "$INDEX_FILE"
echo "Copied ${#ALL_SESSIONS[@]} Copilot session files"

# --- Step 8c: discover + copy Codex sessions ---
CODEX_ROLLOUTS=()
CODEX_SESSIONS=()
CODEX_MANUAL_IDS=()
CODEX_INDEX="$CODEX_HOME/session_index.jsonl"
if [ -d "$CODEX_HOME" ] && command -v jq >/dev/null 2>&1; then
  for root in "$CODEX_HOME/sessions" "$CODEX_HOME/archived_sessions"; do
    [ -d "$root" ] || continue
    while IFS= read -r -d '' rollout; do
      CODEX_ROLLOUTS+=("$rollout")
    done < <(find "$root" -type f -name 'rollout-*.jsonl' -print0 2>/dev/null)
  done

  for rollout in "${CODEX_ROLLOUTS[@]:-}"; do
    [ -z "$rollout" ] && continue
    meta=$(head -n 1 "$rollout" | jq -cer 'select(.type == "session_meta") | .payload | {id, cwd}' 2>/dev/null) || continue
    session_id=$(printf '%s' "$meta" | jq -r '.id')
    cwd=$(printf '%s' "$meta" | jq -r '.cwd // empty')
    if [[ "$cwd" == "$WORKTREE_FOLDER" || "$cwd" == "$WORKTREE_FOLDER/"* ]]; then
      CODEX_SESSIONS+=("$rollout|$session_id")
    fi
  done

  if [ -f "$STAGING_FILE" ]; then
    while IFS= read -r line; do
      [[ "$line" =~ ^# || -z "${line// }" ]] && continue
      requested_id=$(echo "$line" | awk '{print $1}')
      for rollout in "${CODEX_ROLLOUTS[@]:-}"; do
        [ -z "$rollout" ] && continue
        session_id=$(head -n 1 "$rollout" | jq -r 'select(.type == "session_meta") | .payload.id // empty' 2>/dev/null)
        if [[ "$(basename "$rollout")" == "$requested_id" || "$session_id" == "$requested_id" ]]; then
          CODEX_SESSIONS+=("$rollout|$session_id")
          CODEX_MANUAL_IDS+=("$session_id")
        fi
      done
    done < "$STAGING_FILE"
  fi

  if [ -f "$CODEX_INDEX" ]; then
    while IFS= read -r session_id; do
      title=$(jq -r --arg id "$session_id" 'select(.id == $id) | .thread_name // empty' "$CODEX_INDEX" | tail -1)
      [[ "$title" =~ ^\[(archive|ops)\] ]] || continue
      for rollout in "${CODEX_ROLLOUTS[@]:-}"; do
        [ -z "$rollout" ] && continue
        rollout_id=$(head -n 1 "$rollout" | jq -r 'select(.type == "session_meta") | .payload.id // empty' 2>/dev/null)
        if [[ "$rollout_id" == "$session_id" ]]; then
          CODEX_SESSIONS+=("$rollout|$session_id")
          CODEX_MANUAL_IDS+=("$session_id")
        fi
      done
    done < <(jq -r '.id // empty' "$CODEX_INDEX")
  fi
fi

CODEX_UNIQUE=()
SEEN_CODEX_IDS=()
for entry in "${CODEX_SESSIONS[@]:-}"; do
  [ -z "$entry" ] && continue
  session_id="${entry##*|}"
  contains "$session_id" "${SEEN_CODEX_IDS[@]:-}" || { CODEX_UNIQUE+=("$entry"); SEEN_CODEX_IDS+=("$session_id"); }
done

CODEX_RAW="$ARCHIVE_PATH/codex/raw"
mkdir -p "$CODEX_RAW"
CODEX_INDEX_FILE="$ARCHIVE_PATH/codex/codex-session-index.md"
{
  echo "# Codex Session Index"
  echo ""
  echo "Generated : $(date '+%Y-%m-%d')"
  echo "Archive   : $ARCHIVE_NAME"
  echo "Ticket    : ${TICKET:-n/a}"
  echo "Sessions  : ${#CODEX_UNIQUE[@]}"
  echo ""
  if [ ${#CODEX_UNIQUE[@]} -eq 0 ]; then
    echo "> No Codex sessions matched this worktree."
  else
    for entry in "${CODEX_UNIQUE[@]}"; do
      rollout="${entry%%|*}"
      session_id="${entry##*|}"
      cp "$rollout" "$CODEX_RAW/$(basename "$rollout")"
      meta=$(head -n 1 "$rollout" | jq -c '.payload')
      title=''
      [ -f "$CODEX_INDEX" ] && title=$(jq -r --arg id "$session_id" 'select(.id == $id) | .thread_name // empty' "$CODEX_INDEX" | tail -1)
      match_class='worktree-cwd'
      for id in "${CODEX_MANUAL_IDS[@]:-}"; do [[ "$id" == "$session_id" ]] && match_class='manual-flag' && break; done
      echo "## $(basename "$rollout")"
      echo ""
      echo "- **Session ID:** \`$session_id\`"
      echo "- **Source:** \`$rollout\`"
      echo "- **Timestamp:** $(printf '%s' "$meta" | jq -r '.timestamp // "n/a"')"
      echo "- **CWD:** \`$(printf '%s' "$meta" | jq -r '.cwd // "n/a"')\`"
      echo "- **Originator:** $(printf '%s' "$meta" | jq -r '.source // "n/a"')"
      [ -n "$title" ] && echo "- **Thread title:** $title"
      echo "- **Match class:** $match_class"
      echo "- **Archived as:** \`codex/raw/$(basename "$rollout")\`"
      echo ""
    done
  fi
} > "$CODEX_INDEX_FILE"
echo "Copied ${#CODEX_UNIQUE[@]} Codex rollouts"

# --- Step 9: report ---
echo ""
echo "Session archived to: $ARCHIVE_PATH"
echo ""
echo "Context files:"
ls "$ARCHIVE_PATH" | grep -Ev '^(copilot|codex)$'
echo ""
echo "Copilot artifacts:"
ls "$COPILOT_RAW"
echo ""
echo "Codex artifacts:"
ls "$CODEX_RAW"
echo ""
if [ -n "$MISSION" ]; then
  aw progress "$MISSION" "Archived worktree $WORKTREE_NAME to archive/$ARCHIVE_NAME (context + ${#CODEX_UNIQUE[@]} Codex rollouts)" >/dev/null 2>&1 \
    && echo "Logged on mission: $MISSION" || echo "Could not log on mission $MISSION (aw failed); archive is still complete."
fi
echo "You can now safely run worktree cleanup."
