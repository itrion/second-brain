import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connect } from "../service/client.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "../service/cli.mjs");

test("cli: Claude-style agent records work through `aw`, attributed to its session", async (t) => {
  const root = fs.mkdtempSync("/tmp/aw-croot-");
  const home = fs.mkdtempSync("/tmp/aw-chome-");
  const SID = "34ed69b3-0f73-47a6-a03a-a3f3ee02f1f3";
  // Strip any real agent session env so only what we set is detected.
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_CODE_SESSION_ID|CODEX_THREAD_ID|COPILOT_SESSION_ID|AGENTIC_WORK_ROOT)$/.test(k)));
  const aw = (args, { env = {}, input } = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...base, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), ...env }, input, encoding: "utf8" });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const ok = (args, opts) => { const r = aw(args, opts); assert.equal(r.code, 0, `aw ${args.join(" ")} failed: ${r.err}`); return r.out; };
  t.after(async () => { try { const { conn } = await connect(root, { home, spawnIfMissing: false }); await conn.request("work/shutdown", {}); } catch {} });

  // No root anywhere → clear error.
  assert.equal(aw(["list"]).code, 2);
  // Root from the config file the installer writes.
  fs.mkdirSync(path.join(home, ".config", "agentic-work"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "agentic-work", "root"), root + "\n");

  const { conn } = await connect(root, { home, nodePath: process.execPath });
  const { id: mission } = await conn.request("work/createMission", { title: "Agentic work system", jira: "ABC-1" });
  conn.close();

  const claude = { env: { CLAUDE_CODE_SESSION_ID: SID } };
  assert.match(ok(["list"], claude), new RegExp(`^${mission}  INBOX`));
  ok(["link", mission], claude);
  ok(["subtask", mission, "Outline", "view"], claude);
  ok(["progress", mission, "CLI", "works"], claude);
  ok(["check", mission, "outline"], claude);
  ok(["link", mission, "--subtask", "outline"], claude);
  assert.match(fs.readFileSync(path.join(root, "missions", mission, "mission.md"), "utf8"), /subtask: Outline view/);
  assert.equal(aw(["link", mission, "--subtask", "nope"], claude).code, 1);
  ok(["state", mission, "inprogress", "build", "started"], claude);
  ok(["note", mission, "design.md"], { ...claude, input: "# Design\n\nSingle writer.\n" });
  ok(["capture", "Look at Emacs bridge"], claude);

  const text = ok(["get", mission]);
  assert.match(text, /state: INPROGRESS/);
  assert.match(text, /- \[x\] Outline view/);
  assert.match(text, /\(claude:34ed69b3\) CLI works/);
  assert.match(text, /\(claude:34ed69b3\) State → INPROGRESS: build started/);
  assert.match(text, new RegExp(`id: ${SID}`));
  assert.equal(fs.readFileSync(path.join(root, "missions", mission, "design.md"), "utf8"), "# Design\n\nSingle writer.\n");
  assert.match(ok(["list"]), /inbox:\n {2}INBOX {2}Look at Emacs bridge/);
  const found = JSON.parse(ok(["find", "--json"], claude));
  assert.ok("linked" in found);
  assert.match(fs.readFileSync(path.join(root, ".changes.jsonl"), "utf8"), /claude:34ed69b3/);

  // Create on request: `aw new` creates and links the caller's session.
  const created = ok(["new", "Flow", "map", "ABC-77"], claude);
  const got = ok(["get", created]);
  assert.match(got, /title: Flow map ABC-77/);
  assert.match(got, /jira: ABC-77/);
  assert.match(got, /order: \d+/);
  assert.match(got, new RegExp(`id: ${SID}`));

  // Errors: bad state, unknown mission, link without a session.
  assert.equal(aw(["state", mission, "WAITING"], claude).code, 2);
  assert.equal(aw(["state", mission, "BLOCKED"], claude).code, 1, "BLOCKED without a reason fails");
  assert.equal(aw(["progress", "nope", "x"], claude).code, 1);
  assert.equal(aw(["link", mission]).code, 2);
});
