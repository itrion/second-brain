---
name: workspace-archive
description: 'Archive the current worktree context/ folder plus relevant GitHub Copilot and Codex sessions into the matching mission under ~/notepad/work/ (or ~/notepad/work/archive/<group>/ when no mission matches) before cleaning up or removing the worktree. Copies context as-is and archives matched sessions by provider. Use when: "archive this session", "archive the worktree", "clean up the worktree", or before running repo-setup-worktree for a merged worktree.'
argument-hint: "Optional: scope description override (3-4 words, kebab-case). Pass --session-id <id> or --ticket <id> to include non-worktree sessions explicitly. Destination is the mission whose Jira key matches the ticket (work/missions/<id>/archive/), else work/archive/<group>/ (pass --group with the archive group from client.md)."
---

# Workspace Archive

Copies the contents of the worktree `context/` folder — as-is, full tree, no flattening, no renaming — into a dated archive folder, then discovers relevant GitHub Copilot and Codex sessions. Provider artifacts stay in separate `copilot/` and `codex/` subfolders, preserving durable work-session evidence before the worktree is torn down.

## Destination

- If the ticket matches a mission's `jira` key in `~/notepad/work/` (looked up with `aw list --all --json`), the archive goes to `~/notepad/work/missions/<mission>/archive/<archive-name>/` and the script logs a progress line on that mission with `aw progress`.
- Otherwise it goes to `~/notepad/work/archive/<group>/<archive-name>/`. Pass `--group <name>` with the archive group from `client.md` ("Archive group for worktree archives"); without it the group is `general`.
- `~/notepad/debugs/` is a read-only archive since 2026-12-11; older archives stay there and are not moved.
- Archive folders are bulk evidence copies, so the script writes them directly. It never edits `mission.md` or `inbox.md`; those change only through the work service.

## Archive Name Format

```
YYYY-MM-DD[-TICKET-ID]-short-scope-description
```

| Segment                   | Source                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `YYYY-MM-DD`              | Birth date of the `.code-workspace` file                                                              |
| `TICKET-ID`               | Ticket prefix found in the worktree folder name or git branch (e.g. `ABC-411969`). Omitted when none. |
| `short-scope-description` | 3–4 word kebab-case label derived from the worktree folder name, confirmed with user                  |

**Examples:**

```
2026-04-01-ABC-411969-connect-jira-spaces/   ← worktree with ticket
  exploration.md
  plan.md
  test-queries.sql
  ABC-411969-connect-jira-spaces/
    goal.md
  working/
    test-queries.sh
  copilot/
    raw/
      a1b2c3-chatSessions-session-xyz.jsonl
      a1b2c3-chatEditingSessions-state.json
    copilot-session-index.md
  codex/
    raw/
      rollout-2026-04-01T10-00-00-<session-id>.jsonl
    codex-session-index.md

2026-04-06-jira-space-tests/                 ← worktree without ticket
  ci-cd-failures.txt
  failure-analysis.txt
  jira-space-tests.md
  queries.sql
  stack-traces.txt
  copilot/
    raw/
    copilot-session-index.md    ← "no sessions matched" note
  codex/
    raw/
    codex-session-index.md      ← "no sessions matched" note
```

The contents of `context/` are copied into the archive folder **as-is** — the full
tree, including subdirectories (`<feature>/goal.md`, `working/`, ad-hoc test
scripts, dotfiles) — with no flattening and no renaming. Provider artifacts always
land under their own `copilot/` or `codex/` directory — never mixed with context content.

---

## Session Coverage

Two classes of sessions are archived for each provider. Only matching or explicitly flagged sessions are included — **not** every global Copilot or Codex session.

### Class 1 — Automatic: worktree-linked sessions

Sessions are auto-included via a single targeted pass:

| Pass | Heuristic                       | Detection method                                                                                                                                                                                 |
| ---- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Workspace filename content-grep | Grep all `chatSessions/*.jsonl` and `chatEditingSessions/*/state.json` files for the sub-workspace `.code-workspace` **filename** — captures sub-workspace AND bootstrapper sessions in one pass |

