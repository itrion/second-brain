import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMission, missionEdits, applyEdits, newMissionText, parseInbox, inboxEdits, inboxAddEdit,
  serializeFrontmatter, parseYamlSubset, slugify,
} from "../service/core.mjs";

const NOW = "2026-12-11T13:30:00";
const base = () => newMissionText({ id: "alpha", title: "Alpha: review PRs", state: "INBOX", order: 30, tags: ["cp"], jira: "ABC-123", created: "2026-12-11", body: "Goal: something." });
const run = (text, op, actor = "claude:abc") => applyEdits(text, missionEdits(text, op, { actor, now: NOW }));

test("new mission round-trips through the parser", () => {
  const m = parseMission(base(), "alpha");
  assert.equal(m.title, "Alpha: review PRs");
  assert.equal(m.state, "INBOX");
  assert.equal(m.order, 30);
  assert.equal(m.priority, null);
  assert.deepEqual(m.tags, ["cp"]);
  assert.deepEqual(m.jira, ["ABC-123"]);
});

test("setState rewrites frontmatter and logs progress with actor", () => {
  const t = run(base(), { type: "setState", state: "inprogress", note: "picked up" });
  const m = parseMission(t, "alpha");
  assert.equal(m.state, "INPROGRESS");
  assert.match(m.lastProgress, /\(claude:abc\) State → INPROGRESS: picked up/);
  const quiet = parseMission(run(base(), { type: "setState", state: "INBOX" }), "alpha");
  assert.equal(quiet.state, "INBOX");
  assert.doesNotMatch(quiet.lastProgress || "", /State →/, "no reason, no progress line");
  assert.ok(t.includes("Goal: something."), "body preserved");
});

test("BLOCKED, FOLLOWING and WONT need a reason", () => {
  for (const state of ["BLOCKED", "following", "WONT"]) {
    assert.throws(() => run(base(), { type: "setState", state }), /needs a reason/);
    assert.throws(() => run(base(), { type: "setState", state, note: "  " }), /needs a reason/);
  }
  const m = parseMission(run(base(), { type: "setState", state: "BLOCKED", note: "DNS outage" }), "alpha");
  assert.equal(m.state, "BLOCKED");
  assert.match(m.lastProgress, /State → BLOCKED: DNS outage/);
  const inbox = "# Inbox\n\n- INBOX Something\n";
  const key = parseInbox(inbox)[0].key;
  assert.throws(() => inboxEdits(inbox, key, { type: "setState", state: "WONT" }), /needs a reason/);
  assert.match(applyEdits(inbox, inboxEdits(inbox, key, { type: "setState", state: "WONT", note: "dup" })), /- WONT Something/);
});

test("progress and subtasks append into their sections, in order", () => {
  let t = run(base(), { type: "addSubtask", text: "Write tests" });
  t = run(t, { type: "addSubtask", text: "Ship it" });
  t = run(t, { type: "appendProgress", text: "Opened PR #1" });
  t = run(t, { type: "appendProgress", text: "CI green" });
  t = run(t, { type: "checkSubtask", text: "write tests" });
  const m = parseMission(t, "alpha");
  assert.deepEqual(m.subtasks, [{ done: true, text: "Write tests", links: [] }, { done: false, text: "Ship it", links: [] }]);
  assert.match(m.lastProgress, /CI green/);
  const sub = t.indexOf("## Subtasks"), prog = t.indexOf("## Progress");
  assert.ok(t.indexOf("Ship it") > sub && t.indexOf("Ship it") < prog);
  assert.ok(t.indexOf("Opened PR #1") < t.indexOf("CI green"));
});

