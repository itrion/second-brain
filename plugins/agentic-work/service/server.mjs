// Work service: one long-running process per work root, listening on a Unix socket.
// Every client (VS Code windows, Emacs via the stdio bridge, the MCP bridge for agents)
// speaks LSP-framed JSON-RPC to it.
// Usage: node server.mjs --root <workRoot> [--home <dir>]
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Connection } from "./rpc.mjs";
import { WorkStore } from "./store.mjs";
import { SessionIndex, APPROVAL_GRACE_MS, copilotAgentHostId } from "./sessions.mjs";
import { servicePaths, buildId } from "./client.mjs";
import { createRequire } from "node:module";

// The outline text is rendered by the same module the VS Code extension uses, so every
// client (Emacs through the stdio bridge) shows exactly the same lines.
const outline = createRequire(import.meta.url)("../extension/outline.js");
const asMap = (o) => new Map(Object.entries(o || {}));

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const ROOT = path.resolve(arg("--root"));
const HOME = arg("--home", process.env.HOME);
const POLL_MS = Number(arg("--poll", 3000));
const { dir, socket } = servicePaths(ROOT, HOME);
const BUILD = buildId();
const say = (...a) => console.log(new Date().toISOString(), ...a);

// Refuse to start twice for the same root.
const existing = await new Promise((resolve) => {
  const s = net.connect(socket);
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});
if (existing) { say("already running", socket); process.exit(0); }

// The first full session scan can take seconds (hundreds of transcripts). It runs after the
// socket is listening, so other clients find this service instead of starting their own.
const sessions = new SessionIndex({ home: HOME });
const store = new WorkStore({ root: ROOT, stateDir: dir, sessions });
store.watch();
// Missions are ordered by hand; give any mission without an `order` one (first run keeps the old order).
store.seedOrder("service").catch((e) => console.error("seedOrder", e.message));
const conns = new Set();

// VS Code windows report their workspace folders, so a Copilot session (scoped to the workspace
// it was started in) opens in the window that has its folder, not the one that asked.
const pendingOpens = []; // { cwd, msg, until } for a folder no window has open yet
const contains = (folder, cwd) => cwd === folder || cwd.startsWith(folder.endsWith("/") ? folder : folder + "/");
function windowFor(cwd) {
  let best = null, bestLen = -1;
  for (const c of conns) for (const f of c.folders || []) {
    if (contains(f, cwd) && f.length > bestLen) { best = c; bestLen = f.length; }
  }
  return best;
}
function openSessionMsg(p) {
  const r = sessions.resolve(p.provider, p.id);
  const s = r && sessions.sessions.get(`${r.provider}:${r.id}`);
  if (!s) throw new Error(`no session ${p.id} in the local index`);
  const ahp = s.provider === "copilot" ? copilotAgentHostId(s.id) : null;
  return { cwd: s.cwd || "", msg: { provider: s.provider, id: s.id, title: s.title, resource: ahp ? `agent-host-copilotcli:/${ahp}` : null } };
}

let lastJson = "";
let broadcastTimer;
function broadcast(force = false) {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => {
    const snap = store.snapshot();
    const json = JSON.stringify({ ...snap, generatedAt: null });
    if (!force && json === lastJson) return;
    lastJson = json;
    for (const c of conns) c.notify("work/changed", snap);
  }, 60);
}
store.on("changed", () => broadcast());

setInterval(() => {
  try {
    if (!sessions.scan()) return;
    store.recordNativeArchives();
    broadcast();
    // A fresh permission request becomes "approve" only after the grace period; re-check then.
    setTimeout(() => broadcast(), APPROVAL_GRACE_MS + 200).unref();
  } catch (e) { say("scan error", e.message); }
}, POLL_MS).unref();
setInterval(() => broadcast(), 30000).unref(); // time-based transitions (running -> idle)

