import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { connect } from "../service/client.mjs";
import { applyEdits } from "../service/core.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Short socket paths: macOS limits Unix socket paths to ~104 bytes.
const tmp = (p) => fs.mkdtempSync(path.join("/tmp", p));

// A minimal fake editor: keeps buffers, applies versioned edits, reports changes.
function fakeEditor(conn) {
  const docs = new Map();
  const toOffset = (text, pos) => text.split("\n").slice(0, pos.line).reduce((n, l) => n + l.length + 1, 0) + pos.character;
  conn.onRequest("workspace/applyEdit", ({ edit }) => {
    for (const dc of edit.documentChanges) {
      const d = docs.get(dc.textDocument.uri);
      if (d.version !== dc.textDocument.version) return { applied: false, failureReason: "stale" };
      d.text = applyEdits(d.text, dc.edits.map((e) => ({ start: toOffset(d.text, e.range.start), end: toOffset(d.text, e.range.end), newText: e.newText })));
      d.version++;
      conn.notify("textDocument/didChange", { textDocument: { uri: dc.textDocument.uri, version: d.version }, contentChanges: [{ text: d.text }] });
    }
    return { applied: true, saved: false };
  });
  return {
    open(file) {
      const uri = pathToFileURL(file).href;
      docs.set(uri, { text: fs.readFileSync(file, "utf8"), version: 1 });
      conn.notify("textDocument/didOpen", { textDocument: { uri, languageId: "markdown", version: 1, text: docs.get(uri).text } });
      return docs.get(uri);
    },
    type(file, s, { notify = true } = {}) {
      const uri = pathToFileURL(file).href;
      const d = docs.get(uri);
      d.text += s; d.version++;
      if (notify) conn.notify("textDocument/didChange", { textDocument: { uri, version: d.version }, contentChanges: [{ text: d.text }] });
    },
    flush(file) {
      const uri = pathToFileURL(file).href;
      const d = docs.get(uri);
      conn.notify("textDocument/didChange", { textDocument: { uri, version: d.version }, contentChanges: [{ text: d.text }] });
    },
  };
}

test("service: disk writes, live buffer edits with stale retry, sessions and broadcasts", async (t) => {
  const root = tmp("aw-root-");
  const home = tmp("aw-home-");
  // A fake Codex session that mentions the mission's Jira key in its branch.
  const sid = "01a2646a-27e1-70d3-9b28-b5b799413cfc";
  const rollout = path.join(home, `.codex/sessions/2026/12/11/rollout-2026-12-11T09-23-28-${sid}.jsonl`);
  fs.mkdirSync(path.dirname(rollout), { recursive: true });
  const now = Date.now();
  fs.writeFileSync(rollout, [
    { timestamp: new Date(now - 60000).toISOString(), type: "session_meta", payload: { id: sid, cwd: "/w", originator: "Codex Desktop", source: "vscode", git: { branch: "feat/ABC-123-x" } } },
    { timestamp: new Date(now - 50000).toISOString(), type: "event_msg", payload: { type: "task_started" } },
  ].map((o) => JSON.stringify(o)).join("\n") + "\n");

  const { conn: agent } = await connect(root, { role: "agent", actor: "codex:test", home, nodePath: process.execPath });
  t.after(async () => { try { await agent.request("work/shutdown", {}); } catch {} });
  const changes = [];
  agent.onNotification("work/changed", (snap) => changes.push(snap));

  // Capture + promote + update on disk (no editor open).
  await agent.request("work/capture", { title: "Fix json block ABC-123" });
  let snap = await agent.request("work/snapshot", {});
  assert.equal(snap.inbox.length, 1);
  const { id } = await agent.request("work/promote", { key: snap.inbox[0].key });
  await agent.request("work/update", { target: { kind: "mission", id }, op: { type: "setState", state: "INPROGRESS" } });
  const file = path.join(root, "missions", id, "mission.md");
  assert.match(fs.readFileSync(file, "utf8"), /state: INPROGRESS/);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /State → INPROGRESS/, "no progress line without a reason");
  assert.equal(fs.readFileSync(path.join(root, "inbox.md"), "utf8").includes("Fix json"), false, "promoted item removed from inbox");

  // Session suggested by Jira key, then linked; it is running.
  snap = await agent.request("work/snapshot", {});
  let s = snap.sessions.find((x) => x.id === sid);
  assert.deepEqual(s.suggested, [id]);
  assert.equal(s.status, "running");
  await agent.request("work/linkSession", { mission: id, provider: "codex", id: sid });

  // Editor opens the mission; Johan types without the service having seen it yet (stale).
  const { conn: editorConn } = await connect(root, { role: "editor", home, nodePath: process.execPath });
  const ed = fakeEditor(editorConn);
  const doc = ed.open(file);
  await sleep(100);
  ed.type(file, "\nJohan typing...\n", { notify: false });
  setTimeout(() => ed.flush(file), 200); // the editor's didChange arrives late
  const r = await agent.request("work/update", { target: { kind: "mission", id }, op: { type: "appendProgress", text: "Opened PR #1" } });
  assert.equal(r.via, "editor-buffer");
  assert.ok(doc.text.includes("Johan typing...") && doc.text.includes("Opened PR #1"), "both edits in buffer");
  assert.equal(fs.readFileSync(file, "utf8").includes("Opened PR #1"), false, "disk untouched while buffer is open");

  // Session finishes its turn asking something -> needs you on the mission; ack clears it.
  fs.appendFileSync(rollout, JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "task_complete", last_agent_message: "done. Open the PR?" } }) + "\n");
  let m;
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    snap = await agent.request("work/snapshot", {});
    m = snap.missions.find((x) => x.id === id);
    if (m.attention) break;
  }
  assert.equal(m.attention, 1, "a question shows on the mission");
  assert.equal(snap.attention.length, 1);
  editorConn.close();
  await sleep(100);
  await agent.request("work/ackSession", { provider: "codex", id: sid });
  snap = await agent.request("work/snapshot", {});
  assert.equal(snap.sessions.find((x) => x.id === sid).status, "idle");
  assert.ok(changes.length > 0, "clients receive work/changed broadcasts");

  const log = fs.readFileSync(path.join(root, ".changes.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(log.some((e) => e.kind === "appendProgress" && e.via === "editor-buffer" && e.attempt > 1), "stale edit was retried");
  assert.ok(log.every((e) => e.actor), "every change has an actor");
});

