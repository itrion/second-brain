# Notepad: a second brain for AI-assisted engineering

A personal engineering operating system. It lets you plan work in plain text from the keyboard,
attach every agent session (Claude, Codex, Copilot) to a work item, and turn work signals into
clear communication.

This repository holds the **system only**: instructions, agents, skills, the agentic-work
tooling and the folder layout. The content (missions, meetings, notes, mail, briefings) stays
local and is never committed.

## The big picture

```mermaid
flowchart LR
  subgraph You
    VS[VS Code<br/>outline · board · mission files]
    EM[Emacs<br/>outline buffer]
  end

  subgraph Agents
    CL[Claude Code<br/>desktop · CLI · VS Code]
    CX[Codex<br/>desktop · CLI · VS Code]
    CP[Copilot<br/>VS Code chat · CLI]
  end

  subgraph Service["Work service (one per work root)"]
    SV[server.mjs<br/>single writer]
    IX[session index<br/>sessions.mjs]
  end

  subgraph Files["work/ (Markdown, local only)"]
    WK[inbox.md<br/>missions/&lt;date-slug&gt;/mission.md]
    LOG[.changes.jsonl<br/>.history/]
  end

  STORES[(Agent session stores<br/>~/.claude · ~/.codex · ~/.copilot<br/>VS Code chat DBs · hook log)]

  VS -- JSON-RPC over Unix socket --> SV
  EM -- stdio bridge --> SV
  CL -- aw CLI --> SV
  CP -- aw CLI --> SV
  CX -- MCP tools --> SV
  SV -- writes --> WK
  SV -- logs every change --> LOG
  IX -. reads only .-> STORES
  CL & CX & CP -. write their own transcripts .-> STORES
  SV -- live snapshot --> VS & EM
```

There is a single rule behind it: **only the work service writes `work/`.** You edit through an
editor client, agents go through `aw` or MCP, and the service applies each change as a small edit.
It records who made the change and broadcasts the new state to every open client. Agents and you
never overwrite each other, and every change can be seen and undone.

## Layers

| Layer | Where | What |
|---|---|---|
| Control | `work/` | Inbox and missions. The planning authority, changed only through the work service. |
| Conversation | `meetings/` | Meeting notes, decisions, asks. |
| Signals | `signals/` | Distilled input from Teams, calendar, email and Copilot chats. |
| Publishing | `briefings/`, `rca/` | Standups, weekly updates, meeting prep and rollups, RCAs. Markdown, team-facing. |
| Memory | `memory/` | How you write and like to work. Agents use it for drafts and decisions. |
| Client | `client.md` | Everything specific to the current client: key meetings, stakeholders, own team, accounts, repositories, Jira URL. Not in git. |

`AGENTS.md` is the operating manual every agent reads. `agents/` holds the agent specs (standup,
weekly review, meeting pilot, context radar, system auditor). `plugins/notepad-workspace/` holds
the reusable skills, installable in Codex and GitHub Copilot.

## How the work system works

### Work items

```
work/
  inbox.md                              one line per small item: - STATE Title :tags:
  missions/2026-12-11-some-mission/     one folder per mission, dated so folders sort in time
    mission.md                          frontmatter (state, jira, tags, sessions) + notes,
                                        ## Subtasks (org-style headings) and ## Progress
    notes.md, evidence, archive/        anything the work produced
  .changes.jsonl                        every change: when, who (human or claude:<id>), what
  .history/                             before/after versions per file, for undo
  .trash/                               deleted missions
```

- **States** (GTD keywords): `INBOX INPROGRESS FOLLOWING BLOCKED LATER SOME_DAY DONE WONT`.
  BLOCKED, FOLLOWING and WONT carry a reason. The outline sorts by attention: BLOCKED,
  FOLLOWING, INPROGRESS, INBOX, LATER, SOME_DAY. DONE and WONT fold into an archive section.
- **Subtasks** are headings like in org: `- [KEYWORD ]text`, nested two spaces per level.
- **Session status** is separate from state. A session that waits on you (a question, an
  approval) shows in NEEDS YOU and as a dot; it never changes the mission's state.

### The work service (`plugins/agentic-work/service/`)

| File | Role |
|---|---|
| `server.mjs` | One process per work root, on a Unix socket in `~/.local/state/agentic-work/<hash>/`. LSP-framed JSON-RPC. The first client starts it; it restarts itself when its code changes. |
| `store.mjs`, `core.mjs` | The only writer. Parses and edits mission and inbox files. A file open in VS Code is changed through its editor buffer; a closed file is written atomically. |
| `history.mjs` | Versions for undo and redo, with a three-way merge so later edits by others survive. |
| `sessions.mjs` | Read-only index of every agent session: titles, folders, status (running, needs approval, needs input, needs review, idle), Jira keys, archived or not. |
| `tools.mjs` | The agent operations, shared by `cli.mjs` (`aw`) and `mcp.mjs` (MCP server). |
| `bridge.mjs` | Stdio bridge for editors that talk JSON-RPC to a child process (Emacs). |
| `codex-archive.mjs` | Archives a Codex thread in Codex itself when you archive it in the outline. |