> **Why content-grep, not hash-based collection?** The hash approach finds the storage directory for the sub-workspace via `workspace.json`, then collects ALL files under it — including every `chatEditingSessions/state.json` from unrelated Copilot Edits work and other chats from that window, inflating results to 10+. Content-grep on the workspace filename yields only sessions that explicitly reference this worktree (typically 2–4), and naturally picks up the `/start` bootstrapper session from the root workspace because that session echoes the workspace file path.

### Codex automatic matching

Codex rollouts are auto-included only when the first `session_meta` record identifies a `payload.cwd` that is exactly the worktree folder or one of its descendants. This retains the main worktree session and subagent sessions while excluding unrelated conversations that merely mention the worktree name.

> **Do not use a full-content worktree-name grep for automatic Codex matching.** A conversation can discuss an archived worktree from any directory, producing false positives. The `session_meta.payload.cwd` is the authoritative worktree linkage.

### Class 2 — Manual: explicitly flagged sessions

Non-worktree sessions worth preserving can be included via any of:

| Method                      | Format                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| CLI arg `--session-id <id>` | Copilot filename, Codex rollout filename, or Codex session UUID                                           |
| CLI arg `--ticket <id>`     | Includes all sessions containing that ticket ID anywhere in their content (manual-only, both providers)   |
| Title prefix                | Session whose title begins with `[archive]` or `[ops]`; for Codex, resolves `thread_name` in `session_index.jsonl` |
| Staging file                | `context/.archive-sessions` — a Copilot filename, Codex rollout filename, or Codex session UUID per line; `#` lines are comments |

**Staging file format (`context/.archive-sessions`):**

```
# Sessions to explicitly include regardless of worktree match
session-abc12345-def.jsonl       # ABC-418000 auth discussion
a9f3c2d1-state.json              # Copilot ops: prod outage root cause
019cf6ab-ef85-7b21-a74a-7946da69a20a  # Codex session UUID
```

Both classes are additive: automatic matches + all manual flags = final session set.

---

## Running the Archive

**Run the whole procedure as a single script invocation** — `scripts/archive-worktree.sh` performs
Steps 1–9 below in one shot (resolve worktree, compute archive name, copy `context/`, discover and
copy Copilot/Codex sessions, write both indexes, report). Calling it once instead of running each
step as a separate terminal command avoids a confirmation prompt per step.

```bash
# 1. Derive the worktree folder, then confirm the scope description with the user
#    in chat (not via a terminal prompt) before running the script — see "Archive
#    Name Format" above.
# 2. Run the script once with the confirmed scope:
bash <SKILL_DIR>/scripts/archive-worktree.sh <worktree-folder> <scope-description>

# Optional: override the auto-detected ticket ID
bash <SKILL_DIR>/scripts/archive-worktree.sh <worktree-folder> <scope-description> --ticket ABC-12345 --group <group from client.md>
```

Manual session inclusion (`--session-id`, `context/.archive-sessions`, `[archive]`/`[ops]` title
prefixes) is still honored — the script reads the same staging file and title-prefix conventions
described in Session Coverage above.

The numbered steps below document exactly what the script does, for reference when debugging a
mismatch or when a step needs to run standalone (e.g. re-running just the Codex discovery pass).

---

## Procedure

### Step 1 — Locate the worktree folder

The directory layout is always:

```
<working-home>/
  worktrees/
    <worktree-name>/          ← WORKTREE FOLDER
      <worktree-name>.code-workspace
      context/                ← what we are archiving
      backend/
      frontend/
      ...
```

Derive the worktree folder from the open workspace session. All workspace folders (`context/`, `backend/`, `frontend/`, etc.) share the same parent — that IS the worktree folder:

```bash
# All open workspace folders share the same parent = the worktree folder.
# Read any one workspace folder path from the session context.
WORKTREE_FOLDER=$(dirname "<any-open-workspace-folder>")

# Confirm by finding the .code-workspace file
WORKSPACE_FILE=$(find "$WORKTREE_FOLDER" -maxdepth 1 -name "*.code-workspace" 2>/dev/null | head -1)

if [ -z "$WORKSPACE_FILE" ]; then
  echo "Could not locate the worktree folder. Check the session workspace paths."
  exit 1
fi

WORKTREE_NAME=$(basename "$WORKTREE_FOLDER")

# The root workspace is two levels up: worktrees/<feature>/ → project-root/
ROOT_WORKSPACE_FILE=$(find "$WORKTREE_FOLDER/../.." -maxdepth 1 -name "*.code-workspace" 2>/dev/null | head -1)

echo "Worktree folder  : $WORKTREE_FOLDER"
echo "Worktree name    : $WORKTREE_NAME"
echo "Root workspace   : ${ROOT_WORKSPACE_FILE:-not found}"
```

---

### Step 2 — Get the workspace creation date

```bash
CREATED=$(stat -f "%SB" -t "%Y-%m-%d" "$WORKSPACE_FILE" 2>/dev/null)
echo "Created: $CREATED"
```

> On macOS APFS the birth date is reliable. If it returns today's date on what appears to be an older worktree, ask the user to confirm or supply the date manually.

---

### Step 3 — Extract the ticket ID (if any)

```bash
TICKET=$(echo "$WORKTREE_NAME" | grep -oE '[A-Z]+-[0-9]+' | head -1)

if [ -z "$TICKET" ]; then
  for repo in "$WORKTREE_FOLDER"/*/; do
    if git -C "$repo" rev-parse --git-dir &>/dev/null 2>&1; then
      BRANCH=$(git -C "$repo" branch --show-current 2>/dev/null)
      FOUND=$(echo "$BRANCH" | grep -oE '[A-Z]+-[0-9]+' | head -1)
      [ -n "$FOUND" ] && TICKET="$FOUND" && break
    fi
  done
fi

echo "Ticket: ${TICKET:-none}"
```

---

### Step 4 — Copy `context/` into the archive as-is

Copy the **contents** of `context/` into the archive folder as-is — full tree,
no flattening, no renaming. Every file and subdirectory under `context/`
(goal file, `working/` scratch, ad-hoc test scripts, `.archive-sessions`, etc.)
is preserved exactly where it sits, so the archive mirrors the worktree's
`context/` layout.

```bash
CONTEXT_DIR="$WORKTREE_FOLDER/context"

if [ ! -d "$CONTEXT_DIR" ]; then
  echo "No context/ folder found in $WORKTREE_FOLDER"
  exit 1
fi

mkdir -p "$ARCHIVE_PATH"

# Copy the contents of context/ as-is, including dotfiles, subdirectories, and
# empty directories — the archive mirrors the worktree's context/ layout exactly.
cp -R "$CONTEXT_DIR"/. "$ARCHIVE_PATH/"

COUNT=$(find "$ARCHIVE_PATH" \
  \( -path "$ARCHIVE_PATH/copilot" -o -path "$ARCHIVE_PATH/codex" \) -prune \
  -o -type f -print | wc -l | tr -d ' ')
echo "Archived $COUNT context files to $ARCHIVE_PATH"
```

> `cp` is used for context files too — the worktree is torn down explicitly by the
> following cleanup step, not by this skill. Never flatten or rename context content;
> the verbatim layout keeps the archive readable alongside the original worktree.

---

### Step 7 — Discover relevant GitHub Copilot sessions

Collect VS Code Copilot session files from local storage. Run one content-grep pass, then apply manual flags.

#### Variables needed from earlier steps

```bash
VSCODE_STORAGE="$HOME/Library/Application Support/Code/User/workspaceStorage"

# Sub-workspace filename (no path — avoids URL-encoding issues)
WS_FILENAME="$(basename "$WORKSPACE_FILE")"  # e.g. ABC-418685-persist-acceptance-criteria.code-workspace
```

#### Pass 1 — workspace filename content-grep

Grep every session file for the sub-workspace `.code-workspace` filename. This is more precise
than hash-based collection, which includes all editing sessions and unrelated chats that
happen to share the same VS Code window hash (yielding 10+ files instead of 2–4).

