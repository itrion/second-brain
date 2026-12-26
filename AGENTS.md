# Workspace Agents

## Purpose

This workspace is a personal engineering operating system.

Its job is to help Johan:

- stay on top of active work
- capture and structure private thinking
- turn work signals into clear communication
- publish reusable Markdown outputs for the team
- improve the system over time without losing the long-term vision

## Canonical Sources

- `work/`
  The primary planning and prioritization layer (since 2026-12-11). `inbox.md` holds one-line items (`- STATE [#P] Title :tags:`); each mission is a folder `missions/<YYYY-MM-DD-slug>/` (dated by creation, so folders sort in time) with a `mission.md` (frontmatter for state, priority, Jira, tags and linked agent sessions; then notes, `## Subtasks` and `## Progress`) plus its notes and evidence. Johan edits it in VS Code (Agentic Work extension). Agents change it only through the work service — the `aw` CLI or the `agentic-work` MCP tools — never by editing the files directly. The one exception is bulk evidence copies such as worktree archives, which go straight into `missions/<id>/archive/` or `work/archive/` (see the `workspace-archive` skill).
- `notepad.org`, `notepad.org_archive`
  Read-only archive: the planning layer until 2026-12-11, and long-term memory. Read them for prior context; don't add or change items there.
- `meetings/`
  Meeting notes, checkpoints, recurring-meeting context, and stakeholder signals.
- `debugs/`
  Read-only archive of past work sessions (investigations, design packets, experiments, RCA evidence). New material of that kind goes in the mission folder under `work/missions/<id>/`.
- `memory/`
  Durable personal preferences, learned communication style, and reusable context about how Johan wants the system to behave.

## Repository Changes

Commit changes to Second Brain and push them directly to `origin/main`.

### Prototype Agentic Work changes in the conversation first

For open design decisions in Agentic Work, including the Agentic Outline, start with the smallest prototype that shows the proposed behavior in the conversation. Use a text sketch or a clickable mockup with sample data. Iterate with Johan there until the behavior is agreed.

For Agentic Outline changes, start from sample output of the shared renderer used by VS Code and Emacs. Match the editor buffer's monospace rows, section order, state column, indentation, and fold markers. Use the existing keyboard conventions for interactions that the prototype needs to show.

Promote the agreed design into Agentic Work, then run the relevant automated checks and verify it in the affected editor clients as needed. Use the isolated VS Code development instance for VS Code UI validation. Save extension packaging, installation, and deployment for validation or release.

## Publishing Rule

- `work/` is the control layer.
- Markdown is the sharing layer.
- AI should prefer writing shareable outputs as `.md`.
- AI should not change the `work/` file formats or bypass the work service; the formats are owned by the agentic-work plugin (`plugins/agentic-work/`).

## Outcome Language

- Write every outcome in English, including mission titles, subtasks, progress entries, notes, reports, drafts, and final responses. This applies even when the request is in another language, unless Johan explicitly asks for a different language for a specific output.

## Public Output Rule

- Weekly updates, daily standups, meeting summaries, Teams-ready messages, and other team-facing drafts are public-facing unless explicitly marked private.
- Public-facing outputs must not reference local-only sources such as `work/`, mission files or notes, `notepad.org`, `notepad.org_archive`, `meetings/`, `debugs/`, `signals/`, Copilot distiller files, local paths, workspace folders, or private notes.
- Internal files and local signals may be used as source material, but the published text must translate them into standalone status, decisions, risks, and next actions that the team can understand without access to this workspace.
- Public-facing outputs may cite shareable systems such as Jira items, pull requests, team documents, or other links the intended audience can access.
- Before finalizing a public-facing Markdown output, scan it for internal file paths, folder names, private note filenames, and local-only links. Remove or rewrite any such references.

## Communication Style Memory

- Use `memory/johan-communication-style.md` when drafting public/team-facing messages.
- For a Microsoft Teams message Johan will copy, use `tell-my-team` and return the message in a rendered `writing` block with `variant="chat_message"`, including clickable links to known public PR, Jira, and shared-document URLs.
- Before finalizing a team proposal, compare Johan's current draft with the assistant proposal and use `my-explain` to establish his understanding. After sending, compare the actual sent version and record reusable lessons. Follow `tell-my-team`'s HTML copy fallback if formatting is lost.
- Use `memory/johan-workflow-preferences.md` whenever Johan must choose between options; decision requests must follow its `my-explain` rule.
- When Johan provides the final version of a message he actually sent, treat that as style feedback and prefer it over the assistant's previous draft.
- If the final message shows a reusable tone, structure, phrasing, or formatting pattern, update the communication style file so future drafts sound more like Johan.
- Do not blindly imitate typos, grammar slips, or accidental wording unless Johan explicitly says they are part of the desired voice.

