// The naming policy reaches every path that names work, and renaming a subtask keeps what hangs
// off it. Whether a title reads clearly is the agent's job; these tests only prove the guidance
// and the rename are wired everywhere.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { NAMING_POLICY } from "../service/naming.mjs";
import { makeTools, TITLE_TOOLS } from "../service/tools.mjs";
import { parseMission, missionEdits, applyEdits, newMissionText } from "../service/core.mjs";
import { connect } from "../service/client.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "../service/cli.mjs");
const INSTALL = path.join(HERE, "../install.sh");
const EXAMPLE = "Fix the failing checks on the attachment changes";
const NOW = "2026-12-23T10:00:00";
const run = (text, op) => applyEdits(text, missionEdits(text, op, { actor: "codex:abc", now: NOW }));

test("naming policy: one canonical text with the rules and the worked example", () => {
  for (const rule of [/plain English/, /concrete action and its intended outcome/, /without the chat history/, /error messages and version numbers in notes/, /Split work/, /rename it/]) assert.match(NAMING_POLICY, rule);
  assert.ok(NAMING_POLICY.includes(EXAMPLE));
  assert.ok(NAMING_POLICY.includes("Follow attribution PR CI and producer contract validation"));
});

test("naming policy: every agent tool that writes a title carries it", () => {
  const tools = Object.fromEntries(makeTools(async () => null).map((t) => [t.name, t]));
  assert.deepEqual(TITLE_TOOLS.filter((n) => !tools[n]), [], "every title tool exists");
  for (const name of TITLE_TOOLS) assert.ok(tools[name].description.includes(NAMING_POLICY), `${name} description has the policy`);
  // A tool that takes a free-text title or new subtask text must be in the list.
  const takesTitle = Object.values(tools).filter((t) => t.inputSchema.properties.title || t.inputSchema.properties.to || t.name === "work_add_subtask").map((t) => t.name);
  assert.deepEqual(takesTitle.sort(), [...TITLE_TOOLS].sort());
});