The `/start` bootstrapper session (which ran in the root workspace window) is also captured
here because that session echoes the new workspace file path during worktree creation.

```bash
HASH_SESSIONS=()
while IFS= read -r -d '' f; do
  if grep -qlF "$WS_FILENAME" "$f" 2>/dev/null; then
    HASH_SESSIONS+=("$f")
  fi
done < <(find "$VSCODE_STORAGE" \
  \( -path "*/chatSessions/*.jsonl" \
     -o -path "*/chatEditingSessions/*/state.json" \) \
  -type f -print0 2>/dev/null)

echo "Sessions matched : ${#HASH_SESSIONS[@]}"  # expect 2–4
```

#### Pass 2 — manual flags

```bash
MANUAL_SESSIONS=()

# Staging file: context/.archive-sessions
STAGING_FILE="$WORKTREE_FOLDER/context/.archive-sessions"
if [ -f "$STAGING_FILE" ]; then
  while IFS= read -r line; do
    [[ "$line" =~ ^# ]] && continue          # skip comments
    [[ -z "${line// }" ]] && continue         # skip blank lines
    sid=$(echo "$line" | awk '{print $1}')    # filename before any inline comment
    while IFS= read -r -d '' f; do
      [[ "$(basename "$f")" == "$sid" ]] && MANUAL_SESSIONS+=("$f")
    done < <(find "$VSCODE_STORAGE" -name "$sid" -print0 2>/dev/null)
  done < "$STAGING_FILE"
fi

# [archive] / [ops] title-prefix sessions — scan jsonl first lines for a title field
while IFS= read -r -d '' f; do
  if head -c 512 "$f" 2>/dev/null | grep -qE '"title"\s*:\s*"\[(archive|ops)\]'; then
    MANUAL_SESSIONS+=("$f")
  fi
done < <(find "$VSCODE_STORAGE" -path "*/chatSessions/*.jsonl" -print0 2>/dev/null)

# CLI: --session-id <filename> (agent resolves from skill arguments)
# CLI: --ticket <ID>  — run a separate provider-specific content search
# Example (if --session-id session-abc.jsonl was passed as EXPLICIT_SESSION_ID):
# [ -n "$EXPLICIT_SESSION_ID" ] && while IFS= read -r -d '' f; do
#   [[ "$(basename "$f")" == "$EXPLICIT_SESSION_ID" ]] && MANUAL_SESSIONS+=("$f")
# done < <(find "$VSCODE_STORAGE" -name "$EXPLICIT_SESSION_ID" -print0 2>/dev/null)

echo "Manually flagged sessions: ${#MANUAL_SESSIONS[@]}"
```

#### Combine and deduplicate

```bash
# Merge Pass 1 + manual flags into a single deduplicated list
ALL_SESSIONS=()
declare -A SEEN_SESSIONS
for f in "${HASH_SESSIONS[@]}" "${MANUAL_SESSIONS[@]}"; do
  [[ -z "${SEEN_SESSIONS[$f]}" ]] && ALL_SESSIONS+=("$f") && SEEN_SESSIONS["$f"]=1
done

echo "Total unique Copilot session files: ${#ALL_SESSIONS[@]}"
```

---

### Step 8 — Copy Copilot artifacts into the archive

> **Copy only — never move or delete.** Session files must stay in their original `workspaceStorage` location so VS Code and GitHub Copilot Chat can continue reading session history and display it in the UI. `cp` is used throughout; `mv` and `rm` on session files are prohibited.

#### 8a — Copy raw session files

Construct a stable filename from the workspaceStorage hash and original filename so archives from different hashes never collide.

