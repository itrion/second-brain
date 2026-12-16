---
name: tell-my-team
description: "Write a public, MS Teams-ready message from the current chat context and a stated intention."
disable-model-invocation: true
argument-hint: "intention — e.g. this issue, the challenges, the explored approaches, what we decided"
---
Write a message I can paste into Microsoft Teams.

Use the current chat as source material and interpret `$input` as the intention.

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

Default structure:

```markdown
Today I wanted to share a quick note about <topic>

- About <point>: <context>. <why it matters>. <current implication or next step>.

- <Second point>. <practical detail>. <caveat or risk if useful>.

- <Next step or ask>, if there is one.
```

If the chat contains uncertainty, preserve it in the message instead of overstating the conclusion.

If the chat does not contain enough context to write a useful message, ask one concise clarification question.
