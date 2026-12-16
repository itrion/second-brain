# Notepad — a second brain for AI-assisted engineering

A personal engineering operating system: plan work, attach every agent session (Claude, Codex,
Copilot) to it, and turn work signals into clear communication. This repository holds the
**system only** — instructions, agents, skills, the agentic-work tooling and the folder layout.
The content (missions, meetings, notes, mail, briefings) stays local and is never committed.

## Layers

| Layer | Where | What |
|---|---|---|
| Control | `work/` | Inbox and missions (`missions/YYYY-MM-DD-slug/mission.md`), changed only through the work service (`aw` CLI, MCP tools, VS Code extension). |
| Conversation | `meetings/` | Meeting notes, decisions, asks. |
| Signals | `signals/` | Distilled input from Teams, calendar, email and Copilot chats. |
| Publishing | `briefings/`, `rca/` | Standups, weekly updates, meeting prep and rollups, RCAs — Markdown, team-facing. |
| Memory | `memory/` | How you write and like to work; agents use it for drafts and decisions. |
| Client | `client.md` | Everything specific to the current client: key meetings, stakeholders, own team, accounts, repositories, Jira URL. Not in git. |

`AGENTS.md` is the operating manual every agent reads. `agents/` holds the agent specs
(standup, weekly review, meeting pilot, context radar, system auditor), and
`plugins/notepad-workspace/` the reusable skills, installable in Codex and GitHub Copilot.

## Start a new second brain

1. Clone this repository wherever you keep notes (a synced folder works).
2. Copy `client.example.md` to `client.md` and fill it in for the new client.
3. Install the agentic-work tooling (VS Code extension, `aw` CLI, MCP server for Codex and Copilot, agent instructions):

   ```bash
   bash plugins/agentic-work/install.sh "$PWD/work"
   ```

   Then set the VS Code setting `agenticWork.jiraUrl` to your Jira browse URL, if you use Jira.
4. Register the skills plugin in Codex and Copilot: see [.agents/plugins/README.md](.agents/plugins/README.md).
5. Optional: copy over `memory/` from your previous workspace, or let it grow from scratch.

## What git tracks

`.gitignore` is an allowlist: everything is ignored except the system files listed in it. New
content folders stay private by default; to add a new system file, add a `!` line for it.
Client-specific skills stay in `plugins/notepad-workspace/skills/` locally and are excluded by
name. Before committing, `git status` should only ever show system files.

## Main uses

- **Daily focus:** "What changed since yesterday and what should I communicate today?" (`standup-writer`)
- **Meetings:** prepare or roll up a key meeting (`meeting-pilot`)
- **Weekly update:** "Draft my weekly update" (`weekly-review-writer`, Copilot distiller in `signals/copilot/`)
- **RCA:** turn a mission folder's evidence into an RCA draft
- **System improvement:** "Use system-auditor to suggest the next highest-leverage improvement"

See `plugins/agentic-work/README.md` for the work outline keys and the `aw` commands.