const server = net.createServer((sock) => {
  const conn = new Connection(sock);
  conns.add(conn);
  let actor = "human";
  conn.on("close", () => conns.delete(conn));
  conn.on("error", (e) => say("conn error", e.message));
  conn.onRequest("initialize", ({ initializationOptions: o = {} } = {}) => {
    actor = o.actor || (o.role === "agent" ? "agent" : "human");
    if (o.role === "editor") store.attachEditor(conn);
    return {
      capabilities: { textDocumentSync: 1 },
      serverInfo: { name: "agentic-work", buildId: BUILD, root: ROOT },
    };
  });
  conn.onNotification("initialized", () => {});
  conn.onRequest("shutdown", () => null);
  conn.onNotification("exit", () => {});
  conn.onRequest("work/shutdown", () => { setTimeout(() => process.exit(0), 50); return { ok: true }; });
  conn.onRequest("work/snapshot", () => store.snapshot());
  // Fold state lives in the client; it sends it with each request and gets { text, refs } back.
  conn.onRequest("work/outline", (p = {}) => outline.render(store.snapshot(), {
    open: asMap(p.open), subOpen: asMap(p.subOpen), attnOpen: asMap(p.attnOpen),
    defaultFold: p.defaultFold || 0, showDone: !!p.showDone, showOthers: !!p.showOthers,
    showArchived: !!p.showArchived, showRecurring: !!p.showRecurring, openRecurring: asMap(p.openRecurring),
    showAllAttention: !!p.showAllAttention, sortByState: !!p.sortByState, filter: p.filter || null,
  }));
  const who = (p) => p?.actor || actor;
  conn.onRequest("work/update", (p) => store.update(p.target, p.op, who(p)));
  conn.onRequest("work/setRecurring", (p) => store.setRecurring(p, who(p)));
  conn.onRequest("work/completeRecurring", (p) => store.completeRecurring(p, who(p)));
  conn.onRequest("work/reviewRecurring", (p) => store.reviewRecurring(p, who(p)));
  conn.onRequest("work/datePrefixFolders", (p) => store.datePrefixFolders(who(p)));
  conn.onRequest("work/addLink", (p) => store.addLink(p.mission, p.url, p.subtask, who(p)));
  conn.onRequest("work/capture", (p) => store.capture(p, who(p)));
  conn.onRequest("work/createMission", (p) => store.createMission(p, who(p)));
  conn.onRequest("work/promote", (p) => store.promote(p.key, who(p)));
  conn.onRequest("work/deleteMission", (p) => store.deleteMission(p.mission, who(p)));
  conn.onRequest("work/undo", (p) => store.undo(who(p), { redo: !!p.redo, version: p.version }));
  conn.onRequest("work/history", (p) => store.history_({ mission: p.mission, limit: p.limit }));
  conn.onRequest("work/writeNote", (p) => store.writeNote(p.mission, p.name, p.content, who(p)));
  conn.onRequest("work/ackSession", (p) => store.ackSession(p.provider, p.id, who(p)));
  conn.onRequest("work/archiveSession", (p) => store.archiveSession(p.provider, p.id, who(p), { archive: p.archive !== false }));
  conn.onNotification("work/window", ({ folders = [] } = {}) => {
    conn.folders = folders.map((f) => path.resolve(f));
    for (let i = pendingOpens.length - 1; i >= 0; i--) {
      const o = pendingOpens[i];
      if (o.until < Date.now()) { pendingOpens.splice(i, 1); continue; }
      if (conn.folders.some((f) => contains(f, o.cwd))) { pendingOpens.splice(i, 1); conn.notify("window/openSession", o.msg); }
    }
  });
  conn.onRequest("work/openSession", (p) => {
    const { cwd, msg } = openSessionMsg(p);
    if (!msg.resource) return { ok: false, reason: "no-resource", cwd };
    const target = cwd && windowFor(cwd);
    if (target) { target.notify("window/openSession", msg); return { ok: true, here: target === conn, cwd }; }
    pendingOpens.push({ cwd, msg, until: Date.now() + 120000 });
    return { ok: false, reason: "no-window", cwd };
  });
  conn.onRequest("work/resolveSession", (p) => store.sessions.resolve(p.provider, p.id));
  conn.onRequest("work/linkSession", (p) => store.linkSession(p.mission, p.provider, p.id, who(p), p.subtask));
  conn.onRequest("work/swapSessions", (p) => store.updateMission(p.mission, { type: "swapSessions", sessionId: p.id, otherId: p.other }, who(p)));
  conn.onRequest("work/swapSubtasks", (p) => store.updateMission(p.mission, { type: "swapSubtasks", index: p.index, otherIndex: p.other }, who(p)));
  conn.onRequest("work/unlinkSession", (p) => store.updateMission(p.mission, { type: "unlinkSession", sessionId: p.id }, who(p)));
  conn.onRequest("work/getMission", (p) => {
    const m = store.findMission(p.mission);
    return { ...store.snapshot().missions.find((x) => x.id === m.dir), text: store.readText(m.file) };
  });
});

// Two editors can start a service at the same moment. Only the one that actually listens owns
// (and may remove) the socket; a loser checks whether a live service answers and bows out.
fs.mkdirSync(dir, { recursive: true });
let owner = false;
const listen = (retry) => server.listen(socket, () => {
  owner = true;
  fs.chmodSync(socket, 0o600);
  say(`listening ${socket} root=${ROOT} build=${BUILD}`);
  if (server.scanned) return;
  server.scanned = true;
  setImmediate(() => {
    try { sessions.scan(); store.recordNativeArchives(); } catch (e) { say("scan error", e.message); }
    broadcast(true);
  });
});
server.on("error", (e) => {
  if (e.code !== "EADDRINUSE" && e.code !== "EEXIST") { say(`server error: ${e.message}`); process.exit(1); }
  const probe = net.connect(socket);
  probe.once("connect", () => { probe.destroy(); say("another service is already listening; exiting"); process.exit(0); });
  probe.once("error", () => {
    if (server.retried) { say("socket still busy; exiting"); process.exit(1); }
    server.retried = true;
    try { fs.unlinkSync(socket); } catch {} // stale socket from a crashed service
    listen();
  });
});
listen();
const release = () => { if (owner) { try { fs.unlinkSync(socket); } catch {} } };
const stop = () => { release(); process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("exit", release);
