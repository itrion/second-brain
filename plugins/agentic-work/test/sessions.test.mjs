import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionIndex, deriveStatus, jiraKeys } from "../service/sessions.mjs";

const T = (min) => new Date(Date.parse("2026-12-11T12:00:00Z") + min * 60000).toISOString();
const NOW = Date.parse("2026-12-11T12:30:00Z");
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

function fakeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aw-home-"));
  const w = (rel, text) => { const p = path.join(home, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
  return { home, w };
}
const statusOf = (idx, provider, id, opts = {}) => deriveStatus(idx.get(provider, id), { now: NOW, ...opts });

test("codex: running, then unread, ack clears it; a turn ending in a question needs input; subagents hidden", () => {
  const { home, w } = fakeHome();
  const id = "01a2646a-27e1-70d3-9b28-b5b799413cfc";
  const f = w(`.codex/sessions/2026/12/11/rollout-2026-12-11T09-23-28-${id}.jsonl`, jl([
    { timestamp: T(0), type: "session_meta", payload: { id, cwd: "/w/ABC-417405-json", originator: "Codex Desktop", source: "vscode", git: { branch: "feat/ABC-417405" } } },
    { timestamp: T(0), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>" }, { type: "input_text", text: "Review PR #3003 for security" }] } },
    { timestamp: T(1), type: "event_msg", payload: { type: "task_started" } },
  ]));
  w(".codex/sessions/2026/12/11/rollout-2026-12-11T09-30-00-01a2646a-0000-7000-8000-000000000000.jsonl", jl([
    { timestamp: T(2), type: "session_meta", payload: { id: "01a2646a-0000-7000-8000-000000000000", source: { subagent: { other: "guardian" } } } },
  ]));
  const idx = new SessionIndex({ home });
  idx.scan(NOW);
  assert.equal(statusOf(idx, "codex", id), "running");
  assert.equal(idx.get("codex", id).title, "Review PR #3003 for security");
  assert.deepEqual(jiraKeys(idx.get("codex", id)), ["ABC-417405"]);
  assert.equal(idx.list().length, 1, "guardian subagent hidden");

  fs.appendFileSync(f, jl([{ timestamp: T(5), type: "event_msg", payload: { type: "task_complete", last_agent_message: "Found one P2 issue." } }]));
  assert.equal(idx.scan(NOW), true, "incremental read picks up appended line");
  assert.equal(statusOf(idx, "codex", id), "unread");
  assert.equal(idx.get("codex", id).lastMessage, "Found one P2 issue.");
  assert.equal(statusOf(idx, "codex", id, { ack: Date.parse(T(6)) }), "idle");
  assert.equal(statusOf(idx, "codex", id, { since: Date.parse(T(10)) }), "idle", "baseline suppresses old turns");
  assert.equal(idx.scan(NOW), false, "no change, no rescan");
  fs.appendFileSync(f, jl([{ timestamp: T(11), type: "event_msg", payload: { type: "task_started" } }, { timestamp: T(12), type: "event_msg", payload: { type: "task_complete", last_agent_message: "Found one P2 issue.\n\nShould I fix it in this PR?" } }]));
  idx.scan(NOW);
  assert.equal(statusOf(idx, "codex", id), "needs-input", "a plain-text question waits on Johan");
});

test("codex: scans a rollout in chunks and preserves a UTF-8 character split across appends", () => {
  const { home, w } = fakeHome();
  const id = "01a2646a-27e1-70d3-9b28-b5b799413cfc";
  const meta = jl([{ timestamp: T(0), type: "session_meta", payload: { id, cwd: "/w/second-brain" } }]);
  const padding = jl([{ payload: "x".repeat(1024 * 1024) }]);
  const completion = Buffer.from(jl([{ timestamp: T(1), type: "event_msg", payload: { type: "task_complete", last_agent_message: "Revisión lista 🎉" } }]));
  const split = completion.indexOf(Buffer.from("🎉")) + 1;
  const f = w(`.codex/sessions/rollout-2026-12-11T09-23-28-${id}.jsonl`, Buffer.concat([
    Buffer.from(meta + padding), completion.subarray(0, split),
  ]));
  const idx = new SessionIndex({ home });
  idx.scan(NOW);
  assert.equal(idx.get("codex", id).cwd, "/w/second-brain");
  assert.equal(idx.get("codex", id).lastMessage, null);

  fs.appendFileSync(f, completion.subarray(split));
  assert.equal(idx.scan(NOW), true);
  assert.equal(idx.get("codex", id).lastMessage, "Revisión lista 🎉");
  assert.equal(idx.scan(NOW), false);
});

test("claude: hooks give needs-approval; transcript gives needs-input and unread", () => {
  const { home, w } = fakeHome();
  const id = "34ed69b3-0f73-47a6-a03a-a3f3ee02f1f3";
  const f = w(`.claude/projects/-Users-x-notepad/${id}.jsonl`, jl([
    { type: "custom-title", customTitle: "Agentic work system", sessionId: id },
    { type: "user", timestamp: T(0), cwd: "/x/notepad", gitBranch: "HEAD", entrypoint: "claude-desktop", message: { role: "user", content: "Build the thing" } },
    { type: "assistant", timestamp: T(1), message: { stop_reason: "tool_use", content: [{ type: "tool_use", name: "Bash" }] } },
  ]));
  w(`.claude/projects/-Users-x-notepad/${id}/subagents/agent-1.jsonl`, jl([{ type: "user", timestamp: T(0), message: { content: "sub" } }]));
  const hooks = w(".local/state/agentic-work/hook-events.jsonl", jl([
    { ts: T(2), provider: "claude", event: "Notification", session_id: id, notification_type: "permission_prompt" },
  ]));
  const idx = new SessionIndex({ home });
  idx.scan(NOW);
  const s = idx.get("claude", id);
  assert.equal(s.title, "Agentic work system");
  assert.equal(s.client, "claude-desktop");
  assert.equal(statusOf(idx, "claude", id), "needs-approval");

  fs.appendFileSync(hooks, jl([{ ts: T(3), provider: "claude", event: "PostToolUse", session_id: id }]));
  idx.scan(NOW);
  assert.equal(statusOf(idx, "claude", id), "running");

  fs.appendFileSync(f, jl([{ type: "assistant", timestamp: T(4), message: { stop_reason: "tool_use", content: [{ type: "tool_use", name: "AskUserQuestion" }] } }]));
  idx.scan(NOW);
  assert.equal(statusOf(idx, "claude", id), "needs-input");

  fs.appendFileSync(f, jl([
    { type: "user", timestamp: T(6), message: { content: [{ type: "tool_result", content: "answer" }] } },
    { type: "assistant", timestamp: T(7), message: { stop_reason: "end_turn", content: [{ type: "text", text: "All done." }] } },
  ]));
  idx.scan(NOW);
  assert.equal(statusOf(idx, "claude", id), "unread");
  assert.equal(idx.list().length, 1, "subagent transcripts excluded");
});

test("copilot: pending permission, then turn end, and live lock", () => {
  const { home, w } = fakeHome();
  const id = "4607b30e-5719-4ddc-8715-82b75d36d25f";
  const dir = `.copilot/session-state/${id}`;
  w(`${dir}/workspace.yaml`, "id: x\ncwd: /w/ABC-428707-deps\nbranch: feat/ABC-431225-warnings\nclient_name: vscode-agent-host\nname: Dependency warnings\nuser_named: false\n");
  const ev = w(`${dir}/events.jsonl`, jl([
    { type: "session.start", timestamp: T(0), data: {} },
    { type: "user.message", timestamp: T(1), data: { content: "Add warnings UX" } },
    { type: "assistant.turn_start", timestamp: T(1), data: {} },
    { type: "permission.requested", timestamp: T(2), data: { requestId: "r1" } },
  ]));
  w(`${dir}/inuse.123.lock`, "123");
  const idx = new SessionIndex({ home });
  idx.scan(NOW);
  assert.equal(statusOf(idx, "copilot", id), "needs-approval");
  assert.equal(idx.get("copilot", id).live, true);
  assert.deepEqual(jiraKeys(idx.get("copilot", id)).sort(), ["ABC-428707", "ABC-431225"]);

  fs.appendFileSync(ev, jl([
    { type: "permission.completed", timestamp: T(3), data: { requestId: "r1" } },
    { type: "assistant.turn_end", timestamp: T(4), data: {} },
    { type: "assistant.turn_start", timestamp: T(4), data: {} },
    { type: "assistant.message", timestamp: T(5), data: { content: "Done: warnings added." } },
    { type: "assistant.turn_end", timestamp: T(5), data: {} },
    { type: "session.usage_record", timestamp: T(6), data: {} },
  ]));
  idx.scan(NOW);
  assert.equal(statusOf(idx, "copilot", id), "unread");
  assert.equal(idx.get("copilot", id).lastMessage, "Done: warnings added.");
});

test("stale running turn becomes idle; old pending approval is not attention", () => {
  const s = { lastActivity: Date.parse(T(-120)), turnStartedAt: Date.parse(T(-120)), turnEndedAt: 0, approvalSince: 0, inputSince: 0 };
  assert.equal(deriveStatus(s, { now: NOW }), "idle");
  const old = { lastActivity: Date.parse(T(-60 * 24)), turnStartedAt: Date.parse(T(-60 * 24)), turnEndedAt: 0, approvalSince: Date.parse(T(-60 * 24)), inputSince: 0 };
  assert.notEqual(deriveStatus(old, { now: NOW }), "needs-approval");
});

test("codex: a permission request approved automatically is not attention; one left waiting is", () => {
  const t0 = Date.parse(T(0));
  const base = { provider: "codex", lastActivity: t0 + 2000, turnStartedAt: t0, turnEndedAt: 0, approvalSince: t0 + 2000, inputSince: 0 };
  // Within the grace period: not yet.
  assert.notEqual(deriveStatus(base, { now: t0 + 4000 }), "needs-approval");
  // Something happened after the request (command ran after automatic review): not attention.
  assert.equal(deriveStatus({ ...base, lastActivity: t0 + 3500 }, { now: t0 + 20000 }), "running");
  // Quiet since the request, past the grace period: it is waiting on Johan.
  assert.equal(deriveStatus(base, { now: t0 + 20000 }), "needs-approval");
});

test("sessions archived in their own app are flagged: Codex archived_sessions folder, Claude desktop isArchived", () => {
  const { home, w } = fakeHome();
  const id = "01a27eb6-7374-78e2-9658-e9285d33ec08";
  const name = `rollout-2026-12-11T09-23-28-${id}.jsonl`;
  const rows = jl([
    { timestamp: T(0), type: "session_meta", payload: { id, cwd: "/w/x", source: "vscode" } },
    { timestamp: T(1), type: "event_msg", payload: { type: "task_complete", last_agent_message: "Done." } },
  ]);
  const live = w(`.codex/sessions/2026/12/11/${name}`, rows);
  const cid = "b8fc7575-076f-4182-ba58-19ebaec395e3";
  w(`.claude/projects/-w-x/${cid}.jsonl`, jl([{ type: "user", timestamp: T(0), sessionId: cid, cwd: "/w/x", message: { role: "user", content: "Clean up" } }]));
  const meta = w(`Library/Application Support/Claude/claude-code-sessions/a/b/local_1.json`, JSON.stringify({ cliSessionId: cid, isArchived: false }));
  const idx = new SessionIndex({ home });
  idx.scan(NOW);
  assert.equal(!!idx.get("codex", id).nativeArchived, false);
  assert.equal(!!idx.get("claude", cid).nativeArchived, false);

  // Archive natively: Codex moves the rollout, Claude desktop flips the flag.
  fs.mkdirSync(path.join(home, ".codex/archived_sessions"), { recursive: true });
  fs.renameSync(live, path.join(home, ".codex/archived_sessions", name));
  fs.writeFileSync(meta, JSON.stringify({ cliSessionId: cid, isArchived: true }));
  assert.equal(idx.scan(NOW), true);
  assert.equal(idx.get("codex", id).nativeArchived, true);
  assert.equal(idx.get("claude", cid).nativeArchived, true);

  // Unarchive natively: back to normal.
  fs.renameSync(path.join(home, ".codex/archived_sessions", name), live);
  fs.writeFileSync(meta, JSON.stringify({ cliSessionId: cid, isArchived: false }));
  idx.scan(NOW);
  assert.equal(idx.get("codex", id).nativeArchived, false);
  assert.equal(idx.get("claude", cid).nativeArchived, false);
});

test("resolve finds a session's provider from its id, with or without the agent host prefix", () => {
  const idx = new SessionIndex({ home: fakeHome().home });
  const id = "11111111-2222-3333-4444-555555555555";
  idx.get("copilot", id);
  assert.deepEqual(idx.resolve(undefined, id), { provider: "copilot", id });
  assert.deepEqual(idx.resolve("claude", `ahp-session:/${id}`), { provider: "copilot", id });
  assert.equal(idx.resolve(undefined, "not-a-session"), null);
  assert.deepEqual(idx.resolve("codex", "not-indexed-yet"), { provider: "codex", id: "not-indexed-yet" });
});

test("codex async questions wait on Johan while the agent keeps working, until he replies", () => {
  const { home, w } = fakeHome();
  const id = "01a27f92-b44b-7581-930d-69bbe3bbdcc2";
  const f = w(`.codex/sessions/2026/12/11/rollout-2026-12-11T09-23-28-${id}.jsonl`, jl([
    { timestamp: T(0), type: "session_meta", payload: { id, cwd: "/w/x", originator: "Codex Desktop" } },
    { timestamp: T(1), type: "event_msg", payload: { type: "task_started" } },
    { timestamp: T(2), type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "call_abc123", arguments: "{}" } },
    { timestamp: T(2), type: "response_item", payload: { type: "function_call_output", call_id: "call_abc123", output: "{\"accepted\":true}" } },
    { timestamp: T(3), type: "response_item", payload: { type: "custom_tool_call", name: "exec" } },
  ]));
  const idx = new SessionIndex({ home });
  idx.scan(NOW);
  assert.equal(statusOf(idx, "codex", id), "needs-input");
  fs.appendFileSync(f, jl([{ timestamp: T(4), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<codex_internal_context source=\"goal\">continue</codex_internal_context>" }] } }]));
  idx.scan(NOW);
  assert.equal(statusOf(idx, "codex", id), "needs-input", "internal context is not a reply");
  fs.appendFileSync(f, jl([{ timestamp: T(5), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<send_user_message_question_reply>[{\"questionItemId\":\"[\\\"request_user_input_async\\\",\\\"call_abc123\\\",0]\"}]" }] } }]));
  idx.scan(NOW);
  assert.notEqual(statusOf(idx, "codex", id), "needs-input");
});

