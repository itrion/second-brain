# Johan workflow preferences

## Pull request reviews

Start PR reviews with the canonical `plugins/notepad-workspace/skills/my-explain/SKILL.md`. When Johan requests explanations only for flagged PRs, apply the full method to those PRs: establish the purpose and changed behavior, introduce responsibilities, walk a concrete scenario, then connect risks to their triggers and consequences. A findings report with a short “radar view” is insufficient. Use a sequence diagram for every failure, and the skill's interactive flow-map route for multi-step behavior; let Johan choose the next depth after the first mental map.

When Johan asks what PRs to review or asks for a PR review plan, prioritize PRs from his own team (listed in `client.md`). Check their open PRs and urgency first, then place other teams' PRs in the remaining review order. If a specific PR is requested, review it while calling out any higher-priority own-team PR that needs timely attention.

## Explanations

Johan no longer has the code in mind. Explain in terms of behavior (who acts, what happens, what the user sees), never through file names, lines, methods, or snippets; one line or method never lets him understand a bug. Keep linking files, PRs, commits, and logs as evidence, but the explanation must be complete without opening any link. Every bug, failure, regression, or risk gets a Mermaid sequence diagram in the answer that exposes the error condition, with the working path beside it when only one path fails (stated 2026-12-21; rules in `my-explain`).

## Decision support

Whenever Johan must make a decision and is presented with options, use `my-explain` before asking him to choose. First establish the problem, the relevant mental model, why the decision matters, and the consequences and trade-offs of each option. Give a clear recommendation when the evidence supports one, then ask for the decision. Do not present a bare menu of options without this explanation.

## Accounts and identities

Before operating on a cloud or SaaS system, check `client.md` for which account to use, verify the active identity, and stop to switch if it's the wrong one.
