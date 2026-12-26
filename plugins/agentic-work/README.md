# Agentic Work — iteration one

Text-first work items (inbox + mission folders in Markdown) with a live index of agent sessions across Claude, Codex and Copilot. A single-writer service lets agents update work items without ever clashing with what you're typing.

Background: [spike findings](../agentic-work-spike/findings.md) (local only).

## What's in iteration one

| Piece | What it does |
|---|---|
| `service/core.mjs` | Work-item format: `inbox.md` lines (`- STATE [#P] Title :tags:`) and `missions/<id>/mission.md` (frontmatter + `## Subtasks` + `## Progress`). Minimal edits per operation. |
| `service/sessions.mjs` | Read-only session index over `~/.codex/sessions`, `~/.claude/projects`, `~/.copilot/session-state` and the hook log. Derives `running / needs-approval / needs-input / needs-review / idle / offline` and Jira keys. |
| `service/store.mjs` + `server.mjs` | The **only writer**. An open file is changed through its editor buffer (versioned, retried if you typed meanwhile, saved only if it was clean). A closed file is written atomically. Every change goes to `<root>/.changes.jsonl` with its actor. One service per root on a Unix socket; LSP-framed JSON-RPC. |
| `service/naming-policy.md`, `naming.mjs` | The one set of rules for mission and subtask titles (plain English, a concrete action and outcome, no chat context needed, details in notes, one outcome per subtask, with examples). The agent tools that create or rename work items, `aw help` and the installed agent instructions all carry this text. |
| `service/mcp.mjs` | MCP server for agents: `work_list`, `work_get`, `work_find_for_session`, `work_link_session`, `work_progress`, `work_set_state`, `work_add_subtask`, `work_rename_subtask`, `work_check_subtask`, `work_set_subtask_state`, `work_write_note`, `work_capture`. |
| `service/bridge.mjs` | Stdio bridge for editors that speak LSP-framed JSON-RPC over a child process (Emacs `jsonrpc.el`). It starts the service if needed and relays both ways. `work/outline` returns the outline text and refs rendered by `extension/outline.js`, so every client shows the same lines. |
| `emacs/agentic-work.el` | Emacs client: the same outline in a `special-mode` buffer, keys mirroring VS Code, C-c menu with which-key labels, mission files auto-revert. |
| `extension/` | VS Code client: org-agenda-style **outline** buffer with single-key commands, **board** webview, status-bar attention badge, mission-file shortcuts. Plain JS, no build, no dependencies. |

Work-item **state** (GTD keywords) and **session status** are separate. Attention comes from session status. A mission shows `⚑n` when n of its sessions are waiting on you, without changing its state.

## Keys

Outline (`Ctrl+C A`): the header reads "Getting Things Done"; NEEDS YOU comes first, then one list of open work: missions, then inbox lines, in your own order (top = most important). Every row starts with its state keyword in a fixed, coloured column (BLOCKED red, FOLLOWING amber, INPROGRESS accent), so changing state never moves a row. `S` (or `Ctrl+C s`) sorts the list by attention: BLOCKED, FOLLOWING, INPROGRESS, INBOX, LATER, SOME_DAY, keeping your order inside each state; `S` again goes back. DONE and WONT leave the list for a folded "DONE / WONT" section at the bottom, like org's archive. Each row is fold mark, keyword, title, subtasks, unread dot, "N need you" and `↗ N` links, in fixed columns; the issue key lives only in the links. A BLOCKED or FOLLOWING mission shows "blocked by" / "waiting on" once you open it (`TAB`), cut at the end of the subtask column. Order is meaning everywhere and set by hand with `Shift+↑/↓`: missions and inbox lines in the list (sorted: among their own state), sessions inside a mission or subtask (the first one is what `o` opens), open subtasks among their open siblings. An open mission lists **Sessions** (open) first, then **Subtasks** (folded on a `▸ Subtasks N/M` line); a session linked to a subtask sits under that subtask. Subtasks are org headings: `- [KEYWORD ]text`, nested two spaces a level. No keyword means open; the keywords are INPROGRESS, FOLLOWING, BLOCKED, DONE and WONT, shown in a fixed column, and BLOCKED / FOLLOWING show their reason underneath. A bullet indented under a subtask that starts with a link stays a link of that subtask. Each level shows its open subtasks and the last 3 done ones; earlier done ones fold behind "N earlier done" (`TAB` opens it). A subtask with children or sessions folds with `TAB` and shows a `done/total` counter for its direct children (the mission counts its top-level subtasks). Old `- [ ]` / `- [x]` lines still read (open / DONE). A session waits on Johan ("answer") when its last message ends with a question, or while a question it posted is open: Claude's AskUserQuestion, Copilot's `ask_user`, or Codex's `request_user_input_async`, which keeps working while it waits; `a` dismisses it.