test("service: deleting a mission moves it to .trash and logs it", async (t) => {
  const { connect } = await import("../service/client.mjs");
  const root = fs.mkdtempSync("/tmp/aw-droot-");
  const home = fs.mkdtempSync("/tmp/aw-dhome-");
  const { conn } = await connect(root, { home, nodePath: process.execPath });
  t.after(async () => { try { await conn.request("work/shutdown", {}); } catch {} });
  const { id } = await conn.request("work/createMission", { title: "Oops duplicate" });
  await conn.request("work/writeNote", { mission: id, name: "evidence.md", content: "keep me" });
  const { trash } = await conn.request("work/deleteMission", { mission: id });
  assert.ok(!fs.existsSync(path.join(root, "missions", id)));
  assert.equal(fs.readFileSync(path.join(trash, "evidence.md"), "utf8"), "keep me\n");
  assert.ok(fs.existsSync(path.join(trash, "mission.md")));
  const snap = await conn.request("work/snapshot", {});
  assert.equal(snap.missions.length, 0);
  assert.match(fs.readFileSync(path.join(root, ".changes.jsonl"), "utf8"), /"kind":"deleteMission"/);
  await assert.rejects(conn.request("work/deleteMission", { mission: id }));
});

test("service: two editors starting at once end up sharing one reachable service", async (t) => {
  const { connect, servicePaths } = await import("../service/client.mjs");
  const root = fs.mkdtempSync("/tmp/aw-race-root-");
  const home = fs.mkdtempSync("/tmp/aw-race-home-");
  const [a, b] = await Promise.all([connect(root, { home, nodePath: process.execPath }), connect(root, { home, nodePath: process.execPath })]);
  // Shut the service down through a fresh connection (the ones above are closed by then).
  t.after(async () => { try { const x = await connect(root, { home, spawnIfMissing: false }); await x.conn.request("work/shutdown", {}, 3000); } catch {} });
  await new Promise((r) => setTimeout(r, 800)); // let any losing service exit
  assert.ok(fs.existsSync(servicePaths(root, home).socket), "socket still there");
  const c = await connect(root, { home, nodePath: process.execPath, spawnIfMissing: false });
  assert.ok((await c.conn.request("work/snapshot", {})).missions);
  for (const x of [a, b, c]) x.conn.close();
});

test("service: mission folders start with their date; old date-less folders get renamed, old ids still resolve", async (t) => {
  const { connect } = await import("../service/client.mjs");
  const root = fs.mkdtempSync("/tmp/aw-qroot-");
  const home = fs.mkdtempSync("/tmp/aw-qhome-");
  // A mission from before dated folders.
  fs.mkdirSync(path.join(root, "missions", "old-thing"), { recursive: true });
  fs.writeFileSync(path.join(root, "missions", "old-thing", "mission.md"), "---\nid: old-thing\ntitle: Old thing\nstate: INBOX\ncreated: 2026-12-11\n---\n\n## Subtasks\n\n## Progress\n");
  fs.writeFileSync(path.join(root, "missions", "old-thing", "evidence.md"), "keep\n");
  const { conn } = await connect(root, { home, nodePath: process.execPath });
  t.after(async () => { try { await conn.request("work/shutdown", {}); } catch {} });
  const { id } = await conn.request("work/createMission", { title: "New thing" });
  assert.match(id, /^\d{4}-\d{2}-\d{2}-new-thing$/);
  const r = await conn.request("work/datePrefixFolders", {});
  assert.deepEqual(r.renamed, [{ from: "old-thing", to: "2026-12-11-old-thing" }]);
  assert.ok(fs.existsSync(path.join(root, "missions", "2026-12-11-old-thing", "evidence.md")));
  assert.match(fs.readFileSync(path.join(root, "missions", "2026-12-11-old-thing", "mission.md"), "utf8"), /^id: 2026-12-11-old-thing$/m);
  // The old id still works for agents that remember it.
  await conn.request("work/update", { target: { kind: "mission", id: "old-thing" }, op: { type: "appendProgress", text: "still found" } });
  assert.match(fs.readFileSync(path.join(root, "missions", "2026-12-11-old-thing", "mission.md"), "utf8"), /still found/);
  assert.deepEqual(fs.readdirSync(path.join(root, "missions")).sort(), ["2026-12-11-old-thing", id].sort());
});
