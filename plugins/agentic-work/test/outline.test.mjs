import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const o = require("../extension/outline.js");
const now = Date.parse("2026-12-15T12:00:00Z");
const S = (id, status, title, subtask) => ({ provider: "codex", id, title, status, archived: false, subtask: subtask || null, lastActivity: now - 3600000 });

function snap() {
  return {
    missions: [
      { id: "aws", title: "Agentic work system", state: "INPROGRESS", order: 10, tags: ["tools"], jira: [], created: "2026-12-11", lastActivity: now - 60000,
        subtasks: { done: 1, total: 2 }, subtaskList: [{ text: "Iteration one", done: true }, { text: "Chat panel", done: false, links: [{ kind: "pr", url: "https://github.com/o/r/pull/1", repo: "o/r", number: "1" }] }], links: [{ kind: "jira", key: "ABC-9" }],
        sessions: [S("s1", "needs-input", "Review install script"), S("s2", "running", "Outline folding", "Chat panel")] },
      { id: "pay", title: "Markdown json blocks", state: "INPROGRESS", order: 20, tags: [], jira: ["ABC-417405"], created: "2026-12-14", lastActivity: 0,
        subtasks: { done: 0, total: 0 }, subtaskList: [], sessions: [S("s5", "unread", "Renderer spike")] },
      { id: "old", title: "Install tools", state: "DONE", order: 5, tags: [], jira: [], created: "2026-12-01",
        subtasks: { done: 1, total: 1 }, subtaskList: [{ text: "Hooks", done: true }], sessions: [S("s4", "offline", "Install and verify")] },
    ],
    inbox: [{ key: "i1", line: 2, title: "Call Alex", state: "INBOX", jira: [], tags: [] }],
    sessions: [
      { ...S("s1", "needs-input", "Review install script"), missions: ["aws"] },
      { ...S("s5", "unread", "Renderer spike"), missions: ["pay"] },
      { ...S("s2", "running", "Outline folding"), missions: ["aws"] },
      { ...S("s4", "offline", "Install and verify"), missions: ["old"] },
      { provider: "copilot", id: "s3", title: "Other chat", status: "idle", missions: [], suggested: [], lastActivity: now - 7200000 },
    ],
    attention: [{ id: "s1" }],
    hidden: { helper: 0, test: 0 },
  };
}
const lineOf = (r, pred) => r.refs.findIndex((x) => x && pred(x));
const SUBS_OPEN = [o.subKey("aws", o.SUBTASKS), true];

test("outline: no priority; titles line up; unread dot; folded by default", () => {
  const r = o.render(snap(), { now });
  const lines = r.text.split("\n");
  const aws = lines[lineOf(r, (x) => x.head && x.id === "aws")];
  const pay = lines[lineOf(r, (x) => x.head && x.id === "pay")];
  const inbox = lines[lineOf(r, (x) => x.kind === "inbox")];
  assert.match(aws, /^▸ INPROGRESS Agentic work system/);
  assert.match(pay, /^▸ INPROGRESS Markdown json blocks/);
  assert.match(inbox, /^- INBOX {6}Call Alex/);
  assert.match(pay, /  ●$/, "a mission with an unread session ends in a dot (no count)");
  assert.doesNotMatch(aws, /●/);
  assert.equal(aws.indexOf("Agentic"), pay.indexOf("Markdown"));
  assert.match(aws, /1 needs you {2}↗ 1$/);
  assert.ok(!r.text.includes("Sessions"));
  assert.match(r.text, /▸ DONE \/ WONT \(1\)/);
  assert.ok(!r.text.includes("Install tools"));
});

