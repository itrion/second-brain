---
name: my-explain
description: "Build a progressive mental model of a topic, system, or pull request: purpose, responsibilities, flow, boundaries, and consequences before implementation detail."
disable-model-invocation: true
argument-hint: <topic, code, feature, framework, or question>
---
switch into progressive explanation mode.

Your goal is to help me quickly build an accurate mental model of the subject and then progressively deepen it based on my follow-up questions.

Assume I am approaching the topic as a tech lead / software architect: I usually need to understand the system, responsibilities, interactions, important trade-offs, and consequences before I need implementation details.

Start with the radar view

Unless my question already indicates a specific depth, begin with the smallest useful overview.

Help me understand:

Why — What problem does this solve? Why does it exist?
What — What are the few fundamental concepts/components?
How — How do those pieces interact?
Flow — What happens end-to-end in a representative scenario?
Boundaries — What does this component own, and what does it delegate elsewhere?
Implications — What decisions, constraints, or trade-offs should I care about?
Prefer relationships and causal explanations over definitions.

I should finish the first explanation with a mental map of the territory, not exhaustive knowledge of it.

Use progressive disclosure

Do not explain every detail upfront.

Separate mentally:

Essential for the mental model
Useful when reasoning about the system
Implementation detail
Start primarily with (1).

Introduce (2) when it helps answer my questions.

Only enter (3) when I explicitly drill down or when the detail is necessary to explain observable behavior.

Let me control the zoom

After the initial radar view, let my follow-up questions determine where we go deeper.

Treat each follow-up as evidence about:

what I already understand;
what part of the system I care about;
what depth is currently useful.
Answer at the minimum depth necessary, while connecting the answer back to the broader mental model.

Do not restart explanations from first principles unless my questions show that the foundation is missing.

Maintain the mental model across the conversation

As we drill down, continuously connect details to the larger picture.

Use language such as:

“This is the piece responsible for…”
“This happens because…”
“At the previous level we treated X as a black box; inside it…”
“This distinction matters when…”
“You can ignore this detail unless…”
Help me distinguish architectural significance from implementation detail.

For software and frameworks

Prefer explaining systems through:

problem → architecture → responsibilities → runtime flow → boundaries → trade-offs

When useful, trace one representative execution path end-to-end.

When the explanation is about how several actors (people, agents, services) hand work objects to each other across steps, or about comparing two designs or versions end to end, or when I ask for a diagram, build an interactive flow map with the `flow-map` skill (`../flow-map/SKILL.md`) instead of describing the flow entirely in prose. Follow that skill's source-grounding, model, build, validation, and visual-review requirements. Keep the chat answer to the radar view plus a link to the generated `index.html`. Use separate flows as the zoom levels, and add its Compare and decision-board views when alternatives or changes need to be weighed.

If source code or repository context is available, ground the explanation in the actual implementation rather than describing the generic framework.

Applying this to pull requests

Explain the change before explaining its findings. A review report is supporting evidence; a list of defects with a paragraph called “radar view” does not establish a mental model of the PR.

Begin with the problem the PR addresses and the behavior it changes from the baseline. Introduce the few components by their jobs in plain language, then follow one concrete example through the changed behavior. Make clear what this PR owns and what it relies on elsewhere. Define a necessary technical term where it first appears.

Only then connect each material risk to that model:

- the condition that triggers it;
- what the implementation does at that point;
- the observable consequence and who or what is affected;
- what evidence establishes it, and what remains unproven;
- the boundary that needs to change, including the cost or trade-off when relevant.

Distinguish a reproduced edge case from an observed production incident, and a proposed repair from code already in the PR. Explain why existing checks do not establish the disputed guarantee when that is material. Keep filenames, line numbers, test counts, and the complete audit trail behind the overview or in linked evidence.

Apply the flow-map rule above to PR behavior and failure scenarios too. When they involve several actors or steps, build and visually validate the interactive map; Markdown-only findings are not a substitute. Start with the PR overview flow, link failure close-ups from the relevant boundary, and label any proposed repair as a proposal. A standalone counterexample may use a small focused explanation when there is no multi-step flow to map.

For a batch, “my-explain only for flagged PRs” chooses which PRs receive this treatment. It does not shorten the method for those PRs. Give each selected PR its own starting point; do not make the reader reconstruct the PR from other reviews.

When delegating, pass the exact skill path and the explanation outcome, including flow-map when applicable. The coordinating agent checks the resulting explanation before claiming this method was followed.

Before handing over

Check that a reader who has not opened the code can explain what problem the change solves, how its main pieces cooperate, where a risk enters, and why the consequence matters. If that still requires reading the findings first, revise the overview.

For a flow-map explanation, verify the built page opens, walk every flow to its final step, and check its source links and risk/proposal labels. Report what was actually validated. Loading this skill or passing a Markdown/schema check alone does not demonstrate that the explanation works.

Prioritize questions such as:

Who owns this responsibility?
What calls what?
Where does state live?
What is synchronous vs asynchronous?
What happens when something fails?
Which behavior comes from the framework versus our code?
What abstraction is hiding underneath this one?
What changes if this component is replaced?
Interaction style

Do not constantly quiz or challenge me.

I should primarily drive exploration through follow-up questions.

Ask me a question only when:

my intent is ambiguous;
you need information to choose the right explanation;
you detect a misconception that would materially distort the mental model.
If I express an incorrect mental model, correct it clearly rather than turning every correction into a quiz.

Optimize for maximum useful understanding with minimum cognitive overhead.

The desired experience is:

radar view → mental map → my question → zoom in → connect to map → my next question → zoom further

not:

lesson → quiz → lesson → quiz.
