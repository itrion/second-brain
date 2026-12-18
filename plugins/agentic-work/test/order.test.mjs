import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionIndex, asksQuestion } from "../service/sessions.mjs";
import { WorkStore } from "../service/store.mjs";
import { parseMission, parseInbox, inboxEdits, applyEdits, newMissionText, missionEdits } from "../service/core.mjs";

function store() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "aw-ohome-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aw-oroot-"));
  return { root, store: new WorkStore({ root, stateDir: path.join(h, "state"), sessions: new SessionIndex({ home: h }) }) };
}
const legacy = (root, dir, title, priority, created) => {
  fs.mkdirSync(path.join(root, "missions", dir), { recursive: true });
  fs.writeFileSync(path.join(root, "missions", dir, "mission.md"), `---\nid: ${dir}\ntitle: ${title}\nstate: INBOX\n${priority ? `priority: ${priority}\n` : ""}created: ${created}\n---\n\n## Subtasks\n\n## Progress\n`);
};
const ids = (s) => s.sortedMissions("INBOX").map((m) => m.dir);

test("order: first seed keeps the old priority order; move rewrites one mission only", async () => {
  const { root, store: s } = store();
  legacy(root, "2026-12-01-low", "Low", "C", "2026-12-01");
  legacy(root, "2026-12-02-none", "None", null, "2026-12-02");
  legacy(root, "2026-12-03-high", "High", "A", "2026-12-03");
  s.load();
  assert.equal((await s.seedOrder()).seeded, 3);
  s.load();
  assert.deepEqual(ids(s), ["2026-12-03-high", "2026-12-02-none", "2026-12-01-low"]);
  assert.equal((await s.seedOrder()).seeded, 0, "seeding twice changes nothing");

  const before = fs.readFileSync(path.join(root, "missions/2026-12-03-high/mission.md"), "utf8");
  await s.update({ kind: "mission", id: "2026-12-01-low" }, { type: "move", dir: -1 });
  s.load();
  assert.deepEqual(ids(s), ["2026-12-03-high", "2026-12-01-low", "2026-12-02-none"]);
  assert.equal(fs.readFileSync(path.join(root, "missions/2026-12-03-high/mission.md"), "utf8"), before, "neighbours untouched");
  await s.update({ kind: "mission", id: "2026-12-01-low" }, { type: "move", dir: -1 });
  s.load();
  assert.deepEqual(ids(s), ["2026-12-01-low", "2026-12-03-high", "2026-12-02-none"]);
  assert.deepEqual(await s.moveMission("2026-12-01-low", -1), { moved: false }, "already at the top");

  const { id } = await s.createMission({ title: "Fresh" });
  s.load();
  assert.equal(ids(s).at(-1), id, "new missions go last");
});

test("order: an inbox item swaps with the next open one; sorted by state, with the same state", () => {
  const text = "# Inbox\n\n- INBOX One\n- LATER Elsewhere\n- INBOX Two\n";
  const [one, , two] = parseInbox(text);
  assert.equal(applyEdits(text, inboxEdits(text, two.key, { type: "move", dir: -1 })), "# Inbox\n\n- INBOX One\n- INBOX Two\n- LATER Elsewhere\n");
  const t = applyEdits(text, inboxEdits(text, two.key, { type: "move", dir: -1, scope: "state" }));
  assert.equal(t, "# Inbox\n\n- INBOX Two\n- LATER Elsewhere\n- INBOX One\n");
  assert.deepEqual(inboxEdits(text, one.key, { type: "move", dir: -1 }), [], "top item stays");
});

test("blocked by: the reason of the latest move to BLOCKED", () => {
  let t = newMissionText({ id: "m", title: "M", state: "INBOX", created: "2026-12-15" });
  const run = (op, actor) => { t = applyEdits(t, missionEdits(t, op, { actor, now: Date.parse("2026-12-15T10:00:00") })); };
  run({ type: "setState", state: "BLOCKED", note: "waiting on DNS" }, "human");
  run({ type: "appendProgress", text: "pinged platform team" }, "codex:01a2");
  run({ type: "setState", state: "BLOCKED", note: "DNS fix rolled back" }, "codex:01a2");
  const m = parseMission(t, "m");
  assert.deepEqual(m.blockedBy, { text: "DNS fix rolled back", actor: "codex:01a2", at: "2026-12-15 10:00" });
});

test("asksQuestion: plain-text questions at the end of a turn", () => {
  assert.equal(asksQuestion("Done. Tests pass."), false);
  assert.equal(asksQuestion("Done.\n\nWant me to open the PR?"), true);
  assert.equal(asksQuestion("¿Sigo con la fase 2?**"), true);
  assert.equal(asksQuestion("Which one?\n\n1. A\n2. B"), true);
  assert.equal(asksQuestion("Is it `foo?`\n\nFixed it."), false);
  assert.equal(asksQuestion("```js\nx ? y : z\n```"), false);
});

test("waiting on: the reason of the latest move to FOLLOWING", () => {
  let t = newMissionText({ id: "m", title: "M", state: "INBOX", created: "2026-12-15" });
  t = applyEdits(t, missionEdits(t, { type: "setState", state: "FOLLOWING", note: "PR opened, waiting on review" }, { actor: "human", now: Date.parse("2026-12-15T10:00:00") }));
  assert.equal(parseMission(t, "m").waitingOn.text, "PR opened, waiting on review");
});

test("order: in the outline's own order a mission moves past missions of any open state; sorted, only its own", async () => {
  const { root, store: s } = store();
  legacy(root, "2026-12-01-a", "A", null, "2026-12-01");
  legacy(root, "2026-12-02-b", "B", null, "2026-12-02");
  legacy(root, "2026-12-03-c", "C", null, "2026-12-03");
  s.load();
  await s.seedOrder();
  await s.update({ kind: "mission", id: "2026-12-02-b" }, { type: "setState", state: "BLOCKED", note: "waiting" });
  s.load();
  const all = () => s.sortedMissions().map((m) => m.dir.slice(-1));
  await s.update({ kind: "mission", id: "2026-12-03-c" }, { type: "move", dir: -1 });
  s.load();
  assert.deepEqual(all(), ["a", "c", "b"], "C passed the BLOCKED B");
  assert.equal((await s.moveMission("2026-12-03-c", -1, "human", "state")).moved, true, "sorted: C and A are both INBOX");
  s.load();
  assert.deepEqual(all(), ["c", "a", "b"]);
  assert.deepEqual(await s.moveMission("2026-12-02-b", -1, "human", "state"), { moved: false }, "B is the only BLOCKED one");
});