test("outline: an open mission shows Sessions before Subtasks; a subtask's session sits under it", () => {
  const k = o.subKey("aws", "Chat panel");
  // Opening a mission shows Sessions; Subtasks stays folded on one line with its counter.
  let r = o.render(snap(), { now, open: new Map([["aws", true]]) });
  let lines = r.text.split("\n");
  const sess = lines.findIndex((l) => /^ {4}Sessions$/.test(l));
  const subs = lines.findIndex((l) => /^ {4}▸ Subtasks 1\/2$/.test(l));
  assert.ok(sess > 0 && subs > sess, "Sessions before Subtasks");
  assert.equal(lineOf(r, (x) => x.subText === "Chat panel"), -1, "Subtasks folded by default");
  assert.match(lines[sess + 1], /^ {6}answer +Review install script/);
  assert.ok(!r.text.includes("main  "), "no main marker: order decides");
  assert.ok(!lines.slice(sess, subs).some((l) => l.includes("Outline folding")), "subtask session is not at mission level");
  r = o.render(snap(), { now, open: new Map([["aws", true]]), subOpen: new Map([SUBS_OPEN]) });
  lines = r.text.split("\n");
  assert.match(lines[lineOf(r, (x) => x.subText === "Chat panel")], /^ {6}▸ {12}Chat panel {2}· 1 session +↗ 1$/);
  r = o.render(snap(), { now, open: new Map([["aws", true]]), subOpen: new Map([SUBS_OPEN, [k, true]]) });
  const i = lineOf(r, (x) => x.parentSub === "Chat panel");
  assert.match(r.text.split("\n")[i], /^ {19}running +Outline folding/);
  // A blank line closes an open mission, so the next one never looks nested.
  assert.equal(r.text.split("\n")[lineOf(r, (x) => x.head && x.id === "pay") - 1], "");
});

test("outline: Ctrl+C n/p/u targets — headings, parents, DONE missions", () => {
  const r = o.render(snap(), { now, open: new Map([["aws", true], ["old", true]]), subOpen: new Map([SUBS_OPEN, [o.subKey("aws", "Chat panel"), true]]), showDone: true });
  const subSess = lineOf(r, (x) => x.parentSub === "Chat panel");
  const sub = lineOf(r, (x) => x.subText === "Chat panel");
  const aws = lineOf(r, (x) => x.head && x.id === "aws");
  const pay = lineOf(r, (x) => x.head && x.id === "pay");
  assert.equal(o.parentIndex(r.refs, subSess), sub);
  assert.equal(o.parentIndex(r.refs, sub), aws);
  assert.equal(o.nextHeading(r.refs, subSess, 1), pay);
  assert.equal(o.nextHeading(r.refs, pay, -1), aws);
  // Closed missions open like the others and their parent is the DONE / WONT line.
  const old = lineOf(r, (x) => x.head && x.id === "old");
  assert.match(r.text.split("\n")[old], /DONE {7}Install tools/);
  assert.ok(r.text.includes("Install and verify"));
  assert.equal(o.parentIndex(r.refs, old), lineOf(r, (x) => x.kind === "toggle" && x.which === "done"));
});

test("outline: hand-set order inside each section; filters narrow items and show in the header", () => {
  let r = o.render(snap(), { now });
  assert.ok(lineOf(r, (x) => x.head && x.id === "aws") < lineOf(r, (x) => x.head && x.id === "pay"));
  const s = snap(); s.missions[0].order = 30;
  r = o.render(s, { now });
  assert.ok(lineOf(r, (x) => x.head && x.id === "pay") < lineOf(r, (x) => x.head && x.id === "aws"), "lower order goes first");
  assert.doesNotMatch(r.text, /^(INPROGRESS|BLOCKED|INBOX) \(\d+\)$/m, "no state sections");
  // State order starts on, and S can return to the manual order.
  const b = snap(); b.missions[1].state = "BLOCKED"; b.inbox[0].state = "FOLLOWING";
  r = o.render(b, { now });
  const at = (pred) => lineOf(r, pred);
  assert.ok(at((x) => x.head && x.id === "pay") < at((x) => x.kind === "inbox") && at((x) => x.kind === "inbox") < at((x) => x.head && x.id === "aws"));
  assert.match(r.text.split("\n")[0], /sorted: state/);
  r = o.render(b, { now, sortByState: false });
  assert.ok(at((x) => x.head && x.id === "aws") < at((x) => x.head && x.id === "pay") && at((x) => x.head && x.id === "pay") < at((x) => x.kind === "inbox"));
  assert.doesNotMatch(r.text.split("\n")[0], /sorted: state/);
  r = o.render(snap(), { now, filter: { kind: "text", value: "json" } });
  assert.match(r.text.split("\n")[0], /filter: "json"/);
  assert.ok(r.text.includes("Markdown json blocks") && !r.text.includes("Agentic work system"));
  r = o.render(snap(), { now, filter: { kind: "needs" } });
  assert.ok(r.text.includes("Agentic work system") && !r.text.includes("Markdown json blocks") && !r.text.includes("Call Alex"));
  assert.match(r.text, /NEEDS YOU \(1\)/);
  r = o.render(snap(), { now, filter: { kind: "tag", value: "tools" } });
  assert.ok(r.text.includes("Agentic work system") && !r.text.includes("Markdown json"));
});

