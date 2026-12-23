# Johan Communication Style

## Purpose

This file captures Johan's preferred style for public/team-facing messages.

Use it when drafting:

- Teams messages
- weekly updates
- standup updates
- meeting follow-ups
- stakeholder summaries

When Johan provides a final message he actually sent, treat it as stronger evidence than the assistant's earlier draft and update this style profile when the pattern is reusable.

## Current Style Profile

- Be proactive in requests to other people: anticipate the recipient's next practical question and include the information needed to act in the first message. If asking for access, provide the exact people and email addresses, scope, and duration when available; do not offer to send essential details later.
- Direct but conversational.
- Adapt length to the recipients' availability, using the audience preferences in `client.md`. For busy stakeholders, write a short, self-contained message with the minimum context needed to understand the issue, why it matters, and the proposed action or decision. Link supporting detail; preserve essential context in the message itself.
- Technical expertise does not imply familiarity with the current task. For a reader who has not followed the work, establish the initiative, its purpose and the desired result before implementation status or a request. Before finalizing, check that they can understand what is happening and answer the ask without opening any links. Keep technical evidence linked; do not make the reader reconstruct the context from it.
- Writes in first person when sharing personal context: `Today I had a conversation...`.
- Names the person or team involved when it adds useful context.
- Uses short introductory framing before bullets.
- Uses bullets for distinct observations, not for every sentence.
- Keeps technical nuance and caveats instead of over-polishing them away.
- Uses plain engineering language: `gap`, `useful improvement`, `existing frontend components`, `technical slice`, `codebase`.
- Prefers practical takeaways over polished executive-summary language.
- Keeps uncertainty explicit when useful: `<name> is not sure...`, `seems to be...`.
- Avoids sounding like a formal report unless explicitly asked.
- For multi-day DSU updates, group short first-person bullets by day, link the relevant PRs and Jira items, and end with the current technical focus. Johan's message actually sent on 2026-11-16 followed this shape and included specific work omitted from the earlier assistant draft.
- For DSU updates, give each distinct work item its own bullet. Group related items under a short parent bullet with one sub-bullet per item; avoid packing several items onto one line. Keep `Blockers or delayers` for actual issues, CI/CD failures, and PM requests; place completed unplanned work and planning work under `What I did today`.
- Johan's posted 2026-12-10 DSU used only current work and a single active blocker, omitting older unsent draft items and resolved interruptions. Prefer that concise continuation when the latest posted update already covers earlier work.

## Message Shape

- Deliver Teams drafts in a Fixgram-style `:::writing{variant="chat_message" ...}` block so Johan can use the rendered copy control. Preserve bold text and descriptive clickable links to PRs, Jira items, and shared documents. Never return only plain text or raw Markdown when he asks for a message to copy into Teams. GitHub Copilot in VS Code does not render that block (it shows as literal text and a copy loses the formatting): there, put the message on the clipboard as HTML with the `tell-my-team` skill's `copy_to_clipboard.py` and show it as normal Markdown in the reply.
- Before finalizing a message, compare Johan's current draft and relevant sent messages with the assistant proposal. Preserve his intentional edits. For proposals and decisions, explain the approach with `my-explain` before presenting a final message. After sending, compare the actual sent version and update reusable preferences as part of continuous improvement.
- Link specific evidence and operational references, including workflows, proof runs, decision threads, catalog documentation, and verified contact addresses. Linked PR numbers alone are insufficient when the message relies on those other references.
- His [2026-12-17 posted Agent Registry message](https://teams.microsoft.com/l/message/19:904b5075bd254f64928163b2596c2d37@thread.v2/1797515228485?context=%7B%22contextType%22%3A%22chat%22%7D) supersedes the earlier draft-only section template. It combines the greeting with the specific topic, then uses short paragraphs for completed work, the remaining setup question and its evidence, and one directly addressed ask. Bold highlights the topic and practical takeaways; source and contact links are inline. Teams returned bold markup, hyperlinks and an actual recipient mention in the sent message. This verifies the sent content, not which copy mechanism was used.
- In that sent example, Johan replaced the impersonal fallback (`the next technical step is...`) with his own conditional offer (`I could reach... for some assistance`). When he supplies that ownership, preserve it. Do not invent commitments, urgency, or a request for leaders to intervene. The example omitted general discovery benefits and repeated release reassurance; retain essential context and assess each omission for the particular audience rather than treating it as a blanket rule.

Preferred shape for a Teams-style note:

1. Short opener with context.
2. Blank line.
3. Bullets grouped by topic.
4. Each bullet can be a compact paragraph when the idea needs nuance.
5. No local/private file references.

Example shape:

```markdown
Today I had a conversation with <person/team> and here are some interesting notes about that

- With regard to <topic>: <observation>. <why it matters>. <possible improvement>.

- <Second topic>. <current limitation>. <practical next step or implication>.

- About <product/process>, <balanced assessment>. <what still needs to happen>. <connection to previous team work if relevant>.
```

## Public Output Constraints

- Do not mention local workspace files, private folders, Copilot distiller artifacts, or personal note filenames.
- Public links should be limited to systems the audience can access, such as Jira, PRs, or shared team documents.
- Internal notes can inform the message, but the final text should read as a standalone team update.

## Learned Example

Johan's final version for a Teams note:

```markdown
Today I had a conversation with <engineer> (engineer of <another team's product>) and here are some interesting notes about that

- With regard using the export function of figma: They use that a lot but there's a significant gap. The information exists in the export, but not always in a format agents can interpret well. A useful improvement would be an intermediate step that converts the component/style tree into cleaner JSON or Markdown, and can also compare it against the existing frontend components.

- That would let us detect when a reusable component already exists, flag style mismatches, or warn when a change would affect a shared component. Even if Figma is less prioritized right now because of the interest in v0, it still matters for work that is already defined in Figma (<name> is not sure they will migrate the portal from Figma)

- About Ideas, it helps generate features and stories, but it is not enough by itself. The stories still need to be reviewed against the codebase to avoid overlap and make sure they are independent and executable. The most useful flow seems to be: generate the feature with Ideas, then use Copilot to validate whether the technical slice makes sense against the existing code (the same thing we did during PI planning)
```

Reusable patterns from the example:

- Keep the opener simple and human.
- Preserve parenthetical context when it clarifies source or uncertainty.
- Prefer `About X` / `With regard to X` topic starters for bullets.
- Do not over-compress long bullets if the nuance matters.
- Mention prior comparable work when it helps the team anchor the idea.
