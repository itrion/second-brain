---
name: tell-my-team
description: "Draft a formatted, copy-ready Microsoft Teams message with clickable links from the current chat context. Use whenever Johan asks for a message to send or copy into Teams."
argument-hint: "intention — e.g. this issue, the challenges, the explored approaches, what we decided"
---
Write a formatted message I can copy into Microsoft Teams.

Use the current chat as source material. Interpret `$input` as the intention when present; otherwise infer the requested communication goal from the conversation.

## Required communication skill

Before writing or reviewing a message, load the installed `fullstack-dev-kit:tam-communication` skill (the TAM communication guidance Johan refers to as `tam-communicate`). Resolve its location from the active skill catalog rather than hardcoding a versioned cache path. Read its `SKILL.md`, required `references/security.md`, shared policy, and relevant knowledge-contract guidance, then follow its AUTHOR, REVIEW, or LEARN workflow, including the local knowledge resolver and final communication checklist.

TAM communication governs message framing, audience fit, honesty, references, review feedback, learning consent, and sending boundaries. This skill adds Teams delivery, Johan's draft comparison, and `my-explain` before proposals or decisions. Apply explicit user instructions and confirmed audience preferences, including brief but self-contained messages for busy recipients. Use the rich-text delivery below instead of TAM's generic fenced-text fallback when formatting and clickable links are required. Follow TAM's mode-specific review outputs unless Johan requests one final message.

Keep the shared policy in the companion skill; do not copy it here. If it is unavailable, search the installed skills by name and report the missing dependency instead of claiming its instructions were followed. Missing personalization data must not block drafting; use TAM's documented fallback.

Examples:

- `/tell-my-team this issue`
- `/tell-my-team the challenges`
- `/tell-my-team the explored approaches`
- `/tell-my-team what we decided`
- `/tell-my-team the status and next steps`

Follow this workflow:

1. Use TAM communication to select the mode and frame the audience, channel, objective, necessary context, real urgency, and references. Resolve the relevant communication knowledge through its local resolver.
2. Read Johan's current draft and relevant messages already sent, when available. Compare them with the latest assistant proposal before revising. Treat his edits as the current version and preserve intentional improvements. If the current unsent draft is inaccessible, request its text once and continue independent verification; never pretend the Teams connector can read the composer.
3. If the message proposes an action, asks for a decision, or commits Johan to an approach, use `../my-explain/SKILL.md` first. Explain the problem, responsibilities, flow, evidence, uncertainty, trade-offs, and recommendation. Keep this explanation outside the message. A request to review or understand a draft is a review stage, not permission to skip ahead to a final message.
4. Extract only relevant, verified context. Distinguish implemented behavior, historical proof, the proposed path, and decisions still open. Refresh time-sensitive claims before using them.
5. Write a standalone team-facing message, using `memory/johan-communication-style.md` when available. Check links to concrete references: PRs, Jira items, workflows, proof runs, decision threads, documentation, and contacts. Link the first meaningful mention of each source; a linked PR does not replace a direct link to a specific proof or decision. Use verified `mailto:` links for contacts when helpful. Do not invent URLs.
6. Do not mention local notes, private files, workspace folders, Copilot sessions, debug folders, internal memory files, or local paths inside the team-facing message.
7. When Johan asks for the final copyable message, return only the message in the delivery format below. During review or explanation, provide the requested analysis and avoid presenting an unfinished draft as ready to send.
8. Never use an em dash ("—") in the message. Use a period, comma, or conjunction.
9. After sending, retrieve the actual sent message when accessible, or use the version Johan supplies. Compare proposal → user revision → sent version for changes in meaning, context, tone, links, formatting, and the ask. Record meaningful differences in the mission. Follow TAM's LEARN consent and scope rules before saving reusable preferences; an explicit request to remember something already supplies consent. Do not persist inferred patterns without confirmation, call an unsent draft a sent example, or require Johan to repeat a preference already recorded.

## Copy-ready delivery

Fixgram's working pattern is a `writing` block with `variant="chat_message"`. Use that same rendered block for every Teams message draft, with a short title and a unique id, in hosts that render it (Claude, Codex). In GitHub Copilot in VS Code, follow [GitHub Copilot in VS Code](#github-copilot-in-vs-code) instead. Put the complete message inside it. Do not use a Markdown quote, code fence, or plain-text-only response for the message. The user copies the rendered block into Teams.

Use Markdown emphasis, lists, and descriptive links inside the block. When the source provides a PR, Jira, or shared-document URL, link the relevant words, for example `[PR #146](https://github.com/...)`. Do not replace a known URL with an unlinked `#146`, and do not invent URLs.

```text
:::writing{variant="chat_message" id="<unique-id>" title="<short title>"}
Hi team,

**What changed:** The [publishing PR](https://github.com/example/repo/pull/146) is merged.

**Next step:** Agree on the owner.
:::
```

The fence above illustrates the syntax only. The actual answer must contain the writing block directly, not inside a fence. Do not claim a writing block guarantees formatting across clients. If Johan reports lost formatting, provide the HTML copy page below instead of repeating the same unverified copy route.

### HTML copy page

Build an offline page with `python3 scripts/build_copy_page.py message.json <output.html>`. The JSON contains `title` and `html`, a message fragment using paragraphs, `<strong>` headings, lists, and `<a href="…">` links. The script embeds the fragment in `assets/copy-message.html`. Open the page in a browser and use **Copy formatted message**, then paste normally into Teams. It writes both `text/html` and `text/plain`; the plain fallback retains link URLs. The message remains editable in the page.

Validate the generated page and clipboard behavior when the browser surface is available. If unavailable, state that limit; do not mark a real Teams paste as verified. Never send the message as a workaround for a copy problem without authorization.

### GitHub Copilot in VS Code

Copilot Chat in VS Code does not render the `:::writing` block: it shows the directive as literal text, and copying from the chat loses bold text and links. In Copilot, do not use the writing block. Deliver the message this way instead:

1. Write the message JSON (`title` and an `html` fragment, as for the HTML copy page) to a temporary file outside the repository, for example `/tmp/tell-my-team/<id>.json`.
2. Put it on the clipboard with `python3 scripts/copy_to_clipboard.py <file>.json` (macOS). It writes the HTML with links and formatting plus a plain-text fallback that keeps each link's URL, the same flavors a browser copy produces. It validates the fragment with the same rules as `build_copy_page.py`.
3. Confirm the clipboard holds both flavors (`osascript -e 'clipboard info'` lists `«class HTML»` and `«class utf8»`) before saying it is copied.
4. In the chat reply, show the same message as normal Markdown, with no fence and no directive, so Johan can read it. Then say it is already on the clipboard and that a normal paste in Teams keeps the formatting.
5. If Johan wants to edit it before pasting, or the clipboard write fails, also build the HTML copy page and open it in his default browser with `open <output.html>`. That page has its own **Copy formatted message** button.

Do not call a Teams paste verified: the script proves only what the clipboard holds. When Johan changes the draft in the chat, regenerate the JSON and copy it again rather than asking him to fix the formatting by hand.

Default structure:

```markdown
Today I wanted to share a quick note about <topic>

- About <point>: <context>. <why it matters>. <current implication or next step>.

- <Second point>. <practical detail>. <caveat or risk if useful>.

- <Next step or ask>, if there is one.
```

If the chat contains uncertainty, preserve it in the message instead of overstating the conclusion.

If the chat does not contain enough context to write a useful message, ask one concise clarification question.
