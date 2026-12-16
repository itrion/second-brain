---
name: evolve-workspace-system
description: Use this skill when improving the personal workspace operating system itself. It audits the current setup, preserves the long-term vision, and defines how to add or refine agents, skills, integrations, and publishing flows without losing coherence.
---

# Skill: Evolve Workspace System

## Purpose

This skill governs changes to the workspace agent ecosystem.

Use it to improve how the system captures, understands, prioritizes, and communicates Johan's work.

## When To Use

- adding a new agent
- adding a new skill
- refining `AGENTS.md`
- adding Teams, calendar, or email integration
- changing folder semantics or naming rules
- introducing new generated-output flows
- auditing whether the system is still aligned to the original vision

## When NOT To Use

- ordinary work execution
- writing a single standup or weekly update
- investigating one meeting or work session unless the system design itself is the subject

## Canonical Context

Always review these first:

- `AGENTS.md`
- `agents/system-auditor.agent.md`
- `documents and templates/AI/workspace-system/notepad-workspace-blueprint.md`

Then load only the additional files needed for the proposed change.

## Core Principles

- `work/` remains the control layer (agents change it only through the work service)
- Markdown is the publishing layer
- external systems are signal inputs, not the source of truth
- prefer small, composable automations
- every change should improve either clarity, prioritization, or communication
- mission folders under `work/missions/` hold work sessions; `debugs/` and `notepad.org` are read-only archives

## Workflow

### 1. Re-anchor on the vision

Restate:

- the primary outcomes
- the key meetings
- the key stakeholders
- the desired outputs

### 2. Classify the requested change

Put it into one of these buckets:

- input source
- context synthesis
- workflow automation
- output publishing
- ecosystem governance

### 3. Check if a new file is really needed

Prefer in this order:

1. update an existing rule
2. extend an existing agent
3. extend an existing skill
4. create a new skill
5. create a new agent

### 4. Design the change

For a new agent, define:

- mission
- trigger
- sources
- outputs
- boundaries

For a new skill, define:

- trigger conditions
- minimum context
- workflow steps
- required outputs
- stop conditions

Installable workspace skills live under `plugins/notepad-workspace/skills/<skill-name>/`. Keep the plugin payload limited to reusable workflow instructions and explicit supporting assets; never package private notes, mail, meetings, work sessions, or other workspace source content. Bump `plugins/notepad-workspace/plugin.json` when publishing a release-worthy plugin change.

### 5. Preserve the durable context

If the change is meaningful, update all relevant local files:

- `AGENTS.md`
- `agents/system-auditor.agent.md` when the long-term vision shifts
- this skill when the evolution rules change
- `documents and templates/AI/workspace-system/notepad-workspace-blueprint.md`

### 6. Evaluate the change

Ask:

- does it reduce cognitive load?
- does it increase communication quality?
- does it improve retrieval of prior context?
- does it keep the system coherent?
- is it worth the maintenance cost?

## Required Output Format

When proposing a system change, produce:

1. the problem
2. the smallest useful change
3. the files to create or update
4. the expected leverage
5. the risks or noise introduced

## First-Line Heuristics

- if the workflow is recurring and narrow, create a skill
- if the workflow needs a stable persona or point of view, create an agent
- if the change only affects routing or policy, update `AGENTS.md`
- if the change impacts the north-star vision, update the blueprint too
