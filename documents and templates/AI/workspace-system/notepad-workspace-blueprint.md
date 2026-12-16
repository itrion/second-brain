# Notepad Workspace Blueprint

## Intent

This file preserves the high-level design of the workspace AI system so the vision survives beyond chat history.

## North Star

Create a private control tower for Johan's engineering work.

It should understand:

- what he is working on
- what changed recently
- what matters now
- what stakeholders are asking for
- what should be communicated next

It should then generate clear Markdown outputs for the right moment.

## Source Model

### Control Layer

- `work/` (since 2026-12-11): `inbox.md` for one-line items and `missions/<id>/mission.md` for anything bigger, managed by the agentic-work plugin (`plugins/agentic-work/`). Agents change it only through the work service (`aw` CLI or MCP tools); every change is logged in `work/.changes.jsonl` with its author.

### Memory Layer

- `notepad.org`, `notepad.org_archive` (read-only; the control layer until 2026-12-11)
- archived meeting notes
- archived work sessions (`debugs/`, read-only)

### Conversation Layer

- `meetings/`
- recurring meeting checkpoints
- stakeholder discussions

### Work Session Layer

- mission folders under `work/missions/<id>/` (notes, evidence, worktree archives)

Each mission folder is the work-session library for that mission; `debugs/` keeps the same kind of material from before 2026-12-11:

- troubleshooting
- design packets
- experiments
- implementation thinking
- RCA evidence

### External Signal Layer

Planned:

- Microsoft Teams
- calendar
- email
- GitHub Copilot / VS Code local chat sessions distilled into weekly signal artifacts

These are secondary sources used to complement the private system.

## Output Model

Primary outputs:

- daily standup drafts
- weekly update drafts
- meeting pre-briefs
- meeting rollups
- RCA documents
- stakeholder summaries

All shareable outputs should be Markdown-first and easy to paste into Teams.

## First Operational Focus

### Recurring Meetings and High-Signal Stakeholders

Client-specific: listed in `client.md` (not in git; `client.example.md` is the template). The system optimizes first for those meetings and people.

## Architectural Principles

- Keep `work/` for prioritization and control: text-first, with outline and board views over the same files.
- Use Markdown for publishing and sharing.
- Prefer local durable context over chat-only memory.
- Treat external systems as signal sources, not authority.
- Optimize for signal extraction, not raw mirroring.
- Favor small, composable agents and skills.

## Codex Plugin Distribution

Reusable Codex workflows are packaged as the local `notepad-workspace` plugin under `plugins/notepad-workspace/`. Its `skills/` directory is the canonical home for installable workspace skills.

The repo-local marketplace catalog lives at `.agents/plugins/marketplace.json` and points only to that isolated plugin directory. Private control, memory, conversation, and work-session content stays outside the plugin payload; installing the plugin distributes workflow instructions and their explicit supporting assets, not the notepad workspace itself.

## Agentic Work Items

`work/` is the authority for which missions deserve attention and their GTD state. Agent sessions from Claude, Codex and Copilot link to a mission instead of becoming headings in a backlog. Two status axes stay separate: the mission's business state (GTD keywords), changed only when the work moves, and each session's live status (running, needs approval, needs input, needs review), read from the providers' transcripts and hooks and surfaced as an attention queue. Agents record progress, subtasks and notes through the work service; detailed evidence stays in the mission folder. The design and spike results live in `agentic-work-system-discovery.md` and `plugins/agentic-work-spike/findings.md`.

## Agent Topology

- `system-auditor`
  Owns system evolution.
- `context-radar`
  Builds the current picture from local and external sources.
- `meeting-pilot`
  Handles meeting prep and rollups.
- `standup-writer`
  Produces morning standup drafts.
- `weekly-review-writer`
  Produces Friday updates.
- `rca-author`
  Converts a work session into an RCA.
- `stakeholder-radar`
  Tracks the key stakeholders over time.

## Generated Output Locations

- `briefings/daily/`
- `briefings/weekly/`
- `briefings/meeting-prep/`
- `briefings/meeting-rollups/`
- `rca/`
- `signals/teams/`
- `signals/calendar/`
- `signals/email/`
- `signals/copilot/`

## Planned Integration Strategy

### Phase 1

Local-only generation from:

- `work/`
- `meetings/`
- mission notes (and the `debugs/` archive for older work)

### Phase 2

Calendar integration for meeting context and day planning.

### Phase 3

Teams integration focused on:

- the key meetings in `client.md`
- the key stakeholders in `client.md`

Desired capability:

- extract asks
- capture important quotes
- detect opportunities and blockers
- improve standup and weekly updates

### Phase 4

Email integration for formal asks, approvals, deadlines, and follow-ups.

### Phase 5

Copilot distillation for implementation and review signal that did not reach the formal note layers.

Desired capability:

- distill sessions touched in the last 7 days
- extract decisions, follow-ups, tickets, PRs, and risks
- feed weekly updates without mirroring full transcripts

## Success Criteria

The system is successful when it helps Johan:

- know the top priorities without reconstructing them manually
- prepare for recurring meetings quickly
- communicate clearly every day and every week
- preserve important knowledge without over-documenting
- evolve the system intentionally instead of ad hoc