```bash
COPILOT_RAW="$ARCHIVE_PATH/copilot/raw"
mkdir -p "$COPILOT_RAW"

ARCHIVED_FILES=()
for session_file in "${ALL_SESSIONS[@]}"; do
  # Extract the workspace hash (second path component after workspaceStorage/)
  ws_hash=$(echo "$session_file" \
    | sed "s|$VSCODE_STORAGE/||" \
    | cut -d'/' -f1 \
    | cut -c1-8)   # first 8 chars of hash is enough for uniqueness

  # Include the parent session ID for state.json files to avoid collisions
  # (multiple chatEditingSessions each have a state.json with the same basename)
  parent_dir=$(basename "$(dirname "$session_file")")
  if [[ "$(basename "$session_file")" == "state.json" ]]; then
    safe_name="${ws_hash}-${parent_dir}-state.json"
  else
    safe_name="${ws_hash}-$(basename "$session_file")"
  fi

  cp "$session_file" "$COPILOT_RAW/$safe_name"   # cp — original is left intact
  ARCHIVED_FILES+=("$safe_name")
done

echo "Copied ${#ARCHIVED_FILES[@]} session files to $COPILOT_RAW"
```

#### 8b — Write `copilot-session-index.md`

Create a machine-readable index listing every archived session with its source path and match reason.

```bash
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
      ws_hash=$(echo "$session_file" \
        | sed "s|$VSCODE_STORAGE/||" \
        | cut -d'/' -f1 \
        | cut -c1-8)
      parent_dir=$(basename "$(dirname "$session_file")")
      if [[ "$(basename "$session_file")" == "state.json" ]]; then
        safe_name="${ws_hash}-${parent_dir}-state.json"
      else
        safe_name="${ws_hash}-$(basename "$session_file")"
      fi

      # Determine match class
      match_class="content-match"
      for h in "${HASH_SESSIONS[@]}"; do [[ "$h" == "$session_file" ]] && match_class="workspace-hash" && break; done
      for m in "${MANUAL_SESSIONS[@]}"; do [[ "$m" == "$session_file" ]] && match_class="manual-flag" && break; done

      echo "## $safe_name"
      echo ""
      echo "- **Source:** \`$session_file\`"
      echo "- **Match class:** $match_class"
      echo "- **Archived as:** \`copilot/raw/$safe_name\`"
      echo ""
    done
  fi
} > "$INDEX_FILE"

echo "Written: $INDEX_FILE"
```

#### 8c — Discover, copy, and index Codex artifacts

> **Copy only — never move or delete.** Codex rollouts must remain in their original active or archived store. Automatic matching uses only the first `session_meta` record's `payload.cwd`; content search is reserved for an explicit `--ticket` manual request.