## AI Experiment Placement

- Personal or Johan-specific AI experiments must go in this workspace's `plugins/` folder first, not the shared `ai-agents` repository. (The former `ai-testing` location is retired.)
- Reusable skills go in `plugins/notepad-workspace/skills/`. Code experiments and spikes go in their own sibling folder under `plugins/`, for example `plugins/agentic-work-spike/`, so they're never packaged by the marketplaces.
- Promote an experiment to `ai-agents` only after it is clearly general-purpose for the wider organization.
- Prompts or skills that depend on Johan's personal communication style, memory, or private workflow should remain in `plugins/` unless explicitly requested otherwise.

## Primary Outcomes

The system is optimized for:

- daily standup preparation
- weekly updates
- meeting preparation and rollups
- RCA documents
- stakeholder signal extraction
- paste-ready Microsoft Teams messages

## Client Context

Client-specific details (key meetings, key stakeholders, own team, accounts, repositories, Jira URL) live in `client.md` at the workspace root. It is not in git; `client.example.md` is its template. Read it whenever a task needs any of those, and keep this file and the agents and skills client-neutral: client names, people and infrastructure go in `client.md`, not here.

## Current Agent Set

### Implemented

- `system-auditor`
  The meta-agent. Audits the system, preserves the long-term vision, and evolves the agent/skill ecosystem.
- `context-radar`
  Builds a current view from `work/`, meetings, mission notes, and external signals.
- `meeting-pilot`
  Prepares and rolls up recurring meetings.
- `standup-writer`
  Produces morning standup drafts.
- `weekly-review-writer`
  Produces end-of-week updates.

### Planned

- `rca-author`
  Converts a work session into an RCA.
- `stakeholder-radar`
  Tracks asks, concerns, opportunities, and recurring themes from the key stakeholders in `client.md`.

## Routing Rules

- If the task is about priority, focus, or daily orchestration, start from `work/` (`aw list`, or `work_list` over MCP). Use `notepad.org` only for history before 2026-12-11.
- If the task is about what was discussed, decided, or requested, inspect `meetings/` first.
- If the task is about implementation thinking, troubleshooting, experiments, or evidence, inspect the mission folder in `work/missions/`, then the `debugs/` archive for older work.
- If the task is about communication, generate Markdown outputs.
- If the task is about improving the system itself, use `system-auditor`.
- For PR reviews and explanations, follow `memory/johan-workflow-preferences.md` and load `plugins/notepad-workspace/skills/my-explain/SKILL.md`. Apply the method to the requested PRs before presenting technical findings.

## Clear work-item titles

- Missions and subtasks are a shared coordination tool for Johan and the agents, and he shares them on screen. Write every title in plain English that makes sense without the chat history.
- The full rules and examples live in one place, `plugins/agentic-work/service/naming-policy.md`. `install.sh` copies them into the global Claude, Codex and Copilot instructions, and `aw help` and the agent tools that create or rename work items repeat them. Change the rules there, then rerun the installer.
- To clarify an unclear subtask, rename it (`aw rename <mission> --subtask "<current text>" "<new title>"`; MCP: `work_rename_subtask`). That keeps its state, links, sessions and history.

## Agentic Work Items

Every agent session (Claude, Codex, Copilot) that works on a user story or mission attaches to it in `work/`. Claude and Copilot use the `aw` CLI (organization policy blocks local MCP servers there; Copilot passes `--session <id>`, from `get_current_session`); Codex uses the `agentic-work` MCP tools. Both go through the same single-writer service, so edits never clash with Johan's open buffers and every change is logged with its author. The commands below are `aw`; the MCP tools are the same operations (`work_find_for_session`, `work_link_session`, `work_progress`, `work_set_state`, `work_add_subtask`, `work_rename_subtask`, `work_check_subtask`, `work_write_note`, `work_capture`, `work_create_mission`, `work_get`, `work_list`).