### Where each session comes from

| Provider | Read from | Linked by | Opened with |
|---|---|---|---|
| Claude | `~/.claude/projects/*.jsonl`, Claude desktop's session list | `aw link` (session id from `CLAUDE_CODE_SESSION_ID`) | `claude://resume?session=<id>` |
| Codex | `~/.codex/sessions/**`, `session_index.jsonl` (thread names), `archived_sessions/` | MCP `work_link_session` (id from `CODEX_THREAD_ID`) | `codex://threads/<id>` |
| Copilot | `~/.copilot/session-state/`, VS Code's per-workspace chat database (titles, archived) | `aw link --session <id>` (from `get_current_session`) | the chat in the VS Code window with that folder open |
| All | status hooks write `~/.local/state/agentic-work/hook-events.jsonl` (approvals, stops) | | |

Sessions are never proxied: you read and answer them in their own app. The system indexes them,
links them to missions and tells you which ones need you.

### How agents take part

`install.sh` writes a short, removable block into each provider's global instructions
(`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.copilot/copilot-instructions.md`). It tells
every session to do the following:

1. Find its mission (`aw find` / `aw list`) and link to it. If none matches, create one
   (`aw new "<title>" --jira <KEY>`). No task stays untracked.
2. Record progress (`aw progress`), add and tick subtasks (`aw subtask`, `aw check`), and move
   state only when the work moves (`aw state`).
3. Attach the mission's main PRs with a label (`aw ref <m> "[PR: what it does](url)"`) and put
   long evidence in a note (`aw note`).

Codex uses the MCP tools. Claude and Copilot use the `aw` CLI, because the organization's policy
blocks local MCP servers there.

### A typical round trip

```mermaid
sequenceDiagram
  actor J as You
  participant O as Outline (VS Code / Emacs)
  participant S as Work service
  participant F as work/ files
  participant A as Agent session, e.g. Codex

  J->>A: start a task in the agent's own app
  A->>S: aw find / link mission
  S->>F: add session to mission.md, log change
  S-->>O: snapshot: session appears under the mission
  A->>S: progress, tick subtask, attach PR
  S->>F: small edits, logged with the session as author
  A-->>A: asks a question and waits
  Note over S: session index sees the question
  S-->>O: NEEDS YOU: answer
  J->>O: RET on the session
  O->>A: opens the chat in its app, you answer there
```

### Clients

- **VS Code** (`plugins/agentic-work/extension/`): the outline (`Ctrl+C A`), a board, a
  status-bar attention badge, and shortcuts inside mission files. Plain JS, no build.
- **Emacs** (`plugins/agentic-work/emacs/agentic-work.el`): the same outline in a buffer, with
  the same keys and a which-key `C-c` menu. It talks to the service through `bridge.mjs`.
- Both render the same text through `extension/outline.js`, so the views never drift apart.

Keys, commands and tests are in [plugins/agentic-work/README.md](plugins/agentic-work/README.md).

### From work to communication

The writer agents read the control layer first. `work/.changes.jsonl` says what moved in a time
window and who moved it, and mission progress lines say why. Meetings and signals add context.
The output is Markdown in `briefings/` or `rca/`, rewritten so it never points at local files.

| Agent | Produces |
|---|---|
| `standup-writer` | Morning standup |
| `weekly-review-writer` | End-of-week update (with the Copilot distiller in `signals/copilot/`) |
| `meeting-pilot` | Prep and rollup for key meetings |
| `context-radar` | Current view across work, meetings and signals |
| `system-auditor` | Next improvement to the system itself |

## Start a new second brain

1. Clone this repository wherever you keep notes (a synced folder works).
2. Copy `client.example.md` to `client.md` and fill it in for the new client.
3. Install the agentic-work tooling: the VS Code extension, the `aw` CLI, the MCP server for
   Codex, and the agent instructions:

   ```bash
   bash plugins/agentic-work/install.sh "$PWD/work"
   ```

   If you use Jira, set the VS Code setting `agenticWork.jiraUrl` to your Jira browse URL
   (`agentic-work-jira-url` in Emacs).
4. Optional, Emacs: load `plugins/agentic-work/emacs/` and bind `agentic-work-outline` (see the
   plugin README).
5. Register the skills plugin in Codex and Copilot: see [.agents/plugins/README.md](.agents/plugins/README.md).
6. Optional: copy over `memory/` from your previous workspace, or let it grow from scratch.

## What git tracks

`.gitignore` is an allowlist: everything is ignored except the system files listed in it. New
content folders stay private by default; to add a new system file, add a `!` line for it.
Client-specific skills stay in `plugins/notepad-workspace/skills/` locally and are excluded by
name. Before committing, `git status` should only ever show system files.

## Main uses

- **Daily focus:** "What changed since yesterday and what should I communicate today?" (`standup-writer`)
- **Meetings:** prepare or roll up a key meeting (`meeting-pilot`)
- **Weekly update:** "Draft my weekly update" (`weekly-review-writer`)
- **RCA:** turn a mission folder's evidence into an RCA draft
- **System improvement:** "Use system-auditor to suggest the next highest-leverage improvement"
