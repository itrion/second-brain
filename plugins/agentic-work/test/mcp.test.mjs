import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connect } from "../service/client.mjs";

const MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), "../service/mcp.mjs");

test("mcp: an agent lists, links, records progress and state, writes a note", async (t) => {
  const root = fs.mkdtempSync("/tmp/aw-mroot-");
  const home = fs.mkdtempSync("/tmp/aw-mhome-");
  const p = spawn(process.execPath, [MCP, "--root", root], { env: { ...process.env, HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(async () => {
    p.stdin.end();
    try { const { conn } = await connect(root, { home, spawnIfMissing: false }); await conn.request("work/shutdown", {}); } catch {}
  });
  const waiting = new Map();
  readline.createInterface({ input: p.stdout }).on("line", (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve) => { const i = ++id; waiting.set(i, resolve); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
  const call = async (name, args) => {
    const r = await rpc("tools/call", { name, arguments: args });
    assert.ok(!r.result.isError, `${name} failed: ${r.result.content?.[0]?.text}`);
    return r.result.content[0].text;
  };

  const init = await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code", version: "x" }, capabilities: {} });
  assert.equal(init.result.serverInfo.name, "agentic-work");
  const tools = (await rpc("tools/list", {})).result.tools.map((x) => x.name);
  assert.ok(tools.includes("work_progress") && tools.includes("work_set_state") && tools.includes("work_create_mission"));

  // Seed a mission through the service, as Johan would.
  const { conn } = await connect(root, { home, nodePath: process.execPath });
  const { id: mission } = await conn.request("work/createMission", { title: "Agentic work system", jira: "ABC-1" });
  conn.close();

  const list = JSON.parse(await call("work_list", {}));
  assert.equal(list.missions[0].id, mission);
  await call("work_link_session", { mission, provider: "claude", session_id: "34ed69b3-0f73-47a6-a03a-a3f3ee02f1f3" });
  await call("work_add_subtask", { mission, text: "Outline view" });
  await call("work_progress", { mission, text: "Service tests green", provider: "claude", session_id: "34ed69b3-0f73" });
  await call("work_check_subtask", { mission, text: "outline" });
  await call("work_set_state", { mission, state: "INPROGRESS", note: "build started" });
  await call("work_write_note", { mission, name: "design notes", content: "# Design\n\nSingle writer." });
  const text = await call("work_get", { mission });
  assert.match(text, /state: INPROGRESS/);
  assert.match(text, /- \[x\] Outline view/);
  assert.match(text, /\(claude:34ed69b3\) Service tests green/);
  assert.match(text, /\(claude-code\) State → INPROGRESS: build started/);
  assert.match(text, /id: 34ed69b3-0f73-47a6-a03a-a3f3ee02f1f3/);
  assert.equal(fs.readFileSync(path.join(root, "missions", mission, "design-notes.md"), "utf8"), "# Design\n\nSingle writer.\n");
  const bad = await rpc("tools/call", { name: "work_set_state", arguments: { mission: "nope", state: "DONE" } });
  assert.equal(bad.result.isError, true);
});