test("copilot ask_user waits on Johan until the tool completes", () => {
  const { home, w } = fakeHome();
  const id = "fe7edf4d-4bbd-4aff-bc45-af9014658cfe";
  const f = w(`.copilot/session-state/${id}/events.jsonl`, jl([
    { timestamp: T(0), type: "session.start", data: { sessionId: id } },
    { timestamp: T(1), type: "user.message", data: { content: "Start the workspace" } },
    { timestamp: T(2), type: "tool.execution_start", data: { toolName: "ask_user", toolCallId: "call_q1" } },
  ]));
  const idx = new SessionIndex({ home });
  idx.scan(NOW);
  assert.equal(statusOf(idx, "copilot", id), "needs-input");
  fs.appendFileSync(f, jl([{ timestamp: T(4), type: "tool.execution_complete", data: { toolCallId: "call_q1", success: true } }]));
  idx.scan(NOW);
  assert.notEqual(statusOf(idx, "copilot", id), "needs-input");
});

test("VS Code's agent session cache gives Copilot titles, thread names and archive state", async () => {
  const { execFileSync } = await import("node:child_process");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aw-vsc-"));
  const dir = path.join(home, "Library/Application Support/Code/User/workspaceStorage/abc");
  fs.mkdirSync(dir, { recursive: true });
  const ahp = "42f69a36-334a-4947-b8b6-207bde34a9c9";
  const cache = [
    { providerType: "openai-codex", resource: "openai-codex://route/local/x", label: "codex one" },
    { providerType: "agent-host-copilotcli", resource: `agent-host-copilotcli:/${ahp}`, label: "PAY-1 details", archived: false, timing: { lastRequestStarted: 2 },
      children: [{ label: "UI prototype review", archived: false }, { label: "old thread", archived: true }] },
    { providerType: "agent-host-copilotcli", resource: "agent-host-copilotcli:/9b5838f9-1e18-48ab-99b5-27b0c0d47c95", label: "Gone", archived: true, timing: { created: 1 } },
  ];
  const db = path.join(dir, "state.vscdb");
  execFileSync("sqlite3", [db, "create table ItemTable (key text primary key, value blob);"]);
  execFileSync("sqlite3", [db, `insert into ItemTable values ('agentSessions.model.cache', '${JSON.stringify(cache).replace(/'/g, "''")}');`]);
  const ix = new SessionIndex({ home });
  const m = ix.readVsCodeAgentSessions();
  assert.deepEqual(m.get(ahp), { label: "PAY-1 details", archived: false, t: 2, threads: ["UI prototype review"] });
  assert.equal(m.get("9b5838f9-1e18-48ab-99b5-27b0c0d47c95").archived, true);
  assert.equal(m.size, 2, "only Copilot entries");
});
