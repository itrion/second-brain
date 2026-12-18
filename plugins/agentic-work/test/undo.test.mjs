import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionIndex } from "../service/sessions.mjs";
import { WorkStore } from "../service/store.mjs";
import { reverse, minimalEdit } from "../service/history.mjs";

function setup() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "aw-uhome-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aw-uroot-"));
  const dir = "2026-12-18-m";
  fs.mkdirSync(path.join(root, "missions", dir), { recursive: true });
  const file = path.join(root, "missions", dir, "mission.md");
  fs.writeFileSync(file, `---\nid: ${dir}\ntitle: M\nstate: INBOX\ncreated: 2026-12-18\n---\n\n## Subtasks\n\n- [ ] Ask the designer about attachments\n- [ ] Write docs\n\n## Progress\n`);
  const s = new WorkStore({ root, stateDir: path.join(h, "state"), sessions: new SessionIndex({ home: h }) });
  return { s, root, dir, file, read: () => fs.readFileSync(file, "utf8") };
}

test("reverse: three-way undo keeps later changes on other lines; same lines conflict", () => {
  const before = "a\nb\nc\nd\ne\n", after = "a\nb\nc\nd\n";            // e removed
  assert.equal(reverse("a\nB\nc\nd\n", before, after).text, "a\nB\nc\nd\ne\n"); // b edited later: kept
  assert.ok(reverse("a\nb\nc\nX\n", before, after).conflict);              // the same spot changed again
  const e = minimalEdit("hello world", "hello brave world");
  assert.deepEqual(e, { start: 6, end: 6, newText: "brave " });
});

test("undo: your latest change, then the one before; redo puts it back; others' changes stay", async () => {
  const { s, dir, read } = setup();
  await s.updateMission(dir, { type: "checkSubtask", text: "Write docs" }, "human");
  await s.updateMission(dir, { type: "appendProgress", text: "agent note" }, "codex:abc");
  await s.updateMission(dir, { type: "addSubtask", text: "Third" }, "human");
  let r = await s.undo("human");
  assert.equal(r.kind, "addSubtask");
  assert.ok(!read().includes("Third") && read().includes("agent note"));
  r = await s.undo("human");
  assert.equal(r.kind, "checkSubtask");
  assert.match(read(), /- \[ \] Write docs/);
  assert.equal((await s.undo("human")).undone, false, "nothing left to undo");
  await s.undo("human", { redo: true });
  assert.match(read(), /- \[x\] Write docs/);
  assert.ok(read().includes("agent note"), "the agent's progress survived every step");
  const hist = s.history_({ mission: dir });
  assert.ok(hist[0].kind === "redo" && hist.some((v) => v.actor === "codex:abc"));
});

test("undo a specific version: a save that dropped a subtask comes back", async () => {
  const { s, dir, file, read } = setup();
  fs.writeFileSync(file, read().replace("- [ ] Ask the designer about attachments\n", ""));
  s.observeDisk(file); // what the file watcher does for a save from an editor or another program
  const v = s.history_({ mission: dir }).find((x) => x.summary.includes("Ask the designer"));
  assert.ok(v, "the deletion is in history");
  await s.undo("human", { version: v.id });
  assert.match(read(), /- \[ \] Ask the designer about attachments\n- \[ \] Write docs/);
});
