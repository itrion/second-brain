# Agentic work system — discovery (2026-12-11)

Status: spike done (2026-12-11). Results, support matrix and recommendation: [findings.md](../../../plugins/agentic-work-spike/findings.md).

## Problem

org-mode + GTD works for planning, but it can't track agentic sessions. Sessions across Claude, Codex and Copilot aren't tied to work items, handoffs are written by hand, and replying to a session means switching to the client that owns it.

## Requirements (confirmed with Johan)

1. **Text-first work management.** Creating, editing and prioritising should be keyboard-driven. Mouse-driven views are fine as secondary views, but it must not become a Jira-like click-and-save UI. Multiple views over the same data are welcome.
2. **Every session attached to a work item**, whatever the provider. This works two ways:
   - Launch from a work item. The session link is written automatically.
   - Auto-detect sessions started elsewhere (by Jira key, PR, branch or worktree) and put them in an "unlinked sessions" inbox to confirm.
3. **Full chat in the system.** See the live transcript and reply or approve from the system *or* from the original client.
4. **Agents update work items while they run.** They can change status, append progress, tick or add checklist items, and write notes and evidence into the mission folder. Every change, human or agent, is visible in real time and persisted. Nothing gets lost on a clash with an open, unsaved editor buffer.

## Decisions

| Topic | Decision |
|---|---|
| Format | Markdown + YAML frontmatter |
| Structure | Flat items (small todos in an inbox/backlog file) + **mission folders** for items that grow. Missions replace `debugs/`. Areas are tags. |
| Work-item states | INBOX, NEXT, INPROGRESS, FOLLOWING, BLOCKED, LATER, SOME_DAY, DONE, WONT. These track business progress only; no agent states (see "Two status axes"). |
| Views | Outline/agenda text view and a board, over the same data |
| Host | VS Code first, Emacs as a later client of the same protocol |
| Migration | Clean break. `notepad.org` and `debugs/` become read-only archives once the new system goes live. |
| Storage | Missions stay in OneDrive. Code goes in `plugins/agentic-work-spike/`. |
| Clients | Today: Codex desktop, Claude desktop/web, VS Code chat panels. Johan is willing to switch to the CLIs if that unlocks two-way proxying. |

## Two status axes

A work item's **state** is business progress, such as NEXT → INPROGRESS → DONE. A **session's status** is what that agent is doing right now. One never moves the other: a session asking a question doesn't make the item BLOCKED, and a finished session doesn't make it DONE.

| Session status | Meaning | Needs Johan? |
|---|---|---|
| `running` | The agent is working | no |
| `needs-input` | The agent asked a question | **yes** |
| `needs-approval` | The agent is waiting on a permission or tool approval | **yes** |
| `needs-review` | The turn finished with output to check | **yes**, until acknowledged |
| `idle` | Seen and quiet | no |
| `failed` / `offline` | Error, or the owning client is closed | flag if unexpected |

**Attention** comes from session status; it isn't stored as a field:
- An item gets an attention flag when any of its sessions needs Johan. It shows as a badge in the outline and on the board, without changing the item's column.
- An **Attention queue** view lists every session that needs Johan, across all items, oldest wait first. Unlinked sessions that need Johan show up there too.
- Attention clears when Johan replies or approves, or when he acknowledges a `needs-review` session.
- Session status is live data that the work service derives from the provider transcripts, so it doesn't make constant edits to mission files (which would churn OneDrive). The mission file stores only the session link and the last acknowledgement.
- Agents can still change the business state through MCP when the work really progresses, for example opening the PR that moves the item to FOLLOWING. Their run status never goes into the state field.

## Proposed architecture (to be validated by the spike)

```
 VS Code ext ──┐                       ┌── MCP tools ◄── agents (Claude/Codex/Copilot)
 Emacs (eglot)─┼─ LSP-style JSON-RPC ─►│  Work service (single writer)
 (later)       ┘   + workspace/applyEdit│   • missions/*.md + inbox.md (OneDrive)
                                        │   • change log (who/when/what)
                                        │   • session index
                                        └── provider adapters
                                             • read: transcript stores (tail)
                                             • write: ACP / app-server / VS Code chat cmd / tmux
```

- The **work service is the only writer** of work-item files. Agents change items through MCP tools. The service pushes each edit to open editors over LSP `workspace/applyEdit`, so edits land in dirty buffers instead of conflicting on disk. Writing through one service also avoids OneDrive sync races from fast agent writes.
- LSP features give the editor features with no extra protocol: completion (states, tags, Jira keys), diagnostics (unlinked session, stale INPROGRESS), and code actions (start session here, link session, change state).

## Landscape (why build)

- **Agent kanban boards** ([ai-agent-board](https://github.com/DanWahlin/ai-agent-board), [kanbots](https://github.com/leodavinci1/kanbots), [agent-kanban](https://github.com/lzhgus/agent-kanban), Vibe Kanban): multi-provider dispatch, but mouse-driven, and they only see sessions they started themselves.
- **[agent-shell](https://github.com/xenodium/agent-shell) (Emacs, ACP):** full chat with Claude, Codex and Copilot, but no link to work items, and the session isn't shared with the original client.
- **VS Code org extensions:** alpha quality.
- **Remote control** ([Claude Remote Control](https://code.claude.com/docs/en/remote-control), Codex "Control this Mac", Happy): one provider at a time, built for phones.

Nothing combines a cross-provider session index, links to work items, and two-way chat.

## Spike plan (1–2 days, throwaway code in `plugins/agentic-work-spike/`)

**A. Read: live mirror.** Measure tail latency and how well each format can be parsed.
- Codex desktop / Codex VS Code: `~/.codex/sessions/**/*.jsonl` (present)
- Claude desktop / Claude VS Code / CLI: `~/.claude/projects/**/*.jsonl` (present)
- Copilot CLI: `~/.copilot/session-state` (present)
- Copilot Chat in VS Code: `~/Library/Application Support/Code/User/workspaceStorage/*/chatSessions` (to confirm)

**B. Write: reply from the system.** For each client, can we send a message into a live session, and only resume afterwards if not?
- Copilot Chat: VS Code command `workbench.action.chat.open` with a query, run from our extension.
- Codex desktop: can a second `codex app-server` client join or resume a thread the desktop app has open?
- Claude desktop: Remote Control or `--resume` from the Agent SDK while desktop has the session open.
- CLI fallback: ACP (`claude-agent-acp`, `codex-acp`, `copilot --acp`) and tmux. Check that enterprise auth works for each. A custom `ANTHROPIC_BASE_URL` disables Claude Remote Control.

**C. Work service.**
- `workspace/applyEdit` into a dirty VS Code buffer.
- An MCP tool call from each provider that updates a mission and shows up live.
- OneDrive behaviour under rapid writes.

**D. Session status detection.** For each client, can we tell `needs-input`, `needs-approval` and `needs-review` apart from `running` using the transcript, and how quickly?

**Spike output:** a support matrix (read ✅/❌, write live / resume-only / none, per client) and a recommendation for which clients to use day to day.

## Open items

- `AGENTS.md` and the Evolution Contract currently make `org` the planning authority. The clean break needs those rules rewritten when the new system goes live.
- Exact frontmatter schema, keybinding set and file layout come after the spike.
