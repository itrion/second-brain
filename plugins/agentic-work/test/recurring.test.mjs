import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import outline from "../extension/outline.js";
import { manualOccurrence } from "../service/recurring.mjs";
import { SessionIndex } from "../service/sessions.mjs";
import { WorkStore } from "../service/store.mjs";

test("manual recurrence keeps its cadence and carries one due occurrence over missed dates", () => {
  const item = { id: "stock", firstDue: "2026-12-02", every: "7" };
  const today = "2026-12-19";
  assert.deepEqual(manualOccurrence(item, [], today), { next: "2026-12-02", due: true, runs: [] });
  const completed = [{ routine: "stock", due: "2026-12-02", on: today, url: "https://example.com/evidence" }];
  const next = manualOccurrence(item, completed, today);
  assert.equal(next.next, "2026-12-23");
  assert.equal(next.due, false);
  assert.equal(next.runs[0].url, completed[0].url);
});

test("local heartbeat history uses scheduled turns and reviews interruptions without duplicating missions", {
  skip: spawnSync("sqlite3", ["--version"]).status !== 0,
}, async (t) => {
  const root = fs.mkdtempSync("/tmp/aw-recurring-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const db = path.join(home, ".codex/sqlite/codex.db");
  const thread = "01a2654a-4276-7110-a34b-98eed3e4f79a";
  const ts = Date.now();
  fs.mkdirSync(path.dirname(db), { recursive: true });
  execFileSync("sqlite3", [db, `
    CREATE TABLE automations (id, name, kind, status, target_thread_id, next_run_nominal_at, next_run_at);
    INSERT INTO automations VALUES ('stock', 'Check stock', 'heartbeat', 'ACTIVE', '${thread}', ${ts + 86400000}, ${ts + 86000000});
    CREATE TABLE local_heartbeat_runs (thread_id, turn_id, definition_key);
    INSERT INTO local_heartbeat_runs VALUES ('${thread}', 'first', 'definition'), ('${thread}', 'second', 'definition');
  `]);
  const bytes = fs.readFileSync(db);
  const transcript = path.join(home, `.codex/sessions/2026/12/26/rollout-2026-12-26T09-00-00-${thread}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const start = (turn_id) => ({ type: "task_started", turn_id, turn_attribution: { turn_trigger: "automation_heartbeat_scheduled" } });
  const events = [
    start("first"), { type: "task_complete", turn_id: "first" },
    start("second"), { type: "turn_aborted", turn_id: "second" },
    { type: "task_started", turn_id: "ordinary" }, { type: "task_complete", turn_id: "ordinary" },
  ];
  fs.writeFileSync(transcript, events.map((payload, i) => JSON.stringify({
    type: "event_msg", timestamp: new Date(ts - (events.length - i) * 1000).toISOString(), payload,
  })).join("\n") + "\n");

  const sessions = new SessionIndex({ home });
  sessions.scan();
  const store = new WorkStore({ root: path.join(root, "work"), stateDir: path.join(root, "state"), sessions });
  const { id } = await store.createMission({ title: "Maintain stock buttons" }, "human");
  await store.setRecurring({ id: "stock", kind: "scheduled", mission: id, dedicated: true }, "human");
  const snapshot = store.snapshot();
  const routine = snapshot.recurring[0];
  assert.equal(routine.next, ts + 86400000);
  assert.deepEqual(routine.runs.map(({ id, status }) => [id, status]), [["second", "interrupted"], ["first", "completed"]]);
  assert.equal(routine.review.id, "second");
  const folded = outline.render(snapshot);
  assert.match(folded.text, /NEEDS YOU \(1\)/);
  assert.match(folded.text, /▸ RECURRING \(1 to review\)/);
  assert.doesNotMatch(folded.text, /Maintain stock buttons/);
  const open = outline.render(snapshot, { showRecurring: true, openRecurring: new Map([["stock", true]]) });
  assert.match(open.text, /ABORTED +Codex Check stock/);
  assert.equal(open.refs.filter((r) => r?.kind === "recurring-run").length, 2);
  assert.ok(open.refs.find((r) => r?.kind === "recurring").links.some((l) => l.path?.endsWith("mission.md")));
  await store.reviewRecurring({ id: "stock", run: "second" }, "human");
  const reviewed = store.snapshot();
  assert.equal(reviewed.recurring[0].review, null);
  assert.equal(reviewed.recurring[0].runs.length, 2);
  assert.equal(reviewed.missions[0].state, "INBOX");
  assert.deepEqual(fs.readFileSync(db), bytes, "the scheduler remains read-only");
});