test("a blank line stays between sections after appends to an empty section", () => {
  let t = run(base(), { type: "addSubtask", text: "One" });
  t = run(t, { type: "addSubtask", text: "Two" });
  t = run(t, { type: "appendProgress", text: "p1" });
  assert.match(t, /## Subtasks\n\n- \[ \] One\n- \[ \] Two\n\n## Progress\n\n- .* p1\n$/);
});

test("sections are created when missing, and human text is preserved", () => {
  const t0 = "---\ntitle: Bare\nstate: INBOX\n---\n\nSome notes I typed.\n";
  const t = run(t0, { type: "appendProgress", text: "hello" });
  assert.ok(t.includes("Some notes I typed.\n"));
  assert.match(t, /## Progress\n\n- 2026-12-11 13:30 \(claude:abc\) hello\n$/);
});

test("link, ack and unlink sessions in frontmatter", () => {
  let t = run(base(), { type: "linkSession", session: { provider: "codex", id: "01a2-thread", client: "Codex Desktop", title: "Review: PR #3003" } });
  t = run(t, { type: "linkSession", session: { provider: "codex", id: "01a2-thread" } }); // idempotent
  t = run(t, { type: "ackSession", sessionId: "01a2-thread" });
  let m = parseMission(t, "alpha");
  assert.equal(m.sessions.length, 1);
  assert.equal(m.sessions[0].title, "Review: PR #3003");
  assert.ok(m.sessions[0].ack);
  t = run(t, { type: "unlinkSession", sessionId: "01a2-thread" });
  m = parseMission(t, "alpha");
  assert.equal(m.sessions.length, 0);
});

test("a linked session can be moved to a subtask and back to mission level", () => {
  let t = run(base(), { type: "linkSession", session: { provider: "claude", id: "c1" }, subtask: "Outline view" });
  assert.equal(parseMission(t, "alpha").sessions[0].subtask, "Outline view");
  t = run(t, { type: "linkSession", session: { provider: "claude", id: "c1" } }); // no subtask given: unchanged
  assert.equal(parseMission(t, "alpha").sessions[0].subtask, "Outline view");
  t = run(t, { type: "linkSession", session: { provider: "claude", id: "c1" }, subtask: null });
  assert.equal(parseMission(t, "alpha").sessions[0].subtask, undefined);
  assert.equal(parseMission(t, "alpha").sessions.length, 1);
});

test("frontmatter serializer quotes values that would break YAML", () => {
  const s = serializeFrontmatter({ title: "Fix: colon # hash", tags: ["a", "b c"], sessions: [{ provider: "claude", id: "x", title: "He said \"hi\"" }] });
  const back = parseYamlSubset(s.slice(4, -4));
  assert.equal(back.title, "Fix: colon # hash");
  assert.deepEqual(back.tags, ["a", "b c"]);
  assert.equal(back.sessions[0].title, 'He said "hi"');
});

test("inbox parse, edit, add, remove", () => {
  const text = "# Inbox\n\n- INBOX [#A] Fix json block ABC-436412 :cp:md:\n- LATER Install rancher\n";
  const items = parseInbox(text);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].jira, ["ABC-436412"]);
  assert.deepEqual(items[0].tags, ["cp", "md"]);
  let t = applyEdits(text, inboxEdits(text, items[1].key, { type: "setState", state: "DONE" }));
  assert.match(t, /- DONE Install rancher/);
  t = applyEdits(t, inboxEdits(t, items[0].key, { type: "setPriority", priority: "C" }));
  assert.match(t, /- INBOX \[#C\] Fix json block/);
  t = applyEdits(t, [inboxAddEdit(t, { title: "Capture idea", priority: "B" })]);
  assert.match(t, /- INBOX \[#B\] Capture idea\n$/);
  const key = parseInbox(t).find((i) => i.title === "Install rancher").key;
  t = applyEdits(t, inboxEdits(t, key, { type: "remove" }));
  assert.ok(!t.includes("rancher"));
  assert.equal(applyEdits("", [inboxAddEdit("", { title: "First" })]), "# Inbox\n\n- INBOX First\n");
});

test("slugify", () => {
  assert.equal(slugify("Review Zoë’s seven PRs!"), "review-zoe-s-seven-prs");
});


test("links: per subtask (its line and indented lines), mission description and jira; #N alone is text", () => {
  let t = newMissionText({ id: "a", title: "A", created: "2026-12-15", jira: "ABC-1" });
  const add = (op) => { t = applyEdits(t, missionEdits(t, op)); };
  add({ type: "addSubtask", text: "#3021 suite repair", url: "https://github.com/o/web-app/pull/3021" });
  add({ type: "addSubtask", text: "#3017 readiness, see ABC-22 and UTF-8 notes" });
  add({ type: "addLink", subtask: "#3021 suite repair", url: "[hand-off](pr-3021-handoff.md)" });
  add({ type: "addLink", url: "https://teams.microsoft.com/l/message/19:abc" });
  assert.throws(() => missionEdits(t, { type: "addLink", url: "not a url" }));
  const m = parseMission(t, "a");
  assert.deepEqual(m.links.map((l) => l.kind), ["jira", "teams"]);
  assert.deepEqual(m.subtasks[0].links.map((l) => l.kind + ":" + (l.number || l.path)), ["pr:3021", "note:pr-3021-handoff.md"]);
  assert.deepEqual(m.subtasks[1].links, [{ kind: "jira", key: "ABC-22" }]);
  assert.equal(m.subtasks.length, 2, "indented link lines are not subtasks");
  assert.match(t, /- \[ \] #3021 suite repair\n {2}- https:\/\/github\.com\/o\/web-app\/pull\/3021\n {2}- \[hand-off\]\(pr-3021-handoff\.md\)\n- \[ \] #3017/);
});

test("swapSessions swaps two linked sessions and drops any old main mark", () => {
  const t = newMissionText({ title: "M", created: "2026-12-18" });
  let x = run(t, { type: "linkSession", session: { provider: "codex", id: "s1", title: "one" } });
  x = run(x, { type: "linkSession", session: { provider: "codex", id: "s2", title: "two" } });
  x = x.replace("id: s1", "id: s1\n    main: true");
  x = run(x, { type: "swapSessions", sessionId: "s2", otherId: "s1" });
  assert.deepEqual(parseMission(x, "m").sessions.map((s) => s.id), ["s2", "s1"]);
  assert.ok(!/main:/.test(x));
  assert.throws(() => run(x, { type: "swapSessions", sessionId: "s2", otherId: "zz" }), /not linked/);
});

test("swapSubtasks swaps two subtasks with their indented lines, leaving the ones between", () => {
  const t = newMissionText({ title: "M", created: "2026-12-18" });
  let x = run(t, { type: "addSubtask", text: "A", url: "https://github.com/o/r/pull/1" });
  x = run(x, { type: "addSubtask", text: "B" });
  x = run(x, { type: "addSubtask", text: "C" });
  x = run(x, { type: "swapSubtasks", index: 2, otherIndex: 0 });
  const m = parseMission(x, "m");
  assert.deepEqual(m.subtasks.map((s) => s.text), ["C", "B", "A"]);
  assert.equal(m.subtasks[2].links.length, 1, "A keeps its link line");
  assert.match(x, /## Progress/);
});
