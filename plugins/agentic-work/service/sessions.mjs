// Session index across providers. Read-only: tails each provider's own transcript store
// plus our hook log, and derives a live status per session.
//   Codex   ~/.codex/sessions/**/rollout-*.jsonl      (desktop, VS Code ext, CLI, daemon)
//   Claude  ~/.claude/projects/<slug>/<id>.jsonl      (desktop, VS Code ext, CLI)
//   Copilot ~/.copilot/session-state/<id>/            (VS Code agent host, CLI)
//   Hooks   ~/.local/state/agentic-work/hook-events.jsonl
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { execFileSync } from "node:child_process";
import { JIRA_RE } from "./core.mjs";

// VS Code agent host session id -> Copilot SDK session id, read from the agent host log.
const AGENT_HOST_LOGS = path.join(process.env.HOME || "", "Library/Application Support/Code/logs");
const sdkIds = new Map();
const ahpIds = new Map();
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
function copilotSdkId(id) {
  return agentHostLookup(id, sdkIds, [
    `\\[Copilot:${id}\\][^\\n]*sdkSessionId=(${UUID})`,
    `\\[Copilot:(${UUID})\\][^\\n]*configuration=ahp-session:/${id}`,
  ]);
}
/** The other way: VS Code's agent host id for a Copilot session (null for Copilot CLI sessions). */
export function copilotAgentHostId(sdkId) {
  return agentHostLookup(sdkId, ahpIds, [
    `\\[Copilot:(${UUID})\\][^\\n]*sdkSessionId=${sdkId}`,
    `\\[Copilot:${sdkId}\\][^\\n]*configuration=ahp-session:/(${UUID})`,
  ]);
}
function agentHostLookup(id, cache, patterns) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  if (cache.has(id)) return cache.get(id);
  let found = null;
  try {
    // Newest agent host logs first; most log folders (other windows, restarts) have none.
    const logs = fs.readdirSync(AGENT_HOST_LOGS)
      .map((d) => path.join(AGENT_HOST_LOGS, d, "agenthost.log"))
      .flatMap((f) => { try { return [{ f, t: fs.statSync(f).mtimeMs }]; } catch { return []; } })
      .sort((a, b) => b.t - a.t).slice(0, 3);
    const res = patterns.map((p) => new RegExp(p));
    for (const { f } of logs) {
      let text;
      try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
      for (const re of res) { const m = text.match(re); if (m && m[1] !== id) { found = m[1]; break; } }
      if (found) break;
    }
  } catch { /* no VS Code logs */ }
  if (found) cache.set(id, found);
  return found;
}

const DAY = 86400000;
const ts = (v) => (v ? (typeof v === "number" ? v : Date.parse(v)) || 0 : 0);
const clip = (s, n = 90) => (s ? String(s).replace(/\s+/g, " ").trim().slice(0, n) : null);
const isTitleText = (t) => t && !/^\s*(#|<)/.test(t);

// ------------------------------------------------------------------ incremental line reader
class Tail {
  constructor() { this.files = new Map(); }
  /** Calls onLine for each new complete line; returns true if the file changed. */
  read(file, onLine) {
    let st;
    try { st = fs.statSync(file); } catch { return false; }
    let rec = this.files.get(file);
    if (rec && rec.mtime === st.mtimeMs && rec.size === st.size) return false;
    if (!rec || st.size < rec.offset) rec = { offset: 0, rest: "", decoder: new StringDecoder("utf8") };
    const len = st.size - rec.offset;
    if (len > 0) {
      // A rollout can be much larger than the maximum size of a JavaScript string.
      const buf = Buffer.allocUnsafe(Math.min(len, 1024 * 1024));
      const fd = fs.openSync(file, "r");
      try {
        while (rec.offset < st.size) {
          const bytesRead = fs.readSync(fd, buf, 0, Math.min(buf.length, st.size - rec.offset), rec.offset);
          if (!bytesRead) break;
          const lines = (rec.rest + rec.decoder.write(buf.subarray(0, bytesRead))).split("\n");
          rec.rest = lines.pop();
          for (const line of lines) {
            if (!line) continue;
            let obj;
            try { obj = JSON.parse(line); } catch { continue; }
            onLine(obj);
          }
          rec.offset += bytesRead;
        }
      } finally {
        fs.closeSync(fd);
      }
    }
    rec.mtime = st.mtimeMs;
    rec.size = rec.offset;
    this.files.set(file, rec);
    return true;
  }
}

const recentFiles = (dir, pattern, since, { maxDepth = 5, exclude } = {}) => {
  const out = [];
  const walk = (d, depth) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (exclude?.test(p)) continue;
      if (e.isDirectory()) { if (depth < maxDepth) walk(p, depth + 1); continue; }
      if (!pattern.test(e.name)) continue;
      try { if (fs.statSync(p).mtimeMs >= since) out.push(p); } catch {}
    }
  };
  walk(dir, 0);
  return out;
};

