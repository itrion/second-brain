#!/usr/bin/env node
// `aw` — command-line access to the work service for agents that can't load the MCP server
// (Claude Code under an MCP allowlist) and for scripts. Same tools, same attribution, same
// single-writer service as mcp.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect } from "./client.mjs";
import { makeTools } from "./tools.mjs";
import { STATES } from "./core.mjs";
import { NAMING_POLICY } from "./naming.mjs";

const HELP = `aw — update Johan's work items (missions and inbox)

  aw list [--all]                       active missions and inbox items
  aw get <mission>                      full mission Markdown
  aw find [session-id]                  missions linked to / suggested for a session (default: yours)
  aw link <mission> [--subtask <text>]  link your session to a mission (optionally to one of its subtasks)
  aw unlink <mission> --session <id>    remove a session linked by mistake
  aw progress <mission> <text…>         append a one-line progress entry
  aw state <mission> <STATE> [why…]     change business state (${STATES.join(" ")})
  aw subtask <mission> <text…> [--url <url>]  add a subtask (with its PR/Jira/doc link)
  aw ref <mission> <url> [--subtask <text>]   attach a link to the mission or one of its subtasks
  aw state <mission> <STATE> [why…] --subtask <text>   set a subtask keyword (OPEN INPROGRESS FOLLOWING BLOCKED DONE WONT)
  aw rename <mission> --subtask <text> <new title…>   rename a subtask; keeps its state, links and sessions
  aw check <mission> <text…> [--undo]   mark DONE (or open again) the subtask containing <text>
  aw note <mission> <name.md> [file]    write a note in the mission folder (content from file or stdin)
  aw capture <text…>                    capture a small item in the inbox
  aw recurring                          list recurring items (add --json for recent runs)
  aw recurring manual <id> <first-date> <days> <title…>
  aw recurring scheduled <automation-id> [title…]
                                        Optional: --mission <id> [--subtask <text>] or --mission <id> --dedicated
  aw recurring complete <id> [--url <evidence>]
  aw history [mission]                  recent changes (newest first) with their version ids
  aw undo [--version <id>]              undo your latest change (again: one further back), or one specific change
  aw redo                               redo your latest undo
  aw new <title…> [--jira KEY]          create a mission (only when Johan asks for one); links your session.
                                        The issue key goes in --jira, not in the title

Options: --json (raw output)  --root <dir>  --provider <p> --session <id> (default: from the environment)
Root comes from --root, $AGENTIC_WORK_ROOT, or ~/.config/agentic-work/root.

Writing titles (aw new, aw subtask, aw rename, aw capture):
${NAMING_POLICY}`;

// ---- argument parsing -------------------------------------------------------------
const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (["--json", "--all", "--undo", "--dedicated", "-h", "--help"].includes(a)) flags[a.replace(/^-+/, "")] = true;
  else if (["--root", "--provider", "--session", "-p", "--subtask", "--url", "--jira", "--version", "--mission"].includes(a)) flags[a.replace(/^-+/, "")] = argv[++i];
  else pos.push(a);
}
const die = (msg, code = 2) => { process.stderr.write(`aw: ${msg}\n`); process.exit(code); };
const [cmd, ...rest] = pos;
if (!cmd || flags.h || flags.help || cmd === "help") { console.log(HELP); process.exit(cmd ? 0 : flags.h || flags.help ? 0 : 2); }

const configRoot = () => {
  const f = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "agentic-work", "root");
  try { return fs.readFileSync(f, "utf8").trim() || undefined; } catch { return undefined; }
};
const ROOT = flags.root || process.env.AGENTIC_WORK_ROOT || configRoot();
if (!ROOT) die("no work root: pass --root, set AGENTIC_WORK_ROOT, or run install.sh");

// Who is calling: explicit flags win, then the provider's own session env var.
const detect = () => {
  if (flags.session) return { provider: flags.provider, session_id: flags.session };
  const e = process.env;
  if (e.CLAUDE_CODE_SESSION_ID) return { provider: "claude", session_id: e.CLAUDE_CODE_SESSION_ID };
  if (e.CODEX_THREAD_ID) return { provider: "codex", session_id: e.CODEX_THREAD_ID };
  if (e.COPILOT_SESSION_ID) return { provider: "copilot", session_id: e.COPILOT_SESSION_ID };
  return { provider: flags.provider };
};
const me = detect();
const clientName = me.provider || "cli";

