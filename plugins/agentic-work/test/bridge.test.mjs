import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Connection } from "../service/rpc.mjs";
import { connect } from "../service/client.mjs";

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../service/bridge.mjs");

test("bridge: an editor on stdio gets the shared outline, makes changes and hears about them", async (t) => {
  const root = fs.mkdtempSync("/tmp/aw-broot-");
  const home = fs.mkdtempSync("/tmp/aw-bhome-");
  const p = spawn(process.execPath, [BRIDGE, "--root", root, "--actor", "human"], { env: { ...process.env, HOME: home, AGENTIC_WORK_HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  const ed = new Connection(p.stdout, p.stdin);
  t.after(async () => {
    p.kill();
    try { const { conn } = await connect(root, { home, spawnIfMissing: false }); await conn.request("work/shutdown", {}); } catch {}
  });

  assert.equal((await ed.request("work/hello", {})).name, "agentic-work");
  const changed = new Promise((resolve) => ed.onNotification("work/changed", resolve));
  const { id } = await ed.request("work/createMission", { title: "Emacs client" });
  await ed.request("work/update", { target: { kind: "mission", id }, op: { type: "addSubtask", text: "Fold levels" } });
  assert.ok((await changed).missions.some((m) => m.id === id));

  // Folded by default; the client's fold state opens it.
  let r = await ed.request("work/outline", {});
  assert.match(r.text.split("\n")[0], /sorted: state/);
  assert.match(r.text, /▸ INBOX +Emacs client/);
  const head = r.refs.findIndex((x) => x?.id === id && x.head);
  assert.ok(head > 0);
  r = await ed.request("work/outline", { open: { [id]: true }, defaultFold: 2, sortByState: false });
  assert.doesNotMatch(r.text.split("\n")[0], /sorted: state/);
  assert.match(r.text, /Fold levels/);
  assert.equal(r.refs.length, r.text.replace(/\n$/, "").split("\n").length);

  const firstDue = "2026-01-05";
  await ed.request("work/setRecurring", { id: "stock", kind: "manual", title: "Review stock", firstDue, every: 7, mission: id });
  r = await ed.request("work/outline", {});
  assert.match(r.text, /▸ RECURRING \(1 due\)/);
  assert.doesNotMatch(r.text, /Review stock/);
  r = await ed.request("work/outline", { showRecurring: true });
  const routine = r.refs.find((ref) => ref?.kind === "recurring");
  assert.equal(routine.due, firstDue);
  assert.equal(routine.mission, id);
  await ed.request("work/completeRecurring", { id: routine.id, due: routine.due });
  await ed.request("work/completeRecurring", { id: routine.id, due: routine.due }); // retry
  r = await ed.request("work/outline", { showRecurring: true, openRecurring: { stock: true } });
  assert.match(r.text, /NEXT +You +Review stock/);
  assert.equal(r.refs.filter((ref) => ref?.kind === "recurring-run").length, 1);
  assert.equal((await ed.request("work/snapshot", {})).missions[0].state, "INBOX");
});
