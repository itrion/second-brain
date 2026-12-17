---
name: tell-my-team
description: "Draft a formatted, copy-ready Microsoft Teams message with clickable links from the current chat context. Use whenever Johan asks for a message to send or copy into Teams."
argument-hint: "intention — e.g. this issue, the challenges, the explored approaches, what we decided"
---
Write a formatted message I can copy into Microsoft Teams.

Use the current chat as source material. Interpret `$input` as the intention when present; otherwise infer the requested communication goal from the conversation.

Examples:

- `/tell-my-team this issue`
- `/tell-my-team the challenges`
- `/tell-my-team the explored approaches`
- `/tell-my-team what we decided`
- `/tell-my-team the status and next steps`

Follow this workflow:

1. Identify the intended communication angle from `$input`.
2. Extract only the relevant signal from the current chat.
3. Write a standalone public-facing message for the team.
4. Use Johan's communication style when available from `memory/johan-communication-style.md`.
5. Do not mention local notes, private files, workspace folders, Copilot sessions, debug folders, internal memory files, or local paths.
6. Do not include a preface, analysis, or explanation. Return only the Teams-ready message.
7. Never use an em dash ("—") anywhere in the message. This is being written in Johan's name, and the em dash is a telltale sign of AI-generated text. Use a period, comma, or "and"/"since"/"which" instead, whatever reads most naturally.

## Copy-ready delivery

Fixgram's working pattern is a `writing` block with `variant="chat_message"`. Use that same rendered block for every Teams message draft, with a short title and a unique id. Put the complete message inside it. Do not use a Markdown quote, code fence, or plain-text-only response for the message. The user copies the rendered block into Teams.

Use Markdown emphasis, lists, and descriptive links inside the block. When the source provides a PR, Jira, or shared-document URL, link the relevant words, for example `[PR #146](https://github.com/...)`. Do not replace a known URL with an unlinked `#146`, and do not invent URLs.

```text
:::writing{variant="chat_message" id="<unique-id>" title="<short title>"}
Hi team,

**What changed:** The [publishing PR](https://github.com/example/repo/pull/146) is merged.

**Next step:** Agree on the owner.
:::
```

The fence above illustrates the syntax only. The actual answer must contain the writing block directly, not inside a fence. If this client does not render writing blocks, use its rich-text/HTML delivery capability where available; otherwise provide a rendered HTML file with a copy control that writes both `text/html` and `text/plain` to the clipboard. Do not claim a plain Markdown paste will retain formatting in Teams.

Default structure:

```markdown
Today I wanted to share a quick note about <topic>

- About <point>: <context>. <why it matters>. <current implication or next step>.

- <Second point>. <practical detail>. <caveat or risk if useful>.

- <Next step or ask>, if there is one.
```

If the chat contains uncertainty, preserve it in the message instead of overstating the conclusion.

If the chat does not contain enough context to write a useful message, ask one concise clarification question.