Single keys: `↑/↓` move · `TAB` open/close the mission, subtask or section under the cursor · `S-TAB` cycle the four levels · `M-1/2/3/4` fold all: missions / missions with Sessions / Subtasks open / earlier done open · `o` open the mission's first session in its app (clears its dot) · `RET` open (mission file, session detail; DONE/WONT missions too) · `c` capture · `N` new mission · `x` archive session · `u` unarchive / unlink · `U` other sessions · `Z` archived · `D` DONE/WONT · `P` promote · `X` delete (mission folder moves to `.trash/`) · `t` state (fast keys `i p f b l s d w`) · `S` sort by state / own order · `Shift+←/→` cycle state (on a subtask: its keyword) · `Alt+→/←` subtask under the one above / up a level · `Alt+Enter` new subtask after this one · `Shift+↑/↓` move the mission, inbox item, session or open subtask (with its children) under the cursor; the cursor follows · `p` progress · `s` subtask · `a` ack · `l` link (on a subtask line: link a session to that subtask; on a session inside a mission: move it to a subtask) · `r` resume · `b` board · `g` refresh · `Cmd+Z` / `Ctrl+Z` undo your latest change (again: one further back) · `Shift+Cmd+Z` redo · `?` help.

**Undo and history.** Every change to a work file is kept as a version in `work/.history/<file>.jsonl` (before and after text, who, what kind; last 200 per file), whoever made it: an outline key, `aw`, MCP, a save from an editor, or another program writing the file. Undo reverses one version with a three-way merge (`git merge-file`), so later changes to other lines (an agent's progress, say) survive; if the same lines changed again it refuses. `Ctrl+C h` lists recent changes (of the mission under the cursor) and undoes the one you pick, whoever made it. Agents: `aw history [mission]`, `aw undo [--version <id>]`, `aw redo` (MCP: `work_history`, `work_undo`); without a version, undo reverses the caller's own latest change.

**NEEDS YOU.** Oldest first, so new sessions land at the end. A mission's sessions share one line ("8 review · 1 answer"; `TAB` opens it, `a` acknowledges them all); after 5 lines the rest wait behind "N more". `RET` on a session opens it in its own app: Codex (`codex://threads/<id>`), Claude desktop (`claude://resume?session=<id>`), or, for Copilot, the chat itself in the VS Code window that has the session's folder open (Copilot scopes chats to their workspace; every window tells the service its folders, and the matching one comes to the front and opens the chat; if no window has the folder, it offers to open it and the chat follows); `i` shows details. While the outline is on screen, updates that only change words apply at once; ones that add or remove lines wait, the header shows `↻ N new · g to show`, and `g` (or any action of yours) applies them. Codex sessions carry the thread names the Codex app shows.

**Links.** A line ending in `↗ N` has N links: PRs, GitHub issues, Jira issues, Teams messages, notes in the mission folder, other pages. Hover the marker for a card with VS Code's icons, Cmd+click it, or press `Ctrl+C o` for a menu (↑ ↓, Enter). Links are read from the mission file without guessing: the mission line shows the `jira:` field and the links in the mission description, and a subtask line shows the ones on it or indented under it. A link written `[label](url)` shows its label (agents attach the mission's main PRs that way: `aw ref <mission> "[PR: <what it does>](<url>)"`). Links are normalized and counted once: a PR or issue drops its comment anchor, `/files` and query; a Jira link is its key; other URLs lose a trailing slash. Each kind has its icon (PR, issue, Jira, Teams message, note, other GitHub pages); a link of unknown kind gets the plain chain; Jira keys in text link through `agenticWork.jiraUrl`. `#3021` on its own is plain text. Agents add links with `aw ref <mission> <url> [--subtask "<text>"]` or `aw subtask <mission> "<text>" --url <url>`.

`Ctrl+C` is a which-key style prefix everywhere except the terminal. Press a second key quickly and it runs; pause (`agenticWork.whichKeyDelay`, default 600 ms) and a menu shows the keys for where you are. Outline: `n`/`p` next/previous heading, `u` parent, `f` filter (needs you, state, tag, text; `x` clears), `t` state, `C-c` subtask DONE / open, `o` open link, `l` link, `d` delete, `h` history / undo. Mission file: `p` progress, `s` subtask, `t`/`C-t` state, `C-c` toggle DONE on a subtask line, `o` open link. Anywhere: `a` outline, `c` capture, `?` help. The installer sets `terminal.integrated.allowChords: false` so the terminal keeps Ctrl+C.

## Install

```bash
bash install.sh "<work-root>"   # e.g. the notepad workspace's work/ folder
bash install.sh --remove
```