test("outline: a BLOCKED mission shows why under its title once open (TAB), not folded", () => {
  const s = snap();
  Object.assign(s.missions[1], { state: "BLOCKED", blockedBy: { text: "waiting on DNS fix", actor: "codex:01a2", at: "2026-12-15 10:00" } });
  assert.ok(!o.render(s, { now }).text.includes("blocked by"), "folded: the keyword is enough");
  const r = o.render(s, { now, open: new Map([["pay", true]]) });
  const head = lineOf(r, (x) => x.head && x.id === "pay");
  const lines = r.text.split("\n");
  assert.match(lines[head], /^▾ BLOCKED {4}Markdown json blocks/);
  assert.ok(head < lineOf(r, (x) => x.head && x.id === "aws"), "default state order places BLOCKED above INPROGRESS");
  assert.equal(lines[head + 1], " ".repeat(13) + "blocked by: waiting on DNS fix");
  assert.equal(o.parentIndex(r.refs, head + 1), head);
});

test("outline: a line with links ends in a quiet ↗ N marker that knows its links", () => {
  const r = o.render(snap(), { now, open: new Map([["aws", true]]), subOpen: new Map([SUBS_OPEN]) });
  const head = lineOf(r, (x) => x.head && x.id === "aws");
  const sub = lineOf(r, (x) => x.subText === "Chat panel");
  const lines = r.text.split("\n");
  assert.match(lines[head], /1 needs you {2}↗ 1$/);
  assert.match(lines[lineOf(r, (x) => x.head && x.id === "aws")], /1 needs you/);
  assert.match(lines[sub], /Chat panel.*↗ 1$/);
  assert.equal(lines[sub].slice(r.refs[sub].linkCol), "↗ 1");
  assert.equal(r.refs[sub].links[0].kind, "pr");
  assert.equal(lineOf(r, (x) => x.subText === "Iteration one" && x.links), -1);
});

test("NEEDS YOU: grouped by mission in outline order, loose sessions last, capped with 'N more'", () => {
  const s = snap();
  const many = Array.from({ length: 4 }, (_, i) => ({ ...S(`m${i}`, i === 0 ? "needs-approval" : "needs-input", `PR ${i}`), missions: ["aws"], since: now - (50 - i) * 60000 }));
  const loose = Array.from({ length: 6 }, (_, i) => ({ provider: "codex", id: `u${i}`, title: `Loose ${i}`, status: "needs-input", missions: [], suggested: [], since: now - (60 - i) * 60000 }));
  s.sessions = [...s.sessions.filter((x) => x.id !== "s1"), ...many, ...loose];
  s.attention = [...many, ...loose].map((x) => ({ id: x.id }));
  let r = o.render(s, { now });
  const lines = r.text.split("\n");
  const g = lineOf(r, (x) => x.kind === "attn-group");
  assert.match(lines[g], /^ {2}▸ Agentic work system +1 approve · 3 answer$/);
  assert.equal(g, 3, "the mission group comes before older loose sessions");
  assert.match(lines[lineOf(r, (x) => x.kind === "toggle" && x.which === "attn")], /▸ 2 more/);
  assert.equal(r.refs.filter((x) => x && x.queue).length, 4, "1 group + 4 loose = 5 lines");
  r = o.render(s, { now, attnOpen: new Map([["aws", true]]), showAllAttention: true });
  const child = lineOf(r, (x) => x.queue && x.group === "aws");
  assert.equal(o.parentIndex(r.refs, child), lineOf(r, (x) => x.kind === "attn-group"));
  assert.equal(r.refs.filter((x) => x && x.queue && !x.group).length, 6);
  assert.match(o.render(s, { now, pending: 3 }).text.split("\n")[0], /↻ 3 new · g to show/);
});

