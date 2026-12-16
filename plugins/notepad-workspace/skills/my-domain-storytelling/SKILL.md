---
name: my-domain-storytelling
description: "Generate an animated, self-contained HTML domain story (actors, work objects, numbered activities) that explains one or more end-to-end flows and compares them. Use when I ask for a domain story, a flow/sequence diagram I can step through, an end-to-end comparison of two designs or versions, or when my-explain needs a visual for a multi-actor flow."
argument-hint: <flows to explain or compare, e.g. "our version vs theirs, end to end">
---
Produce an animated HTML domain story from `assets/template.html`. Only the data block changes;
the renderer, styles, animation, step list, compare table and keep/discard board are already written.

## Workflow

1. **Ground the story in the source first.** Read the code, specs and evidence for every flow before
   drawing. Each step must be something the system actually does today (or is explicitly marked as
   planned or open). Cite symbols in `detail` (`<code>Class.Method</code>`) and numbers in `notes`.
   If a flow is only partly implemented (spec says X, code does Y), draw what the code does and say so.
2. **Decide the stories (tabs).** Typical sets:
   - comparing two designs: `A · Ours`, `B · Theirs`, `C · Today (both merged)`, `D · Proposed direction`;
   - explaining one flow: one tab per scenario (happy path, failure, retry);
   - always end with `compare` (side by side by concern) and, when a decision is needed, `board`
     (keep / discard / change / decide).
3. **Copy the template** next to where the user keeps notes (not into a repository unless asked):
   `cp <skill>/assets/template.html <dest>/<topic>-flows.html`, then replace only the block between
   `/* === MODEL START` and `/* === MODEL END === */`.
4. **Validate**: `node <skill>/scripts/validate.js <file>`. Fix every ERROR and every WARN (crossed
   nodes, colliding bubbles, cut labels, overflowing text) before showing it.
5. **Look at it.** Open it in the integrated browser and screenshot every tab with "Show all" (see
   Screenshots). Fix anything the validator cannot see, then re-validate.
6. **Hand over** the file link, one line per tab saying what it shows, and the open decisions.
   Register it as an artifact when the user asked for it.

## Model schema

```js
const MODEL = {
  title: 'Topic: A vs B, end to end',           // HTML allowed
  subtitle: 'How to read it + "written from the code on <branch> at <sha>, <date>"',
  stories: {
    key: {
      tab: 'A · Short name', title: 'A. One-line claim of what this flow does', intro: '2-3 sentences',
      view: [width, height],                     // SVG viewBox; ~1200 x (rows * 210 + 100)
      nodes: [{ id, kind: 'person'|'agent'|'system'|'object', label, sub?, x, y }],
      steps: [{ from, to, phase, tone: 'ok'|'warn'|'bad'|'future'|'decide',
                short, text, detail?, bend? }],
      notes: [{ cls: ''|'good'|'open', html }],  // '' = orange caveat, good = green evidence, open = teal decision
    },
  },
  compare: { tab, title, intro, headers: ['', 'A', 'B', ...], rows: [[concern, a, b, ...]] },   // optional
  board: { tab, title, intro, headers: [4], rows: [[piece, from, 'keep'|'discard'|'change'|'decide', why]] }, // optional
};
```

## Domain storytelling rules

- **Actors** act: `person` (humans), `agent` (LLMs and agents, label starts with 🤖), `system`
  (services, workers, gates, label starts with ⚙️). **Work objects** are what they act on: `object`
  (documents, records, requests, signals, edges).
- **One step = one sentence** with actor, verb, work object: "Lead declares each Story's complete
  signal list." `short` is the 1-4 word arrow label shown on the canvas; `text` is the sentence;
  `detail` is the why, the code reference, the numbers.
- **One real thing = one work object.** If two flows write the same record, draw one object and show
  both writers hitting it (an overwrite is visible only when both arrows land on the same box).
- **Tones carry meaning, not decoration**: `ok` normal, `warn` cost or caveat, `bad` a defect or
  harmful outcome, `future` planned work (dashed), `decide` an open decision (put the options in
  `detail` and repeat them in an `open` note).
- **Phases** group steps (Trigger, Run, Validate, Apply, Match, Edges, After the run...). Reuse the
  same phase names across tabs so the user can line the flows up.
- Keep each story to roughly 10-18 steps and 10-17 nodes; split a longer story into two tabs.
- Write plainly; no em dashes in visible text if the output is for the team.

## Layout recipe (fast and collision-free)

- Grid: columns at x = 90, 310, 560, 820, 1070 (or 90, 300, 520, 760, 1000 for 5 boxes per row);
  rows at y = 100, 300, 500, 680. Keep ≥ 20px between box edges.
- Box text fits about 24 characters in `label` and 30 in `sub`; shorten rather than widen.
- Lay the main flow left-to-right along a row, then drop to the next row; put side inputs (lists,
  current state) above or to the right of the actor that reads them.
- `bend` curves an arrow: positive bulges to the **right of the direction of travel**, negative to
  the left. Use it when an arrow would pass through another box or two arrows share a midpoint.
  Typical values 40-140. A straight diagonal through the gap between two boxes in the same row
  collides with the arrow that connects them; bend it or move one box.
- Leave ≥ 40px above any bubble near the top edge for its label.

## Screenshots

Element screenshots hang (Playwright waits for "stable" elements and the active arrow animates
forever). With the integrated browser tools, use `runPlaywrightCode` with page-level clipped shots:

```js
const tabs = await page.evaluate(() => document.querySelectorAll('#tabs button').length);
for (let i = 0; i < tabs; i++) {
  await page.evaluate(i => { document.querySelectorAll('#tabs button')[i].click();
    const all = [...document.querySelectorAll('.controls button')].find(b => b.textContent.includes('Show all'));
    if (all) all.click(); window.scrollTo(0, 0); }, i);
  const box = await page.evaluate(() => { const r = (document.querySelector('.canvas') || document.querySelector('main')).getBoundingClientRect();
    return { x: r.x, y: r.y + window.scrollY, width: r.width, height: r.height }; });
  await page.screenshot({ path: `/tmp/story-${i + 1}.png`, clip: box, fullPage: true, animations: 'disabled' });
}
```

Then `view` each PNG. Click buttons through `page.evaluate`, not locator clicks, for the same reason.
After editing the file, reload with a cache-busting query (`?v=<timestamp>`); a plain reload can
serve the old file. Without the integrated browser: in a scratch folder run `npm i playwright &&
npx playwright install chromium`, then `node <skill>/scripts/screenshot.js <file> /tmp`.

## Files

- `assets/template.html`: renderer plus an example model; replace only the model block.
- `scripts/validate.js`: model checks (references, tones, verdicts, table widths) and layout checks
  (arrows crossing boxes, bubbles on boxes or on each other, cut labels, overflowing text).
- `scripts/screenshot.js`: optional headless screenshots of every tab.