let service;
const svc = async () => {
  if (!service) service = await connect(ROOT, { role: "agent", actor: clientName, nodePath: process.execPath });
  return service.conn;
};
const tools = Object.fromEntries(makeTools(svc, () => clientName).map((t) => [t.name, t.run]));
const need = (n, usage) => { if (rest.length < n) die(`usage: aw ${usage}`); };
const text = (from) => rest.slice(from).join(" ").trim();
const readStdin = () => { try { return fs.readFileSync(0, "utf8"); } catch { return ""; } };

// ---- commands ----------------------------------------------------------------------
const COMMANDS = {
  list: async () => {
    const r = await tools.work_list({ include_done: !!flags.all });
    if (flags.json) return r;
    const lines = r.missions.map((m) => `${m.id}  ${m.state}  ${m.title}  (${m.subtasks.done}/${m.subtasks.total} subtasks${m.sessions ? `, ${m.sessions} session${m.sessions > 1 ? "s" : ""}` : ""})`);
    if (r.inbox.length) lines.push("", "inbox:", ...r.inbox.map((i) => `  ${i.state}  ${i.title}`));
    return lines.join("\n") || "no active work items";
  },
  get: async () => { need(1, "get <mission>"); return tools.work_get({ mission: rest[0] }); },
  find: async () => {
    const id = rest[0] || me.session_id;
    if (!id) die("usage: aw find <session-id> (no session id in the environment)");
    return tools.work_find_for_session({ session_id: id });
  },
  link: async () => {
    need(1, "link <mission>");
    if (!me.session_id) die("can't tell which session you are; pass --session <id> (and --provider if aw can't find it)");
    return tools.work_link_session({ mission: rest[0], ...(flags.subtask !== undefined ? { subtask: flags.subtask } : {}), ...me });
  },
  unlink: async () => {
    need(1, "unlink <mission> --session <id>");
    if (!flags.session) die("usage: aw unlink <mission> --session <id>");
    return tools.work_unlink_session({ mission: rest[0], session_id: flags.session });
  },
  progress: async () => { need(2, "progress <mission> <text…>"); return tools.work_progress({ mission: rest[0], text: text(1), ...me }); },
  state: async () => {
    need(2, "state <mission> <STATE> [why…] [--subtask <text>]   (why is required for BLOCKED, FOLLOWING, WONT)");
    const state = rest[1].toUpperCase();
    if (flags.subtask !== undefined) {
      const SUB = ["INPROGRESS", "FOLLOWING", "BLOCKED", "DONE", "WONT"];
      if (state !== "OPEN" && !SUB.includes(state)) die(`unknown subtask state ${rest[1]}; one of OPEN ${SUB.join(" ")}`);
      return tools.work_set_subtask_state({ mission: rest[0], text: flags.subtask, state: state === "OPEN" ? undefined : state, note: text(2) || undefined, ...me });
    }
    if (!STATES.includes(state)) die(`unknown state ${rest[1]}; one of ${STATES.join(" ")}`);
    return tools.work_set_state({ mission: rest[0], state, note: text(2) || undefined, ...me });
  },
  subtask: async () => { need(2, "subtask <mission> <text…> [--url <url>]"); return tools.work_add_subtask({ mission: rest[0], text: text(1), ...(flags.url ? { url: flags.url } : {}), ...me }); },
  ref: async () => { need(2, "ref <mission> <url> [--subtask <text>]"); return tools.work_add_link({ mission: rest[0], url: rest[1], ...(flags.subtask ? { subtask: flags.subtask } : {}), ...me }); },
  rename: async () => {
    if (!flags.subtask || rest.length < 2) die("usage: aw rename <mission> --subtask <current text> <new title…>");
    return tools.work_rename_subtask({ mission: rest[0], text: flags.subtask, to: text(1), ...me });
  },
  check: async () => { need(2, "check <mission> <text…> [--undo]"); return tools.work_check_subtask({ mission: rest[0], text: text(1), done: !flags.undo, ...me }); },
  note: async () => {
    need(2, "note <mission> <name.md> [file]");
    const content = rest[2] ? fs.readFileSync(rest[2], "utf8") : readStdin();
    if (!content.trim()) die("note content is empty (pass a file or pipe it on stdin)");
    return tools.work_write_note({ mission: rest[0], name: rest[1], content, ...me });
  },
  new: async () => {
    need(1, "new <title…>");
    const r = await tools.work_create_mission({ title: text(0), ...(flags.jira ? { jira: flags.jira } : {}), ...me });
    if (me.session_id) await tools.work_link_session({ mission: r.id, ...me });
    return flags.json ? r : r.id;
  },
  history: async () => {
    const r = await tools.work_history({ ...(rest[0] ? { mission: rest[0] } : {}), limit: 30 });
    if (flags.json) return r;
    return r.map((v) => `${v.id}  ${v.ts.slice(0, 16).replace("T", " ")}  ${v.actor}  ${v.kind}${v.undoes ? ` (of ${v.undoes})` : ""}  ${v.file}\n    ${v.summary}`).join("\n") || "no changes recorded yet";
  },
  undo: async () => {
    const r = await tools.work_undo({ ...(flags.version ? { version: flags.version } : {}), ...me });
    return flags.json || !r.undone ? r : `undid ${r.kind} by ${r.by} on ${r.file} (${r.ts.slice(0, 16).replace("T", " ")})\n    ${r.summary}`;
  },
  redo: async () => {
    const r = await tools.work_undo({ redo: true, ...me });
    return flags.json || !r.undone ? r : `redid ${r.file}\n    ${r.summary}`;
  },
  capture: async () => {
    need(1, "capture <text…>");
    return tools.work_capture({ title: text(0), ...me });
  },
  recurring: async () => {
    const [action, id, firstDue, every] = rest;
    const conn = await svc();
    const actor = me.session_id ? `${me.provider || clientName}:${me.session_id.slice(0, 8)}` : clientName;
    if (action === "manual" || action === "scheduled") {
      need(action === "manual" ? 5 : 2, "recurring manual <id> <first-date> <days> <title…> | recurring scheduled <automation-id> [title…]");
      if (flags.subtask && !flags.mission) die("--subtask needs --mission");
      return conn.request("work/setRecurring", {
        id, kind: action, title: text(action === "manual" ? 4 : 2),
        firstDue: action === "manual" ? firstDue : undefined, every,
        mission: flags.mission, subtask: flags.subtask, dedicated: !!flags.dedicated, actor,
      });
    }
    if (action && action !== "complete") die(`unknown recurring command ${action}`);
    const { recurring = [] } = await conn.request("work/snapshot", {});
    if (action === "complete") {
      const item = recurring.find((r) => r.id === id && r.kind === "manual");
      if (!item?.due) die("select a manual routine that is due");
      return conn.request("work/completeRecurring", { id, due: item.next, url: flags.url, actor });
    }
    if (flags.json) return recurring;
    return recurring.map((r) => {
      const next = typeof r.next === "number" ? new Date(r.next).toLocaleString() : r.next;
      return `${r.id}  ${r.kind === "manual" ? (r.due ? "due" : "upcoming") : r.status}  ${r.title}${next ? `  ·  next ${next}` : ""}`;
    }).join("\n") || "no recurring items";
  },
};

const run = COMMANDS[cmd];
if (!run) die(`unknown command ${cmd}\n\n${HELP}`);
try {
  const r = await run();
  const out = typeof r === "string" ? r : flags.json || r === undefined ? JSON.stringify(r ?? null, null, 2) : summarize(r);
  if (out) console.log(out);
  service?.conn.close();
  process.exit(0);
} catch (e) {
  service?.conn.close();
  die(e.message, 1);
}

function summarize(r) {
  if (r && typeof r === "object" && ("linked" in r || "suggested" in r)) return JSON.stringify(r, null, 2);
  return "ok";
}
