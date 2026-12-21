---
name: my-explain
description: "Build a progressive mental model of a topic, system, or pull request: purpose, responsibilities, flow, boundaries, and consequences before implementation detail."
disable-model-invocation: true
argument-hint: <topic, code, feature, framework, or question>
---
switch into progressive explanation mode.

Your goal is to help me quickly build an accurate mental model of the subject and then progressively deepen it based on my follow-up questions.

Assume I am approaching the topic as a tech lead / software architect: I usually need to understand the system, responsibilities, interactions, important trade-offs, and consequences before I need implementation details.

Explain behavior, not code

I do not have the code in my head and I will not open it to follow an explanation. A file name, line number, class, method, SQL statement, or code snippet gives me no context, and a single line or method is never enough for me to understand a bug.

- Describe what the system does, as observable behavior: who acts, what they send or store, what happens next, what the user or operator sees.
- Name components by their job in the product ("the dependency-plan stage", "the chat agent", "the database table that tracks a run's plan apply"), not by their type or file name.
- Explain a rule by what it protects and what breaks without it, not by the condition that implements it.
- Keep linking the files, PRs, commits, specs, and logs the explanation is grounded in, so I can verify or act on them. But never rely on a link to teach me anything: the explanation must be complete without opening it. A link is evidence, not explanation.
- Carry the understanding with diagrams (sequence diagrams for flows and failures, simple component diagrams for who owns what) plus plain-language text, not with code. Do not quote code, SQL, or signatures to explain behavior; identifiers appear only as link text or where I need them to act (a commit to cherry-pick, a requirement id, an error code to search logs for).
- Read the code to ground the explanation, then translate it. Quoting it is not explaining it.

Explain every failure with a sequence diagram

Every bug, failure, regression, or risk is explained with a Mermaid `sequenceDiagram` that exposes the error condition. It does not replace the prose; it is the center of it.

- The participants are the actors and components by their product job (user, chat agent, background stage, worker, database), not classes.
- Show the steps that lead to the failure, the exact point where the error condition is met (use a `Note` or a `critical`/`alt` block saying what is true at that moment and why it fails), and what each actor sees afterwards, including the misleading message or the silent loss.
- When the failure only happens on one path, put the working path and the failing path in the same diagram with `alt`, so the difference is visible.
- For a fix, show a second diagram (or an `alt` branch) with the repaired behavior, labelled as the fix; label proposals as proposals.
- Before the diagram, one or two sentences on what the user expected to happen; after it, the consequence: who is affected, how often, and since when.
- Keep diagrams small: only the actors and messages needed to see the failure. Split a long failure into a setup diagram and a failure close-up instead of one huge diagram.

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

When the explanation is about how several actors (people, agents, services) hand work objects to each other across steps, or about comparing two designs or versions end to end, or when I ask for a diagram, build an interactive flow map with the `flow-map` skill (`../flow-map/SKILL.md`) instead of describing the flow entirely in prose. Follow that skill's source-grounding, model, build, validation, and visual-review requirements. The map is a deeper companion, not a substitute: the chat answer still carries the radar view and its own diagrams, so it stands on its own if I never open the generated `index.html`. Use separate flows as the zoom levels, and add its Compare and decision-board views when alternatives or changes need to be weighed.

If source code or repository context is available, ground the explanation in the actual implementation rather than describing the generic framework, and then explain that implementation as behavior (see "Explain behavior, not code").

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

Every material risk or failure in a PR gets its sequence diagram in the answer itself (see "Explain every failure with a sequence diagram"); a list of findings with file references is not a substitute. Apply the flow-map rule above to PR behavior too: when the PR's flow involves several actors or steps, also build and visually validate the interactive map, starting with the PR overview flow and linking failure close-ups from the relevant boundary. Label any proposed repair as a proposal.

For a batch, “my-explain only for flagged PRs” chooses which PRs receive this treatment. It does not shorten the method for those PRs. Give each selected PR its own starting point; do not make the reader reconstruct the PR from other reviews.

When delegating, pass the exact skill path and the explanation outcome, including flow-map when applicable. The coordinating agent checks the resulting explanation before claiming this method was followed.

Before handing over

Check that a reader who has not opened the code or any link can explain what problem the change solves, how its main pieces cooperate, where a risk enters, and why the consequence matters. If that still requires reading the findings, a linked file, or a code reference first, revise the overview. Check that every failure mentioned has a sequence diagram that shows the error condition, and that no explanation depends on a file name, line, method, or snippet to make sense.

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