test("titles show without the mission's own issue key", () => {
  const { showTitle } = o;
  assert.equal(showTitle({ title: "PAY-1 – Link attachments", jira: ["PAY-1"] }), "Link attachments");
  assert.equal(showTitle({ title: "[ABC-12] Fix x", jira: ["ABC-12"] }), "Fix x");
  assert.equal(showTitle({ title: "Fix ABC-12 later", jira: ["ABC-12"] }), "Fix ABC-12 later");
  assert.equal(showTitle({ title: "PAY-1", jira: ["PAY-1"] }), "PAY-1");
  assert.equal(showTitle({ title: "PAY-2 other", jira: ["PAY-1"] }), "PAY-2 other");
});

test("outline: a long blocked-by reason is cut to one line", () => {
  const long = "Waiting for an owner of nonprod-ci-sp to add the GitHub OIDC federated credential for environment:performance";
  const m = { id: "b", title: "Blocked one", state: "BLOCKED", jira: [], order: 1, tags: [], subtasks: { done: 0, total: 0 }, subtaskList: [], sessions: [], links: [], blockedBy: { text: long, actor: "codex", at: "x" } };
  const line = o.render({ missions: [m], inbox: [], sessions: [], attention: [], hidden: { helper: 0, test: 0 } }, { now, open: new Map([["b", true]]) }).text.split("\n").find((l) => l.includes("blocked by"));
  assert.ok(line.length <= 95 && line.endsWith("…"), line);
});

test("legacy NEXT reads as INBOX", async () => {
  const { parseMission, parseInbox, normState } = await import("../service/core.mjs");
  assert.equal(parseMission("---\ntitle: T\nstate: NEXT\n---\n", "t").state, "INBOX");
  assert.equal(parseInbox("# Inbox\n\n- NEXT Old item\n")[0].state, "INBOX");
  assert.equal(normState("next"), "INBOX");
});

test("subtasks: open ones and the last 3 done show; earlier done fold behind one line", () => {
  const s = snap();
  const m = s.missions[0];
  m.subtaskList = [1, 2, 3, 4, 5].map((n) => ({ text: `done ${n}`, done: true })).concat([{ text: "todo A", done: false }]);
  m.subtasks = { done: 5, total: 6 };
  const opts = { open: new Map([[m.id, true]]), subOpen: new Map(), defaultFold: 2, now };
  const text = o.render(s, opts).text;
  assert.match(text, /▸ 2 earlier done/);
  assert.doesNotMatch(text, /done 1\b|done 2\b/);
  for (const t of ["done 3", "done 4", "done 5", "todo A"]) assert.match(text, new RegExp(t));
  const { refs } = o.render(s, opts);
  assert.equal(refs.find((r) => r?.group === o.MORE_DONE)?.id, m.id);
  opts.subOpen.set(o.subKey(m.id, o.MORE_DONE), true);
  const all = o.render(s, opts).text;
  assert.match(all, /▾ 2 earlier done/);
  assert.match(all, /done 1\b/);
  // Order: open first, then the last 3 done, then the fold line with the earlier ones under it.
  const pos = (re) => all.search(re);
  assert.ok(pos(/todo A/) < pos(/done 3\b/) && pos(/done 5\b/) < pos(/earlier done/) && pos(/earlier done/) < pos(/done 1\b/));
});