const blank = (provider, id) => ({
  provider, id, client: null, title: null, cwd: null, branch: null, transcript: null,
  startedAt: 0, lastActivity: 0, turnStartedAt: 0, turnEndedAt: 0, approvalSince: 0, inputSince: 0,
  pendingPermissions: new Set(), questions: new Map(), lastMessage: null, asks: false, live: null, hidden: false,
});

/**
 * Does an agent's final message end by asking Johan something? True when the last paragraph
 * ends with "?", or when it is a list of options right after a paragraph that ends with "?".
 */
export function asksQuestion(text) {
  if (!text) return false;
  const paras = String(text).replace(/```[\s\S]*?```/g, " ").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const tail = (p) => (p || "").replace(/[\s*_`>)\]]+$/, "");
  const last = paras[paras.length - 1];
  if (/\?$/.test(tail(last))) return true;
  const isList = last && last.split("\n").every((l) => /^\s*([-*+]|\d+[.)])\s/.test(l));
  return !!isList && /\?$/.test(tail(paras[paras.length - 2]));
}

// ------------------------------------------------------------------ provider parsers

function codexLine(s, o) {
  const t = ts(o.timestamp);
  if (t) s.lastActivity = Math.max(s.lastActivity, t);
  const p = o.payload || {};
  if (o.type === "session_meta") {
    s.id = p.id || s.id;
    s.cwd = p.cwd || s.cwd;
    s.client = p.originator || "codex";
    s.branch = p.git?.branch || s.branch;
    s.startedAt = ts(p.timestamp) || t;
    if ((p.source && typeof p.source === "object" && p.source.subagent) || /guardian|review/.test(p.thread_source || "")) { s.hidden = true; s.hiddenReason = "helper"; }
  } else if (o.type === "response_item" && p.type === "function_call" && p.name === "request_user_input_async") {
    // Codex posts the question and keeps working; it waits on Johan until he replies.
    if (p.call_id) s.questions.set(p.call_id, t);
  } else if (o.type === "response_item" && p.type === "message" && p.role === "user") {
    const all = (p.content || []).map((c) => c.text || "").join("\n");
    if (all.includes("<send_user_message_question_reply>")) for (const id of all.match(/call_[A-Za-z0-9]+/g) || []) s.questions.delete(id);
    else if (all.trim() && !/^\s*(<codex_internal_context|# AGENTS\.md instructions|<environment_context|<user_instructions)/.test(all)) s.questions.clear();
    const text = (p.content || []).map((c) => c.text).find(isTitleText);
    if (text && !s.title) s.title = clip(text);
  } else if (o.type === "event_msg") {
    if (p.type === "task_started" && p.turn_id && p.turn_attribution?.turn_trigger === "automation_heartbeat_scheduled") {
      s.heartbeatTurns ||= new Map();
      s.heartbeatTurns.set(p.turn_id, { at: t, status: "running" });
    }
    const heartbeat = s.heartbeatTurns?.get(p.turn_id);
    if (heartbeat && p.type === "task_complete") Object.assign(heartbeat, { at: t, status: "completed" });
    if (heartbeat && p.type === "turn_aborted") Object.assign(heartbeat, { at: t, status: "interrupted" });
    if (p.type === "task_started") { s.turnStartedAt = t; s.inputSince = 0; }
    else if (p.type === "task_complete") { s.turnEndedAt = t; s.lastMessage = clip(p.last_agent_message, 160); s.asks = asksQuestion(p.last_agent_message); s.approvalSince = 0; }
    else if (p.type === "turn_aborted") { s.turnEndedAt = t; s.approvalSince = 0; }
    else if (/approval_request$/.test(p.type || "")) s.approvalSince = t;
    else if (p.type === "thread_name_updated" && p.thread_name) s.title = clip(p.thread_name);
  }
}

function claudeLine(s, o) {
  if (o.isSidechain) return;
  const t = ts(o.timestamp);
  if (o.cwd) s.cwd = o.cwd;
  if (o.gitBranch && o.gitBranch !== "HEAD") s.branch = o.gitBranch;
  if (o.entrypoint) s.client = o.entrypoint;
  if (o.type === "custom-title" && o.customTitle) { s.title = clip(o.customTitle); s.titleFixed = true; return; }
  if (o.type === "agent-name" && o.agentName && !s.titleFixed) { s.title = clip(o.agentName); return; }
  if (o.type === "last-prompt" && o.lastPrompt && !s.title) { s.title = clip(o.lastPrompt); return; }
  if (!t) return;
  if (!s.startedAt) s.startedAt = t;
  s.lastActivity = Math.max(s.lastActivity, t);
  const content = o.message?.content;
  if (o.type === "user") {
    const isPrompt = typeof content === "string" || (Array.isArray(content) && content.some((c) => c.type === "text"));
    const isToolResult = Array.isArray(content) && content.some((c) => c.type === "tool_result");
    if (isPrompt && !isToolResult) {
      s.turnStartedAt = t; s.inputSince = 0; s.approvalSince = 0;
      if (!s.title) {
        const text = typeof content === "string" ? content : content.find((c) => c.type === "text")?.text;
        if (isTitleText(text)) s.title = clip(text);
      }
    }
    if (isToolResult) { s.inputSince = 0; s.approvalSince = 0; }
  } else if (o.type === "assistant") {
    const stop = o.message?.stop_reason;
    if (Array.isArray(content) && content.some((c) => c.type === "tool_use" && c.name === "AskUserQuestion")) s.inputSince = t;
    if (stop === "end_turn") {
      s.turnEndedAt = t;
      const text = Array.isArray(content) ? content.filter((c) => c.type === "text").map((c) => c.text).join(" ") : null;
      if (text) s.lastMessage = clip(text, 160);
      s.asks = asksQuestion(text);
    }
  }
}

const QUIET_COPILOT = /^(session\.usage_record|session\.usage_checkpoint|session\.binary_asset|hook\.(start|end))$/;

function copilotLine(s, o) {
  const t = ts(o.timestamp);
  const d = o.data || {};
  if (t && !QUIET_COPILOT.test(o.type)) { s.lastActivity = Math.max(s.lastActivity, t); s.lastEventType = o.type; }
  switch (o.type) {
    case "session.start": s.startedAt = t; s.live = true; break;
    case "user.message":
      s.turnStartedAt = t; s.inputSince = 0;
      if (!s.title && isTitleText(d.content)) s.title = clip(d.content);
      break;
    case "assistant.message": if (d.content) { s.lastMessage = clip(d.content, 160); s.asks = asksQuestion(d.content); } break;
    case "assistant.turn_end": s.lastTurnEnd = t; break;
    case "tool.execution_start": if (d.toolName === "ask_user" && d.toolCallId) s.questions.set(d.toolCallId, t); break;
    case "tool.execution_complete": if (d.toolCallId) s.questions.delete(d.toolCallId); break;
    case "permission.requested": s.pendingPermissions.add(d.requestId); s.approvalSince = t; break;
    case "permission.completed": s.pendingPermissions.delete(d.requestId); if (!s.pendingPermissions.size) s.approvalSince = 0; break;
    case "abort": s.turnEndedAt = t; s.pendingPermissions.clear(); s.questions.clear(); s.approvalSince = 0; break;
    case "session.shutdown": s.turnEndedAt = Math.max(s.turnEndedAt, s.lastTurnEnd || t); s.live = false; s.pendingPermissions.clear(); s.questions.clear(); s.approvalSince = 0; break;
  }
  // The agent loop is over when the last meaningful event is an assistant turn end.
  if (s.lastEventType === "assistant.turn_end" && s.lastTurnEnd > s.turnStartedAt) s.turnEndedAt = s.lastTurnEnd;
}

const parseFlatYaml = (text) => Object.fromEntries(text.split("\n").map((l) => /^(\w+):\s*(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].replace(/^"(.*)"$/, "$1")]));

// ------------------------------------------------------------------ index

export class SessionIndex {
  constructor({ home = process.env.HOME, days = 14, hookLog } = {}) {
    this.home = home;
    this.days = days;
    this.hookLog = hookLog || path.join(home, ".local/state/agentic-work/hook-events.jsonl");
    this.tail = new Tail();
    this.sessions = new Map(); // `${provider}:${id}` -> session
  }

  /** Find a session by id when the caller may not know its provider, or knows it by another
   *  id. VS Code's agent host shows Copilot sessions as `ahp-session:/<id>`, while Copilot
   *  stores them under the SDK session id; the agent host log maps one to the other. */
  resolve(provider, rawId) {
    const id = String(rawId || "").trim().replace(/^(agent-host-session:\/\/ahp-session\/|ahp-session:\/)/, "");
    if (!id) return null;
    if (provider && this.sessions.has(`${provider}:${id}`)) return { provider, id };
    for (const k of this.sessions.keys()) {
      const i = k.indexOf(":");
      if (k.slice(i + 1) === id) return { provider: k.slice(0, i), id };
    }
    const sdk = copilotSdkId(id);
    if (sdk) return { provider: "copilot", id: sdk };
    return provider ? { provider, id } : null;
  }

  get(provider, id) {
    const k = `${provider}:${id}`;
    if (!this.sessions.has(k)) this.sessions.set(k, blank(provider, id));
    return this.sessions.get(k);
  }

  /** Sessions archived in their own app. No provider has an archive hook, so read the stores:
   *  Codex moves an archived rollout to ~/.codex/archived_sessions/ (and back on unarchive);
   *  Claude desktop keeps `isArchived` per session in its claude-code-sessions metadata. */
  readNativeArchive() {
    const ids = new Set();
    try {
      for (const n of fs.readdirSync(path.join(this.home, ".codex/archived_sessions"))) {
        const id = /rollout-[\dT:-]+?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(n)?.[1];
        if (id) ids.add(`codex:${id}`);
      }
    } catch {}
    const walk = (d, depth) => {
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const f = path.join(d, e.name);
        if (e.isDirectory() && depth < 3) walk(f, depth + 1);
        else if (/^local_.*\.json$/.test(e.name)) {
          try { const m = JSON.parse(fs.readFileSync(f, "utf8")); if (m.isArchived && m.cliSessionId) ids.add(`claude:${m.cliSessionId}`); } catch {}
        }
      }
    };
    walk(path.join(this.home, "Library/Application Support/Claude/claude-code-sessions"), 0);
    let changed = false;
    // VS Code's agent session list: the titles it shows for Copilot sessions and which ones you
    // archived there. Keyed by the agent host id, which maps to the Copilot session id.
    for (const [ahp, e] of this.readVsCodeAgentSessions()) {
      const sdk = copilotSdkId(ahp);
      if (!sdk) continue;
      if (e.archived) ids.add(`copilot:${sdk}`);
      const s = this.sessions.get(`copilot:${sdk}`);
      if (s && !s.titleFixed && e.label && s.title !== e.label) { s.title = e.label; changed = true; }
      // VS Code can hold several chat threads in one session; their names help find it.
      if (s && JSON.stringify(s.aliases || []) !== JSON.stringify(e.threads)) { s.aliases = e.threads; changed = true; }
    }
    for (const [k, s] of this.sessions) {
      const a = ids.has(k);
      if (!!s.nativeArchived !== a) { s.nativeArchived = a; changed = true; }
    }
    this.nativeArchivedIds = ids;
    return changed;
  }

  /** agent host id -> { label, archived } from every VS Code workspace's agentSessions.model.cache.
   *  A session can have several entries (one per chat thread); the most recently used wins. */
  readVsCodeAgentSessions() {
    const base = path.join(this.home, "Library/Application Support/Code/User/workspaceStorage");
    this.vsCache ||= new Map(); // db file -> { mtime, entries }
    let dirs = [];
    try { dirs = fs.readdirSync(base); } catch { return new Map(); }
    const out = new Map();
    for (const d of dirs) {
      const db = path.join(base, d, "state.vscdb");
      let mtime = 0;
      for (const f of [db, `${db}-wal`]) { try { mtime = Math.max(mtime, fs.statSync(f).mtimeMs); } catch {} }
      if (!mtime) continue;
      let c = this.vsCache.get(db);
      if (!c || c.mtime !== mtime) {
        let entries = [];
        try {
          const raw = execFileSync("sqlite3", ["-readonly", db, "select value from ItemTable where key='agentSessions.model.cache'"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
          if (raw.trim()) entries = JSON.parse(raw).filter((e) => e.providerType === "agent-host-copilotcli");
        } catch {}
        c = { mtime, entries };
        this.vsCache.set(db, c);
      }
      for (const e of c.entries) {
        const ahp = /agent-host-copilotcli:\/([0-9a-f-]{36})/.exec(String(e.resource || ""))?.[1];
        if (!ahp) continue;
        const t = e.timing?.lastRequestStarted || e.timing?.created || 0;
        const prev = out.get(ahp);
        const threads = (e.children || []).filter((c) => !c.archived && c.label).map((c) => clip(c.label));
        if (!prev || t >= prev.t) out.set(ahp, { label: e.label ? clip(e.label) : prev?.label, archived: !!e.archived, t, threads });
      }
    }
    return out;
  }

  /** Scan all stores for new data. Returns true if anything changed. */
  scan(now = Date.now()) {
    const since = now - this.days * DAY;
    let changed = false;
    // Codex
    for (const f of recentFiles(path.join(this.home, ".codex/sessions"), /^rollout-.*\.jsonl$/, since)) {
      // rollout-<time>-<thread id>[_<other id>].jsonl: the first id after the timestamp is the thread.
      const id = /rollout-[\dT:-]+?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(path.basename(f))?.[1] || path.basename(f);
      const s = this.get("codex", id);
      s.transcript = f;
      changed = this.tail.read(f, (o) => codexLine(s, o)) || changed;
    }
    // Codex thread names (what the Codex app shows); the last entry per thread wins.
    this.codexNames ||= new Map();
    const idxFile = path.join(this.home, ".codex/session_index.jsonl");
    changed = this.tail.read(idxFile, (o) => { if (o.id && o.thread_name) this.codexNames.set(o.id, clip(o.thread_name)); }) || changed;
    for (const [id, name] of this.codexNames) {
      const s = this.sessions.get(`codex:${id}`);
      if (s && s.title !== name) { s.title = name; changed = true; }
    }
    // Claude
    for (const f of recentFiles(path.join(this.home, ".claude/projects"), /\.jsonl$/, since, { maxDepth: 1, exclude: /\/subagents\// })) {
      const s = this.get("claude", path.basename(f, ".jsonl"));
      s.transcript = f;
      changed = this.tail.read(f, (o) => claudeLine(s, o)) || changed;
    }
    // Copilot
    const cdir = path.join(this.home, ".copilot/session-state");
    let dirs = [];
    try { dirs = fs.readdirSync(cdir); } catch {}
    for (const id of dirs) {
      const dir = path.join(cdir, id);
      const ev = path.join(dir, "events.jsonl");
      let st;
      try { st = fs.statSync(ev); } catch { continue; }
      if (st.mtimeMs < since) continue;
      const s = this.get("copilot", id);
      s.transcript = ev;
      const did = this.tail.read(ev, (o) => copilotLine(s, o));
      if (did || !s.metaRead) {
        try {
          const meta = parseFlatYaml(fs.readFileSync(path.join(dir, "workspace.yaml"), "utf8"));
          s.cwd = meta.cwd || s.cwd; s.branch = meta.branch || s.branch; s.client = meta.client_name || "copilot";
          if (meta.name && meta.user_named === "true") { s.title = clip(meta.name); s.titleFixed = true; }
          else if (!s.title && meta.name) s.title = clip(meta.name);
        } catch {}
        s.metaRead = true;
      }
      // Live = a process holds the session; needs-input = an elicitation newer than the last turn start.
      let files = [];
      try { files = fs.readdirSync(dir); } catch {}
      const live = files.some((n) => /^inuse\.\d+\.lock$/.test(n));
      if (live !== s.live) { s.live = live; changed = true; }
      const journal = path.join(dir, "input-request-journal");
      let newest = 0;
      try { for (const r of fs.readdirSync(journal)) for (const f of fs.readdirSync(path.join(journal, r))) newest = Math.max(newest, fs.statSync(path.join(journal, r, f)).mtimeMs); } catch {}
      const inputSince = newest > s.turnStartedAt && newest > s.turnEndedAt ? newest : 0;
      if (inputSince !== s.inputSince) { s.inputSince = inputSince; changed = true; }
      changed = did || changed;
    }
    // Hook events (precise approval/turn signals for Claude and Codex)
    changed = this.tail.read(this.hookLog, (o) => this.hookEvent(o)) || changed;
    // Sessions known only from hooks: read the transcript the hook pointed at (it may be older
    // than the scan window). Codex helper threads (reviewers) fire hooks without a transcript.
    for (const s of this.sessions.values()) {
      if (s.transcript || !s.hookTranscript) continue;
      s.transcript = s.hookTranscript;
      const line = s.provider === "codex" ? codexLine : claudeLine;
      changed = this.tail.read(s.transcript, (o) => line(s, o)) || changed;
    }
    changed = this.readNativeArchive() || changed;
    for (const s of this.sessions.values()) classify(s);
    return changed;
  }

  hookEvent(o) {
    const provider = o.provider === "claude" ? "claude" : o.provider === "codex" ? "codex" : null;
    const id = o.session_id || o.sessionId;
    if (!provider || !id) return;
    const s = this.get(provider, id);
    const t = ts(o.ts);
    s.lastActivity = Math.max(s.lastActivity, t);
    if (o.cwd && !s.cwd) s.cwd = o.cwd;
    if (o.transcript_path && fs.existsSync(o.transcript_path)) s.hookTranscript = o.transcript_path;
    switch (o.event) {
      case "Notification": if (o.notification_type === "permission_prompt") s.approvalSince = t; break;
      case "PermissionRequest": s.approvalSince = t; break;
      case "UserPromptSubmit": s.turnStartedAt = Math.max(s.turnStartedAt, t); s.approvalSince = 0; s.inputSince = 0; break;
      case "PostToolUse": s.approvalSince = 0; break;
      case "Stop": s.turnEndedAt = Math.max(s.turnEndedAt, t); s.approvalSince = 0; break;
      case "SessionEnd": s.live = false; s.approvalSince = 0; break;
      case "SessionStart": s.live = true; break;
    }
  }

  list() {
    return [...this.sessions.values()].filter((s) => !s.hidden && s.lastActivity && (s.title || s.turnStartedAt || s.provider !== "claude"));
  }

  /** How many sessions are filtered out, by reason (helper threads, test runs). */
  hiddenCounts() {
    const c = { helper: 0, test: 0 };
    for (const s of this.sessions.values()) if (s.hidden && s.lastActivity && c[s.hiddenReason] !== undefined) c[s.hiddenReason]++;
    return c;
  }
}

// ------------------------------------------------------------------ filtering

const TEMP_DIRS = /^(\/private)?\/tmp\/|^\/var\/folders\/|^\/private\/var\/folders\//;
const TEST_CLIENTS = /^(codex_exec|agentic-spike|agentic-work-selftest)/;
/** Hide what isn't work: helper/subagent threads and one-off test runs. */
export function classify(s) {
  if (s.hiddenReason === "helper") { s.hidden = true; return; } // set from the transcript (subagent source)
  if (!s.transcript) { s.hidden = true; s.hiddenReason = "helper"; return; } // hook-only: reviewer helpers
  if (TEMP_DIRS.test(s.cwd || "") || TEST_CLIENTS.test(s.client || "")) { s.hidden = true; s.hiddenReason = "test"; return; }
  s.hidden = false; s.hiddenReason = null;
}

// ------------------------------------------------------------------ status

/**
 * Derive a session's status. `ack` = when Johan last acknowledged it (ms);
 * `since` = attention baseline (ms, e.g. first run) so old turns don't flood the queue.
 */
export function deriveStatus(s, { ack = 0, since = 0, now = Date.now() } = {}) {
  const recent = now - s.lastActivity < 12 * 3600000 || s.live === true;
  if (recent && approvalPending(s, now)) return "needs-approval";
  // An open question waits on Johan even while the agent keeps working; acknowledging it dismisses it.
  if (recent && s.questions?.size && Math.max(...s.questions.values()) > ack) return "needs-input";
  if (recent && s.inputSince && !(s.turnStartedAt > s.inputSince)) return "needs-input";
  if (s.turnStartedAt > s.turnEndedAt) return now - s.lastActivity < 30 * 60000 ? "running" : "idle";
  // A finished turn that ends with a question waits on Johan; any other finished turn is just unread.
  if (s.turnEndedAt && s.turnEndedAt > Math.max(ack, since)) return s.asks ? "needs-input" : "unread";
  if (s.live === false) return "offline";
  return "idle";
}

/**
 * A permission request only counts once it has waited APPROVAL_GRACE_MS with nothing happening
 * after it. Codex fires PermissionRequest for every command, including the ones its automatic
 * review approves a second later; a request that really waits on Johan leaves the session quiet.
 */
export const APPROVAL_GRACE_MS = 6000;
export function approvalPending(s, now = Date.now()) {
  if (!s.approvalSince || s.approvalSince < s.turnStartedAt - 1000 || s.turnEndedAt > s.approvalSince) return false;
  return now - s.approvalSince >= APPROVAL_GRACE_MS && s.lastActivity <= s.approvalSince + 500;
}

// Only what is stopped waiting on Johan: a pending permission or a question (tool or plain text).
export const ATTENTION = new Set(["needs-approval", "needs-input"]);

export function jiraKeys(s) {
  const keys = new Set();
  // Case-sensitive on purpose: Jira keys are uppercase; lowercase paths like /tmp/claude-502 are not keys.
  for (const v of [s.branch, s.cwd, s.title]) for (const k of String(v || "").match(JIRA_RE) || []) keys.add(k);
  return [...keys];
}

/** Public, serializable view of a session. */
export function publicSession(s, status) {
  return {
    provider: s.provider, id: s.id, client: s.client, title: s.title || "(untitled)", cwd: s.cwd, branch: s.branch,
    transcript: s.transcript, status, live: s.live, lastActivity: s.lastActivity, turnEndedAt: s.turnEndedAt,
    lastMessage: s.lastMessage, jira: jiraKeys(s), aliases: s.aliases || [],
  };
}