test("naming policy: `aw help` shows it with the rename command", () => {
  const r = spawnSync(process.execPath, [CLI, "help"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes(NAMING_POLICY));
  assert.match(r.stdout, /aw rename <mission> --subtask <text> <new title…>/);
});

test("naming policy: install.sh writes it into the Claude, Codex and Copilot instructions, once", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aw-ihome-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aw-iroot-"));
  const bin = path.join(home, "stub-bin");
  fs.mkdirSync(bin);
  // A stand-in `claude` so the installer never touches the real one; exit code picks MCP or CLI text.
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\nexit ${CLAUDE_STUB_EXIT:-1}\n", { mode: 0o755 });
  const install = (args, extra = {}) => {
    const r = spawnSync("bash", [INSTALL, ...args], { env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), PATH: `${bin}:${process.env.PATH}`, ...extra }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const files = { claude: ".claude/CLAUDE.md", codex: ".codex/AGENTS.md", copilot: ".copilot/copilot-instructions.md" };
  const read = (k) => fs.readFileSync(path.join(home, files[k]), "utf8");
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(home, files.codex), "# My own rules\n\nKeep me.\n");

  install([root]); // Claude without MCP: gets the aw text
  install([root], { CLAUDE_STUB_EXIT: "0" }); // again, Claude with MCP: block replaced, not repeated
  for (const k of Object.keys(files)) {
    const s = read(k);
    assert.equal(s.split("<!-- BEGIN agentic-work -->").length, 2, `${k}: exactly one block`);
    assert.equal(s.split(NAMING_POLICY).length, 2, `${k}: the policy once`);
    assert.match(s, /### Clear work-item titles/);
  }
  assert.match(read("codex"), /Keep me\./, "user text outside the block survives");
  assert.match(read("codex"), /work_rename_subtask/);
  assert.match(read("claude"), /work_rename_subtask/);
  assert.match(read("copilot"), /aw rename <mission> --subtask/);
  install(["--remove"]);
  for (const k of Object.keys(files)) assert.ok(!read(k).includes(NAMING_POLICY), `${k}: removed`);
  assert.match(read("codex"), /Keep me\./);
});

test("rename subtask: keeps keyword, reason, links, children and linked sessions; logs the old title", () => {
  let t = newMissionText({ id: "m", title: "Attachments", state: "INPROGRESS", created: "2026-12-23" });
  t = run(t, { type: "addSubtask", text: "Follow attribution PR CI", url: "https://github.com/o/r/pull/7" });
  t = run(t, { type: "addSubtask", text: "Other work" });
  t = run(t, { type: "addSubtask", text: "Child step" });
  t = run(t, { type: "indentSubtask", text: "Other work", dir: 1 }); // under the one we rename
  t = run(t, { type: "indentSubtask", text: "Child step", dir: 1 });
  t = run(t, { type: "setSubtaskState", text: "Follow attribution", state: "BLOCKED", note: "waiting on the producer team" });
  t = run(t, { type: "linkSession", session: { provider: "codex", id: "s1" }, subtask: "Follow attribution PR CI" });
  t = run(t, { type: "linkSession", session: { provider: "claude", id: "s2" }, subtask: "Other work" });

  const after = run(t, { type: "renameSubtask", text: "follow attribution", to: `  ${EXAMPLE}\n` });
  const m = parseMission(after, "m");
  const x = m.subtasks.find((s) => s.text === EXAMPLE);
  assert.ok(x, "renamed");
  assert.equal(x.state, "BLOCKED");
  assert.equal(x.reason?.text, "waiting on the producer team", "the reason follows the rename");
  assert.equal(x.links[0].url, "https://github.com/o/r/pull/7");
  assert.equal(m.subtasks.find((s) => s.text === "Other work").parent, x.index, "children stay under it");
  assert.equal(m.sessions.find((s) => s.id === "s1").subtask, EXAMPLE, "its session moves with it");
  assert.equal(m.sessions.find((s) => s.id === "s2").subtask, "Other work", "other sessions untouched");
  assert.match(m.lastProgress, /\(codex:abc\) Subtask "Follow attribution PR CI" renamed to "Fix the failing checks/);
  assert.equal(m.subtasks.length, 3, "nothing added or removed");

  assert.deepEqual(missionEdits(after, { type: "renameSubtask", text: EXAMPLE, to: EXAMPLE }, { actor: "x", now: NOW }), [], "same title: no change");
  assert.throws(() => run(after, { type: "renameSubtask", text: EXAMPLE, to: "  " }), /empty/);
  assert.throws(() => run(after, { type: "renameSubtask", text: EXAMPLE, to: "Other work" }), /already has that title/);
  assert.throws(() => run(after, { type: "renameSubtask", text: "nope", to: "x" }), /not found/);
});

test("rename subtask through `aw`: recorded in history and undoable", async (t) => {
  const root = fs.mkdtempSync("/tmp/aw-rroot-");
  const home = fs.mkdtempSync("/tmp/aw-rhome-") // short path: the socket lives under HOME;
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_CODE_SESSION_ID|CODEX_THREAD_ID|COPILOT_SESSION_ID|AGENTIC_WORK_ROOT)$/.test(k)));
  const aw = (...args) => spawnSync(process.execPath, [CLI, "--root", root, ...args], { env: { ...base, HOME: home, CLAUDE_CODE_SESSION_ID: "34ed69b3-aaaa" }, encoding: "utf8" });
  t.after(async () => { try { const { conn } = await connect(root, { home, spawnIfMissing: false }); await conn.request("work/shutdown", {}); } catch {} });
  const { conn } = await connect(root, { home, nodePath: process.execPath });
  const { id } = await conn.request("work/createMission", { title: "Attachments" });
  conn.close();
  const file = path.join(root, "missions", id, "mission.md");

  assert.equal(aw("subtask", id, "Follow", "attribution", "PR", "CI").status, 0);
  assert.equal(aw("rename", id, "Fix the checks").status, 2, "--subtask is required");
  const r = aw("rename", id, "--subtask", "Follow attribution", ...EXAMPLE.split(" "));
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(file, "utf8"), new RegExp(`^- ${EXAMPLE}$`, "m"));
  const h = aw("history", id).stdout;
  assert.match(h, /claude:34ed69b3\s+renameSubtask/);
  assert.equal(aw("undo").status, 0);
  assert.match(fs.readFileSync(file, "utf8"), /^- Follow attribution PR CI$/m);
});