- At the start of a task, find the mission: `aw find` (your session id is picked up automatically) or `aw list`. If one clearly matches, link once with `aw link <mission>`. Linking records the provider, session id and title; never invent an id.
- If no mission clearly matches, create one and work in it (`aw new "<title>" --jira <KEY>`, which also links your session; MCP: `work_create_mission`). Check `aw find` / `aw list` first so you don't duplicate a mission. Give it a plain title and put the Jira key in its jira field. Out-of-scope findings can go in the inbox with `aw capture`.
- If the `agentic-work` MCP tools aren't available in a session, use `aw` in a terminal. Never drive the VS Code UI or ask for computer use to change work items.
- Record meaningful progress as you go with `aw progress <mission> "<one line>"`. At a pause or handoff, write the outcome, current blocker and next action there. Add or tick subtasks with `aw subtask` / `aw check`.
- Change business state with `aw state <mission> <STATE>` only when the work itself moves (for example, PR opened → `FOLLOWING`). States: `INBOX INPROGRESS FOLLOWING BLOCKED LATER SOME_DAY DONE WONT`. Never use state to signal that you are waiting on Johan; session status (needs approval, needs input, needs review) is tracked automatically.
- A coordinating session reads the mission first (`aw get <mission>`: subtasks, progress, linked sessions) and picks the next bounded slice, resuming an existing session where it makes sense. Avoid parallel sessions on the same slice without a reason.
- Put detailed evidence, review reports and RCA drafts in a mission note (`aw note <mission> <name.md>`, content on stdin). Don't paste raw chats.

## External Signal Strategy

Preferred integrations:

- Microsoft Teams
- calendar
- email
- GitHub Copilot / VS Code local chat sessions

Rules:

- External systems are signal sources, not the source of truth.
- Import selectively to preserve signal-to-noise ratio.
- Prioritize the 4 recurring meetings and the 2 named stakeholders.
- Store summaries, extracted actions, and important quotes locally.
- Avoid mirroring whole conversations unless there is a clear reason.
- For GitHub Copilot chat, weekly summaries may use sessions touched in the last 7 days as an auxiliary signal source.
- For GitHub Copilot chat, prefer a distilled local layer under `signals/copilot/weekly/` over raw session parsing.
- Use readable date-range folder names for weekly Copilot artifacts, for example `signals/copilot/weekly/2026-04-27-05-03/`. At cross-year boundaries, repeat the year at the end when needed for clarity.
- When a weekly update is requested, missing Copilot distiller output for the target week should trigger generation of that week's distilled signal before the report is drafted, as long as local Copilot session data is accessible.

## Output Folders

Primary generated-output locations:

- `briefings/daily/`
- `briefings/weekly/`
- `briefings/meeting-prep/`
- `briefings/meeting-rollups/`
- `rca/`
- `signals/teams/`
- `signals/calendar/`
- `signals/email/`
- `signals/copilot/`

## Design Principles

- Prefer small, composable automations over broad assistants.
- Prefer traceability by default. When citing Jira items, PRs, docs, files, or other concrete sources in a durable report, use direct links whenever feasible so the reader can verify and follow the trail quickly.
- Every automation should answer:
  - what changed
  - why it matters
  - what action is needed
  - who should know
- Avoid duplicating the same context across many files.
- Keep raw capture separate from polished communication.
- Preserve privacy and redact sensitive material before generating shareable text.
- When evolving the system, prefer the minimum viable new file.

## Evolution Contract

Any agent or skill that evolves this workspace must preserve:

- `work/` as the current planning authority, changed by agents only through the work service
- Markdown as the publishing format
- mission folders under `work/missions/` as the home for work sessions (`debugs/` and `notepad.org` kept as read-only archives)
- support for standups, weekly updates, meeting prep, meeting rollups, and RCAs
- persistent high-level vision in local files, not only in chat history

Before creating a new agent or skill, review:

- this file
- `agents/system-auditor.agent.md`
- `plugins/notepad-workspace/skills/evolve-workspace-system/SKILL.md`

## Plugin Packaging (Codex + Copilot)

- The installable local plugin lives under `plugins/notepad-workspace/` so installing it never packages private notes, mail, meetings, or work-session evidence.
- `plugins/notepad-workspace/plugin.json` declares the shared [Agent Plugins 1.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.0.0.md) schema, so the package installs the same way in Codex and in GitHub Copilot (VS Code and Copilot CLI) — no separate Copilot manifest is needed.
- Add reusable skills directly under `plugins/notepad-workspace/skills/<skill-name>/` with a `SKILL.md` entry point. Skills must be an **immediate** subdirectory of `skills/` — Agent Plugins 1.0 only discovers `SKILL.md` one level deep, so nested grouping folders (e.g. a `skills/meta/` category folder) silently fail to load on Copilot even though Codex may tolerate them.
- `.agents/plugins/marketplace.json` (Codex) and `.github/plugin/marketplace.json` (Copilot) are the repo-local marketplace catalogs, one per platform's discovery convention. Keep both `source` fields pointed at the isolated plugin directory, never at the workspace root, and keep their `version`/`description` in sync with `plugins/notepad-workspace/plugin.json`.
- See [.agents/plugins/README.md](.agents/plugins/README.md) for the exact registration and install commands for each platform.
- Treat plugin installation as distribution of workflows only. `work/`, `notepad.org` and the workspace's private content remain local sources, not plugin payload.
