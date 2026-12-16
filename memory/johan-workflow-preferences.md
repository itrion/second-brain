# Johan workflow preferences

## Pull request reviews

Start PR reviews with the canonical `plugins/notepad-workspace/skills/my-explain/SKILL.md`. When Johan requests explanations only for flagged PRs, apply the full method to those PRs: establish the purpose and changed behavior, introduce responsibilities, walk a concrete scenario, then connect risks to their triggers and consequences. A findings report with a short “radar view” is insufficient. Use the skill's interactive flow-map route for multi-step behavior and failures; let Johan choose the next depth after the first mental map.

When Johan asks what PRs to review or asks for a PR review plan, prioritize PRs from his own team (listed in `client.md`). Check their open PRs and urgency first, then place other teams' PRs in the remaining review order. If a specific PR is requested, review it while calling out any higher-priority own-team PR that needs timely attention.

## Decision support

Whenever Johan must make a decision and is presented with options, use `my-explain` before asking him to choose. First establish the problem, the relevant mental model, why the decision matters, and the consequences and trade-offs of each option. Give a clear recommendation when the evidence supports one, then ask for the decision. Do not present a bare menu of options without this explanation.

## Accounts and identities

Before operating on a cloud or SaaS system, check `client.md` for which account to use, verify the active identity, and stop to switch if it's the wrong one.