```bash
CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
CODEX_INDEX="$CODEX_HOME/session_index.jsonl"
CODEX_ROLLOUTS=()
CODEX_SESSIONS=()       # source-path|session-id
CODEX_MANUAL_IDS=()

# Active sessions are date-nested; archived sessions are flat.
for root in "$CODEX_HOME/sessions" "$CODEX_HOME/archived_sessions"; do
  [ -d "$root" ] || continue
  while IFS= read -r -d '' rollout; do
    CODEX_ROLLOUTS+=("$rollout")
  done < <(find "$root" -type f -name 'rollout-*.jsonl' -print0 2>/dev/null)
done

# CWD is the authoritative worktree link. It includes subagent sessions without
# including unrelated conversations that merely mention the worktree name.
for rollout in "${CODEX_ROLLOUTS[@]}"; do
  meta=$(head -n 1 "$rollout" | jq -cer 'select(.type == "session_meta") | .payload | {id, cwd}' 2>/dev/null) || continue
  session_id=$(printf '%s' "$meta" | jq -r '.id')
  cwd=$(printf '%s' "$meta" | jq -r '.cwd // empty')
  if [[ "$cwd" == "$WORKTREE_FOLDER" || "$cwd" == "$WORKTREE_FOLDER/"* ]]; then
    CODEX_SESSIONS+=("$rollout|$session_id")
  fi
done

# The shared staging file accepts Codex rollout names and session UUIDs too.
if [ -f "$STAGING_FILE" ]; then
  while IFS= read -r line; do
    [[ "$line" =~ ^# || -z "${line// }" ]] && continue
    requested_id=$(echo "$line" | awk '{print $1}')
    for rollout in "${CODEX_ROLLOUTS[@]}"; do
      session_id=$(head -n 1 "$rollout" | jq -r 'select(.type == "session_meta") | .payload.id // empty' 2>/dev/null)
      if [[ "$(basename "$rollout")" == "$requested_id" || "$session_id" == "$requested_id" ]]; then
        CODEX_SESSIONS+=("$rollout|$session_id")
        CODEX_MANUAL_IDS+=("$session_id")
      fi
    done
  done < "$STAGING_FILE"
fi

# Resolve [archive] and [ops] Codex thread names through session_index.jsonl.
if [ -f "$CODEX_INDEX" ]; then
  while IFS= read -r session_id; do
    title=$(jq -r --arg id "$session_id" 'select(.id == $id) | .thread_name // empty' "$CODEX_INDEX" | tail -1)
    [[ "$title" =~ ^\[(archive|ops)\] ]] || continue
    for rollout in "${CODEX_ROLLOUTS[@]}"; do
      rollout_id=$(head -n 1 "$rollout" | jq -r 'select(.type == "session_meta") | .payload.id // empty' 2>/dev/null)
      if [[ "$rollout_id" == "$session_id" ]]; then
        CODEX_SESSIONS+=("$rollout|$session_id")
        CODEX_MANUAL_IDS+=("$session_id")
      fi
    done
  done < <(jq -r '.id // empty' "$CODEX_INDEX")
fi

# CLI --session-id accepts a Codex rollout filename or UUID. CLI --ticket may
# content-search CODEX_ROLLOUTS only when the developer explicitly asks for it.
# Deduplicate by UUID, retaining the first source if active and archived copies exist.
CODEX_UNIQUE=()
declare -A SEEN_CODEX_IDS
for entry in "${CODEX_SESSIONS[@]}"; do
  session_id="${entry##*|}"
  [[ -z "${SEEN_CODEX_IDS[$session_id]}" ]] && CODEX_UNIQUE+=("$entry") && SEEN_CODEX_IDS["$session_id"]=1
done

CODEX_RAW="$ARCHIVE_PATH/codex/raw"
mkdir -p "$CODEX_RAW"
for entry in "${CODEX_UNIQUE[@]}"; do
  rollout="${entry%%|*}"
  cp "$rollout" "$CODEX_RAW/$(basename "$rollout")"
done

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
      meta=$(head -n 1 "$rollout" | jq -c '.payload')
      title=''
      [ -f "$CODEX_INDEX" ] && title=$(jq -r --arg id "$session_id" 'select(.id == $id) | .thread_name // empty' "$CODEX_INDEX" | tail -1)
      match_class='worktree-cwd'
      for id in "${CODEX_MANUAL_IDS[@]}"; do [[ "$id" == "$session_id" ]] && match_class='manual-flag' && break; done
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

echo "Copied ${#CODEX_UNIQUE[@]} Codex rollouts to $CODEX_RAW"
echo "Written: $CODEX_INDEX_FILE"
```

The Codex index is always written, including a `> No Codex sessions matched this worktree.` note when empty. It records the session ID, original source path, `session_meta.payload.timestamp`, `cwd`, `source`, match class (`worktree-cwd` or `manual-flag`), archived relative path, and optional thread title resolved from `session_index.jsonl`.

This skill stops at raw provider archival plus `copilot/copilot-session-index.md` and `codex/codex-session-index.md` to keep archive runs cheap and deterministic. If a human-readable session summary is needed later, derive it from the archived raw files as a separate follow-up step.

---

### Step 9 — Report

```bash
echo ""
echo "Session archived to: $ARCHIVE_PATH"
echo ""
echo "Context files:"
ls "$ARCHIVE_PATH" --ignore=copilot --ignore=codex 2>/dev/null || ls "$ARCHIVE_PATH" | grep -Ev '^(copilot|codex)$'
echo ""
echo "Copilot artifacts:"
ls "$ARCHIVE_PATH/copilot/"
echo ""
echo "Codex artifacts:"
ls "$ARCHIVE_PATH/codex/"
echo ""
echo "You can now safely run worktree cleanup."
```
