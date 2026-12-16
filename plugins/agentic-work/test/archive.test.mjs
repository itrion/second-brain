import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionIndex } from "../service/sessions.mjs";
import { WorkStore } from "../service/store.mjs";

const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const NOW = Date.now();
const T = (min) => new Date(NOW - 60 * 60000 + min * 60000).toISOString();

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "aw-ahome-"));
  const w = (rel, text) => { const p = path.join(h, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
  return { h, w };
}

test("index: helper threads, hook-only sessions and test runs are hidden and counted", () => {
  const { h, w } = home();
  const real = "01a2652e-8653-7122-a200-afc1e5c1aa7d";
  const other = "01a1828c-cc2f-7531-94ad-bfe41d60e134";
  // Rollout file with a second id after the thread id: keyed by the thread id.
  w(`.codex/sessions/2026/12/11/rollout-2026-12-11T12-57-57-${real}_${other}.jsonl`, jl([
    { timestamp: T(0), type: "session_meta", payload: { id: real, cwd: "/Users/j/code/web-app", originator: "Codex Desktop", source: "vscode" } },
    { timestamp: T(0), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Review this PR" }] } },
  ]));
  w(".codex/sessions/2026/12/11/rollout-2026-12-11T13-00-00-01a26600-0000-7000-8000-000000000001.jsonl", jl([
    { timestamp: T(1), type: "session_meta", payload: { id: "01a26600-0000-7000-8000-000000000001", cwd: "/Users/j/x", originator: "Codex Desktop", source: "vscode", thread_source: "guardian_review" } },
  ]));
  w(".codex/sessions/2026/12/11/rollout-2026-12-11T13-01-00-01a26600-0000-7000-8000-000000000002.jsonl", jl([
    { timestamp: T(2), type: "session_meta", payload: { id: "01a26600-0000-7000-8000-000000000002", cwd: "/private/tmp/scratch/hooktest", originator: "codex_exec" } },
    { timestamp: T(2), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Reply with just: ok" }] } },
  ]));
  // Hook-only reviewer helper (no transcript path).
  w(".local/state/agentic-work/hook-events.jsonl", jl([
    { ts: T(3), provider: "codex", event: "SessionStart", session_id: "01a2664d-6f0a-7af2-abf0-1f0e9e74fcee", cwd: "/Users/j/code/web-app" },
    { ts: T(3), provider: "codex", event: "UserPromptSubmit", session_id: "01a2664d-6f0a-7af2-abf0-1f0e9e74fcee" },
  ]));
  const idx = new SessionIndex({ home: h });
  idx.scan(NOW);
  assert.deepEqual(idx.list().map((s) => s.id), [real]);
  assert.equal(idx.list()[0].title, "Review this PR");
  assert.deepEqual(idx.hiddenCounts(), { helper: 2, test: 1 });
});

test("store: archive hides a session from attention and suggestions; Codex is archived in Codex too", async () => {
  const { h, w } = home();
  const id = "01a2652e-8653-7122-a200-afc1e5c1aa7d";
  w(`.codex/sessions/2026/12/11/rollout-2026-12-11T12-57-57-${id}.jsonl`, jl([
    { timestamp: T(0), type: "session_meta", payload: { id, cwd: "/Users/j/code/ABC-1-x", originator: "Codex Desktop", source: "vscode" } },
    { timestamp: T(0), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Do ABC-1" }] } },
    { timestamp: T(1), type: "event_msg", payload: { type: "task_started" } },
    { timestamp: T(2), type: "event_msg", payload: { type: "task_complete", last_agent_message: "done" } },
  ]));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aw-aroot-"));
  const sessions = new SessionIndex({ home: h });
  const store = new WorkStore({ root, stateDir: path.join(h, "state"), sessions });
  store.state.attentionSince = 0;
  sessions.scan(NOW);
  const { id: mid } = await store.createMission({ title: "Thing", jira: "ABC-1" });
  let snap = store.snapshot();
  assert.equal(snap.sessions.find((s) => s.id === id).status, "unread", "finished turn is unread, not needs you");
  assert.equal(snap.attention.length, 0);
  assert.deepEqual(snap.sessions.find((s) => s.id === id).suggested, [mid]);

  const calls = [];
  const fake = async (tid, { archive }) => { calls.push([tid, archive]); return { ok: true }; };
  const r = await store.archiveSession("codex", id, "human", { providerArchive: fake });
  assert.equal(r.inProvider, "done");
  snap = store.snapshot();
  const s = snap.sessions.find((x) => x.id === id);
  assert.equal(s.archived, true);
  assert.equal(snap.attention.length, 0, "archived sessions never need you");
  assert.deepEqual(s.suggested, []);
  assert.match(fs.readFileSync(path.join(root, ".changes.jsonl"), "utf8"), /"kind":"archiveSession"/);

  await store.archiveSession("codex", id, "human", { archive: false, providerArchive: fake });
  assert.deepEqual(calls, [[id, true], [id, false]]);
  assert.equal(store.snapshot().sessions.find((s) => s.id === id).status, "unread");
  const c = await store.archiveSession("claude", "abc", "human", { providerArchive: fake });
  assert.equal(c.inProvider, "unsupported");
});

test("store: sessions archived in their own app are logged as finished work, with their missions", async () => {
  const { h, w } = home();
  const old = "01a27000-0000-7000-8000-00000000000a";
  const id = "01a27eb6-7374-78e2-9658-e9285d33ec08";
  const row = (i) => jl([
    { timestamp: T(0), type: "session_meta", payload: { id: i, cwd: "/Users/j/code/web-app", source: "vscode" } },
    { timestamp: T(0), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `Work ${i.slice(-1)}` }] } },
  ]);
  w(`.codex/archived_sessions/rollout-2026-12-11T09-00-00-${old}.jsonl`, row(old)); // archived before the first run
  const live = w(`.codex/sessions/2026/12/11/rollout-2026-12-11T10-00-00-${id}.jsonl`, row(id));
  const sessions = new SessionIndex({ home: h });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aw-aroot-"));
  const store = new WorkStore({ root, stateDir: path.join(h, "state"), sessions });
  const { id: mid } = await store.createMission({ title: "Thing" });
  await store.update({ kind: "mission", id: mid }, { type: "linkSession", session: { provider: "codex", id } }, "human");
  sessions.scan(); store.recordNativeArchives();
  const logs = () => fs.readFileSync(path.join(root, ".changes.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => /archiveSession/.test(r.kind));
  assert.equal(logs().length, 0, "first run records existing archives without logging");

  fs.renameSync(live, path.join(h, ".codex/archived_sessions", path.basename(live)));
  sessions.scan(); store.recordNativeArchives();
  assert.deepEqual(logs().map((r) => [r.kind, r.target, r.native, r.missions]), [["archiveSession", `codex:${id}`, true, [store.missions[0].dir]]]);
  assert.equal(store.snapshot().sessions.find((s) => s.id === id).archived, true, "natively archived = archived in the outline");
  sessions.scan(); store.recordNativeArchives();
  assert.equal(logs().length, 1, "logged once");

  fs.renameSync(path.join(h, ".codex/archived_sessions", path.basename(live)), live);
  sessions.scan(); store.recordNativeArchives();
  assert.deepEqual(logs().map((r) => r.kind), ["archiveSession", "unarchiveSession"]);
});