This symlinks the extension into `~/.vscode/extensions`, installs the `aw` CLI at `~/.local/bin/aw` (default root in `~/.config/agentic-work/root`), registers the MCP server for Codex (`~/.codex/config.toml`), and tries Claude (`claude mcp add --scope user`). VS Code Copilot and the Copilot CLI get no MCP registration (the organization's policy blocks local MCP servers there: "MCP server 'agentic-work' is blocked by policy"), and earlier registrations are removed. It appends a marked, removable instruction block, ending with the title rules from `service/naming-policy.md`, to `~/.codex/AGENTS.md` (MCP tools), `~/.copilot/copilot-instructions.md` (the `aw` CLI, passing its session id) and `~/.claude/CLAUDE.md` (MCP tools if registration worked, otherwise the `aw` CLI — Claude Code here only allows managed MCP servers). The spike's status hooks (`../agentic-work-spike/hooks/install.sh`) feed the hook log that the index reads.

## `aw` CLI

Same tools as the MCP server (`service/tools.mjs` is shared), for agents that can't load MCP and for scripts. The caller's session is detected from `CLAUDE_CODE_SESSION_ID` / `CODEX_THREAD_ID` / `COPILOT_SESSION_ID`, so changes are attributed (`claude:34ed69b3`). Copilot has no such variable, so it passes `--session <id>`; the service finds the provider from its session index, and maps VS Code's agent host ids (`ahp-session:/…`, what Copilot's `get_current_session` returns) to Copilot's own session id through the agent host log. `aw unlink <mission> --session <id>` removes a session linked by mistake.

Agents attach every task to a mission: `aw find` / `aw list` first, link if one clearly matches, and otherwise create one with `aw new "<title>" --jira <KEY>` (MCP: `work_create_mission`). No task stays untracked. `install.sh` writes this rule into the global Claude, Codex and Copilot instructions.

```
aw list | get <m> | find [sid] | link <m> [--subtask <text>] | progress <m> <text> | state <m> <STATE> [why] [--subtask <text>]
aw subtask <m> <text> [--url <u>] | rename <m> --subtask <text> <new title> | ref <m> <url> [--subtask <t>] | check <m> <text> [--undo] | note <m> <name.md> [file|stdin] | capture [-p A] <text>
```

## Recurring work

The shared VS Code and Emacs outline shows a folded **RECURRING** section when routines are registered. Press `TAB` on a routine to see recent occurrences, `C-c C-c` to complete a due manual occurrence, and `RET` to open its mission or the run's Codex chat. Completion follows the original cadence and carries one open occurrence across missed dates. Scheduled failures or interruptions appear in **NEEDS YOU** until acknowledged with `a` or superseded by a newer run. Codex approval and input requests continue through the existing session queue.

```bash
aw recurring manual inventory-review 2027-01-04 7 "Review replenishment quantities" --mission <mission-id>
aw recurring scheduled <automation-id> --mission <mission-id>
aw recurring complete inventory-review --url https://example.com/evidence
aw recurring --json
```

Use the first due date and the interval in days for manual work. Add `--subtask "<text>"` to link to a subtask, or `--dedicated` to show a mission devoted to the routine only under **RECURRING** in the outline. Run the same registration command with the same id to update its details. The work service owns `recurring.md` and records changes in its normal undo history.

Scheduled items read the local Codex scheduler database with `sqlite3` in read-only mode. Codex keeps the prompt and cadence. Standalone scheduled runs link to their individual chats. Heartbeat history is available when the local run records can be attributed to one schedule on a chat and matched to its transcript. A completed heartbeat means the Codex turn ended, and its chat holds the outcome. Missing scheduler or transcript data shows as unavailable or as an empty history.

## Emacs

Load `emacs/` and bind the outline; the work root defaults to the one `aw` uses (`$AGENTIC_WORK_ROOT` or `~/.config/agentic-work/root`):

```elisp
(add-to-list 'load-path "<notepad>/plugins/agentic-work/emacs")
(autoload 'agentic-work-outline "agentic-work" nil t)
(autoload 'agentic-work-capture "agentic-work" nil t)
(global-set-key (kbd "C-c a") #'agentic-work-outline)
(global-set-key (kbd "C-c c") #'agentic-work-capture)
```

Keys in the outline: TAB / S-TAB fold, M-1..M-4 fold levels, RET open (mission file at the subtask, a session in its app), o open the first session, t state, S-left / S-right cycle state, S-up / S-down move (the cursor follows), M-left / M-right nest a subtask, M-RET new sibling subtask, s subtask, p progress, c capture, a mark read, l link, u unlink, x archive, S sort by attention, D / U / Z sections, f filter, C-/ undo, C-? redo, g refresh, ? all keys. The C-c menu has n / p / u headings, t state, o links, l link, f filter, s sort, h history, C-c C-c tick. Set `agentic-work-jira-url` for bare Jira keys.

## Tests

```bash
node --test --test-timeout=60000 test/*.test.mjs   # model, session index, service, MCP, stdio bridge
bash test/run-vscode-e2e.sh                          # isolated VS Code instance, real MCP agent
```

For iterating on the UI, `bash test/dev-vscode.sh` opens a test VS Code (window title "AW DEV") that stays open: its own profile, a sandbox copy of the work root in `/tmp/aw-dev/root`, real session stores read-only (archiving never reaches real Codex threads). It reloads itself whenever extension or service code changes and writes the rendered outline to `/tmp/aw-dev/outline.txt`. `--reset` takes a fresh copy of the work root; `--stop` closes it.

## Out of scope

- **Chatting from the system.** Sessions are answered in their own app; the outline opens them there. The protocols for hosting Codex and Claude sessions were proven in the spike, but it is not planned for now.
