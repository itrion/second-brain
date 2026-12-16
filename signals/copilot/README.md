# Copilot Signals

This folder is the local signal layer for GitHub Copilot / VS Code chat activity.

It exists to convert raw Copilot session logs into compact, weekly-useful evidence.

## Purpose

Use this folder to bridge the gap between:

- raw local Copilot chat storage
- weekly updates and other communication artifacts

The default target is not archival completeness.
The default target is signal extraction.

## V2 Distiller Model

The intended model is a `copilot-session-distiller` flow that runs on sessions touched in the last 7 days and produces normalized outputs for downstream agents.

`weekly-review-writer` should prefer these distilled artifacts when they exist instead of parsing raw `.jsonl` session logs directly.

This is not just a manual helper.
When a weekly report is requested and the target week has no distilled Copilot signal yet, the weekly flow should trigger distillation before generating the report whenever local Copilot session data is accessible.

## Source Inputs

Typical raw sources:

- `~/Library/Application Support/Code/User/workspaceStorage/*/chatSessions/*.jsonl`
- `~/Library/Application Support/Code/User/workspaceStorage/*/chatEditingSessions/*/state.json`
- `~/Library/Application Support/Code/User/workspaceStorage/*/GitHub.copilot-chat/chat-session-resources/**`

These are local implementation details, not stable platform contracts.

## Output Layout

Recommended structure:

- `weekly/YYYY-MM-DD-MM-DD/index.md`
- `weekly/YYYY-MM-DD-MM-DD/session-<session-id>.md`
- `weekly/YYYY-MM-DD-MM-DD/session-<session-id>.json`

Example:

- `weekly/2026-04-27-05-03/index.md`

When a week crosses a year boundary, repeat the year at the end as needed for clarity.
Example:

- `weekly/2026-12-28-2027-01-03/index.md`

Optional future structure:

- `raw/`
- `promotions/`

## Per-Session Extraction Contract

For each session touched in the last 7 days, the distiller should try to extract:

- `session_id`
- `timestamp_first`
- `timestamp_last`
- `workspace_id`
- `repo_paths`
- `title`
- `first_prompt`
- `model`
- `mode`
- `files_referenced`
- `files_edited`
- `terminal_commands`
- `urls`
- `tickets`
- `pull_requests`
- `main_intent`
- `decisions`
- `follow_ups`
- `risks`
- `promotable_notes`
- `weekly_relevance`

## Weekly Relevance Test

A session is worth carrying into the weekly summary when it contains at least one of:

- a meaningful implementation or review decision
- a Jira ticket, PR, or branch that mattered to the week
- a concrete unresolved blocker or risk
- a notable deliverable
- meaningful work not already represented in `notepad.org`, `meetings/`, or `debugs/`

Ignore or down-rank sessions that are mostly:

- browsing noise
- repeated retries
- trivial formatting
- low-signal file reads
- dead-end experiments with no consequence

## Distillation Rules

- Prefer outcome over transcript.
- Prefer structured extraction before freeform summarization.
- Deduplicate against `notepad.org`, `meetings/`, and `debugs/`.
- Preserve traceability with direct Jira, PR, and file links whenever feasible.
- Do not mirror full transcripts into durable weekly artifacts.
- Redact sensitive data before producing Markdown intended for sharing.

## Session Summary Shape

Each `session-<session-id>.md` should stay compact and cover:

- session id
- title
- time window
- workspace or repo
- mode
- tickets and PRs
- intent
- outcome
- follow-ups
- weekly signal

## Weekly Index Shape

`weekly/YYYY-MM-DD-MM-DD/index.md` should group distilled sessions into:

- meaningful completed work
- unresolved work
- risky or blocked threads
- promotable knowledge

This file is the preferred Copilot input for `weekly-review-writer`.

If this file is missing for the requested week, that absence should be treated as a generation trigger, not as a steady-state condition.

## Role In The Workspace

This layer is auxiliary.

- `notepad.org` remains the control layer.
- `meetings/` remains the conversation layer.
- `debugs/` remains the work-session layer.
- `signals/copilot/` adds hidden implementation and review signal that might otherwise be lost.