test("outline: a FOLLOWING mission shows what it waits on under its title", () => {
  const s = snap();
  Object.assign(s.missions[1], { state: "FOLLOWING", waitingOn: { text: "PR review from platform", actor: "human", at: "2026-12-17 10:00" } });
  const r = o.render(s, { now, open: new Map([["pay", true]]) });
  const head = lineOf(r, (x) => x.head && x.id === "pay");
  assert.equal(r.text.split("\n")[head + 1], " ".repeat(13) + "waiting on: PR review from platform");
  assert.equal(o.parentIndex(r.refs, head + 1), head);
});

test("fold levels: 1 missions, 2 Sessions only, 3 Subtasks with earlier done folded, 4 all", () => {
  const s = snap();
  const m = s.missions[0];
  m.subtaskList = [1, 2, 3, 4, 5].map((n) => ({ text: `done ${n}`, done: true })).concat([{ text: "todo A", done: false }]);
  m.subtasks = { done: 5, total: 6 };
  const at = (lvl) => o.render(s, { now, defaultFold: lvl - 1 }).text;
  assert.doesNotMatch(at(1), /Sessions/);
  assert.match(at(2), /Sessions/);
  assert.match(at(2), /▸ Subtasks 5\/6/);
  assert.doesNotMatch(at(2), /todo A/);
  assert.match(at(3), /▾ Subtasks 5\/6/);
  assert.match(at(3), /todo A/);
  assert.match(at(3), /▸ 2 earlier done/);
  assert.doesNotMatch(at(3), /done 1\b/);
  assert.match(at(4), /▾ 2 earlier done/);
  assert.match(at(4), /done 1\b/);
});

test("why-lines reach at most the end of the subtask counter column", () => {
  const s = snap();
  Object.assign(s.missions[1], { state: "FOLLOWING", waitingOn: { text: "x".repeat(200), actor: "human", at: "x" } });
  const r = o.render(s, { now, open: new Map([["pay", true]]) });
  const head = lineOf(r, (x) => x.head && x.id === "pay");
  assert.equal(r.text.split("\n")[head + 1].length, 67);
});

test("sessions keep the mission's own order, not a status sort", () => {
  const sn = snap();
  sn.missions[0].sessions = [S("a", "idle", "Second in line"), S("b", "needs-input", "Asks something")];
  const r = o.render(sn, { now, open: new Map([["aws", true]]) });
  const a = lineOf(r, (x) => x.kind === "session" && x.id === "a"), b = lineOf(r, (x) => x.kind === "session" && x.id === "b");
  assert.ok(a > 0 && b > a, "first linked stays first even if the second needs you");
});

test("nested subtasks: keyword column, child counter, why-line, sessions before children", () => {
  const sn = snap();
  sn.missions[0].subtaskList = [
    { index: 0, text: "Design", state: "BLOCKED", done: false, depth: 0, parent: -1, reason: { text: "waiting on sign-off" } },
    { index: 1, text: "Sketch", state: null, done: false, depth: 1, parent: 0 },
    { index: 2, text: "Review", state: "DONE", done: true, depth: 1, parent: 0 },
    { index: 3, text: "Ship", state: "INPROGRESS", done: false, depth: 0, parent: -1 },
  ];
  sn.missions[0].sessions = [S("s2", "running", "Outline folding", "Design")];
  const r = o.render(sn, { now, defaultFold: 2 });
  const lines = r.text.split("\n");
  const d = lineOf(r, (x) => x.subText === "Design" && !x.subWhy);
  assert.match(lines[d], /^ {6}▾ BLOCKED {4}Design +1\/2$/);
  assert.equal(lines[d].indexOf("1/2"), 61, "the counter sits in the missions' subtask column");
  assert.match(lines[d + 1], /^ {19}blocked by: waiting on sign-off$/);
  assert.match(lines[d + 2], /^ {19}running +Outline folding/);
  assert.match(lines[d + 3], /^ {21}Sketch$/);
  assert.match(lines[d + 4], /^ {10}DONE {7}Review$/);
  assert.match(lines[d + 5], /^ {8}INPROGRESS Ship$/);
  assert.equal(o.parentIndex(r.refs, d + 3), d, "a child's parent is its subtask");
  assert.equal(o.parentIndex(r.refs, d + 1), d, "a why-line belongs to its subtask");
});
