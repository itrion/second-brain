// Agentic Work — VS Code client for the work service.
// Thin by design: all state lives in the service; this file renders views, maps keys to
// service calls, keeps the service informed about open buffers, and applies its edits.
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { render, sameRef, parentIndex, nextHeading, subKey, MORE_DONE, SUBTASKS, HELP, SECTION_ORDER, DEFAULT_SORT_BY_STATE, STATUS_WORD, STATUS_LABEL, ATTN } = require("./outline");
const board = require("./board");

const SCHEME = "agentic-work";
// Dev instance (test/dev-vscode.sh): reloads itself when the extension changes and dumps the
// rendered outline to $AGENTIC_WORK_DEV/outline.txt so changes can be checked from outside.
const DEV = process.env.AGENTIC_WORK_DEV || null;
const OUTLINE_URI = vscode.Uri.parse(`${SCHEME}:/Agentic Work.agentic-outline`);
const SERVICE_DIR = path.join(__dirname, "..", "service");
const STATE_KEYS = { i: "INBOX", p: "INPROGRESS", f: "FOLLOWING", b: "BLOCKED", l: "LATER", s: "SOME_DAY", d: "DONE", w: "WONT" };
const REASON_STATES = ["BLOCKED", "FOLLOWING", "WONT"];
const CYCLE = ["INBOX", "INPROGRESS", "FOLLOWING", "BLOCKED", "DONE"];
// Subtask keywords (org headings): blank is open. Shift+←/→ cycles SUB_CYCLE; t picks any.
const SUB_KEYS = { o: null, p: "INPROGRESS", f: "FOLLOWING", b: "BLOCKED", d: "DONE", w: "WONT" };
const SUB_CYCLE = [null, "INPROGRESS", "FOLLOWING", "BLOCKED", "DONE"];
// A subtask line in a mission file: legacy checkbox (and [KEYWORD]) or a plain keyword.
const SUB_LINE = /^(\s*)- (?:\[[ xX]\] (?:\[[A-Z_]+\] )?|(?:INPROGRESS|FOLLOWING|BLOCKED|DONE|WONT) )?(.*)$/;
const isSub = (r) => r?.kind === "mission" && typeof r.sub === "number";

let conn, root, snap = { missions: [], inbox: [], sessions: [], attention: [] };
let outlineRefs = [], showDone = false, showOthers = false, showArchived = false, statusItem;
let showRecurring = false;
// Outline view state (per window, not persisted): folding, sort and filter.
const openMissions = new Map(), openSubs = new Map();
const openRecurring = new Map();
let defaultFold = 0, filterBy = null, sortByState = DEFAULT_SORT_BY_STATE;
const attnOpen = new Map();
let showAllAttention = false;
// What the outline shows. Updates that only change words in place apply at once; ones that add
// or remove lines wait for g (or for your own action), so the view never jumps under you.
let shownSnap = null, pendingNew = 0, lastUserAction = 0;
const NAV_COMMANDS = new Set(["prefix", "chord", "headingNext", "headingPrev", "headingParent", "openLinks", "help", "openOutline", "refresh"]);
const agentSaves = new Set(); // uris saved by us right after applying a service edit
const changeEmitter = new vscode.EventEmitter();
const out = vscode.window.createOutputChannel("Agentic Work");

// ------------------------------------------------------------------ root & connection
function resolveRoot() {
  const env = process.env.AGENTIC_WORK_ROOT;
  const cfg = vscode.workspace.getConfiguration("agenticWork").get("root");
  const r = env || cfg || installedRoot();
  return r ? path.resolve(r.replace(/^~(?=\/|$)/, os.homedir())) : null;
}
// The root install.sh saved (shared with the aw CLI), so VS Code doesn't have to ask.
function installedRoot() {
  try { return fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "agentic-work", "root"), "utf8").trim() || null; } catch { return null; }
}

async function ensureRoot() {
  root = resolveRoot();
  if (!root) {
    const pick = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: "Use as work root", title: "Agentic Work: choose the folder for inbox.md and missions/" });
    if (!pick?.length) return false;
    root = pick[0].fsPath;
    await vscode.workspace.getConfiguration("agenticWork").update("root", root, vscode.ConfigurationTarget.Global);
  }
  fs.mkdirSync(path.join(root, "missions"), { recursive: true });
  if (!fs.existsSync(path.join(root, "inbox.md"))) fs.writeFileSync(path.join(root, "inbox.md"), "# Inbox\n\n");
  return true;
}

let foldersWatched = false;
async function start(context) {
  if (!(await ensureRoot())) return;
  const client = await import(pathToFileURL(path.join(SERVICE_DIR, "client.mjs")).href);
  const nodePath = vscode.workspace.getConfiguration("agenticWork").get("nodePath") || undefined;
  ({ conn } = await client.connect(root, { role: "editor", actor: "human", nodePath }));
  out.appendLine(`connected to work service for ${root}`);
  conn.onRequest("workspace/applyEdit", applyEdit);
  conn.onNotification("work/changed", (s) => update(s));
  conn.onNotification("window/openSession", openSessionHere);
  reportFolders();
  conn.on("close", () => { conn = undefined; out.appendLine("service connection closed; reconnecting"); keepConnected(context); });
  syncDocuments(context);
  if (!foldersWatched) { foldersWatched = true; context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(reportFolders)); }
  update(await conn.request("work/snapshot", {}));
}

// Connect, and keep retrying with backoff if the service is restarting (a new build, another
// window racing to start it). Errors are logged; only the first failure in a row pops a message.
let connecting = null;
function keepConnected(context, delay = 1000) {
  if (connecting) return connecting;
  connecting = (async () => {
    for (let attempt = 0; ; attempt++) {
      try { await start(context); return; } catch (e) {
        out.appendLine(`connect failed (attempt ${attempt + 1}): ${e?.message || e}`);
        if (attempt === 2) vscode.window.showWarningMessage("Agentic Work: the work service is not reachable yet; still retrying.");
        await new Promise((r) => setTimeout(r, Math.min(delay * 2 ** attempt, 15000)));
      }
    }
  })().finally(() => { connecting = null; });
  return connecting;
}

const report = (e) => { out.appendLine(String(e?.stack || e)); vscode.window.showErrorMessage(`Agentic Work: ${e?.message || e}`); };
const call = async (method, params) => {
  if (!conn) {
    // Mid-reconnect: wait a little for the connection instead of failing the command.
    await Promise.race([connecting || Promise.resolve(), new Promise((r) => setTimeout(r, 5000))]);
    if (!conn) { vscode.window.setStatusBarMessage("Agentic Work: reconnecting to the work service…", 3000); return null; }
  }
  // A change made from this window is the user's own: its redraw must never be held back, even
  // when a prompt (a BLOCKED reason, a pick list) kept the command open for a while.
  const mutates = !/^work\/(snapshot|get|list|find|history)/.test(method);
  if (mutates) lastUserAction = Date.now();
  try { return await conn.request(method, params); } catch (e) { report(e); return null; } finally { if (mutates) lastUserAction = Date.now(); }
};

// ------------------------------------------------------------------ buffers <-> service
const isWorkFile = (doc) => root && doc.uri.scheme === "file" && doc.uri.fsPath.startsWith(root + path.sep) && doc.uri.fsPath.endsWith(".md");

function syncDocuments(context) {
  const open = (doc) => isWorkFile(doc) && conn?.notify("textDocument/didOpen", { textDocument: { uri: doc.uri.toString(), languageId: "markdown", version: doc.version, text: doc.getText() } });
  vscode.workspace.textDocuments.forEach(open);
  if (syncDocuments.done) return; // listeners once; each reconnect only re-announces open buffers
  syncDocuments.done = true;
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(open),
    vscode.workspace.onDidChangeTextDocument((e) => isWorkFile(e.document) && e.contentChanges.length && conn?.notify("textDocument/didChange", {
      textDocument: { uri: e.document.uri.toString(), version: e.document.version }, contentChanges: [{ text: e.document.getText() }],
    })),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!isWorkFile(doc)) return;
      const uri = doc.uri.toString();
      const reason = agentSaves.delete(uri) ? "agent-edit" : "human";
      conn?.notify("textDocument/didSave", { textDocument: { uri }, reason });
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => isWorkFile(doc) && conn?.notify("textDocument/didClose", { textDocument: { uri: doc.uri.toString() } })),
  );
}

// Versioned edit from the service. Save afterwards only if the buffer was clean, so an
// agent's change is persisted without force-saving Johan's half-typed text.
async function applyEdit({ edit }) {
  let saved = true;
  for (const dc of edit.documentChanges || []) {
    const uri = vscode.Uri.parse(dc.textDocument.uri);
    const doc = await vscode.workspace.openTextDocument(uri);
    if (dc.textDocument.version != null && doc.version !== dc.textDocument.version) return { applied: false, failureReason: `stale version ${dc.textDocument.version} != ${doc.version}` };
    const wasDirty = doc.isDirty;
    const we = new vscode.WorkspaceEdit();
    for (const e of dc.edits) we.replace(uri, new vscode.Range(e.range.start.line, e.range.start.character, e.range.end.line, e.range.end.character), e.newText);
    if (!(await vscode.workspace.applyEdit(we))) return { applied: false, failureReason: "rejected by editor" };
    if (wasDirty) { saved = false; continue; }
    agentSaves.add(uri.toString());
    const ok = await doc.save();
    if (!ok) agentSaves.delete(uri.toString());
    saved = saved && ok;
  }
  return { applied: true, saved };
}

// ------------------------------------------------------------------ views
const outlineOpts = (extra = {}) => ({ showDone, open: openMissions, subOpen: openSubs, defaultFold, showOthers, showArchived, showRecurring, openRecurring, filter: filterBy, attnOpen, showAllAttention, pending: pendingNew, sortByState, ...extra });
// Session lines (NEEDS YOU, other sessions, a mission's sessions) come and go on their own; those
// are the only changes held back while you are in the outline. Work changes (missions, inbox,
// subtasks, states, order), from you, an agent or another editor, always redraw at once.
const SESSION_KINDS = new Set(["session", "attn-group", "needs", "recurring-run", "recurring-review"]);
const workShape = (s) => render(s, outlineOpts({ pending: 0 })).refs.filter((r) => r && !SESSION_KINDS.has(r.kind)).map((r) => `${r.kind}:${r.id ?? r.key ?? r.which ?? ""}:${r.subText ?? ""}`).join("|");
const shape = (s) => render(s, outlineOpts({ pending: 0 })).refs.map((r) => (r ? `${r.kind}:${r.id ?? r.key ?? r.which ?? ""}:${r.subText ?? ""}:${r.group ?? ""}:${r.parentSub ?? ""}` : "-")).join("|");
function applyPending() {
  if (!shownSnap || shownSnap === snap) return false;
  shownSnap = snap;
  pendingNew = 0;
  return true;
}
function update(next) {
  if (!next) return; // no connection (reconnecting): keep the last snapshot
  snap = next;
  const focused = vscode.window.activeTextEditor?.document.uri.toString() === OUTLINE_URI.toString();
  if (focused && shownSnap && Date.now() - lastUserAction > 3000 && shape(shownSnap) !== shape(next) && workShape(shownSnap) === workShape(next)) {
    const shownIds = new Set(shownSnap.attention.map((a) => a.id));
    pendingNew = next.attention.filter((a) => !shownIds.has(a.id)).length || -1;
  } else {
    shownSnap = next;
    pendingNew = 0;
  }
  changeEmitter.fire(OUTLINE_URI);
  board.update(snap);
  const n = snap.attention.length + (snap.recurring || []).filter((r) => r.review).length;
  statusItem.text = n ? `$(bell-dot) ${n}` : "$(checklist)";
  statusItem.tooltip = n ? `${n} item(s) need your attention` : "Agentic Work";
  statusItem.backgroundColor = n ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
  // No pop-ups: the status bar count and NEEDS YOU are the attention signal.
}

class OutlineProvider {
  constructor() { this.onDidChange = changeEmitter.event; }
  provideTextDocumentContent(uri) {
    if (uri.path.startsWith("/session/")) return sessionDetail(uri.path.split("/")[3]);
    if (uri.path === "/help.md") return HELP;
    const r = render(shownSnap || snap, outlineOpts());
    outlineRefs = r.refs;
    if (DEV) try { fs.writeFileSync(path.join(DEV, "outline.txt"), r.text); } catch {}
    return r.text;
  }
}

async function openOutline() {
  const doc = await vscode.workspace.openTextDocument(OUTLINE_URI);
  await vscode.languages.setTextDocumentLanguage(doc, "agentic-outline");
  await vscode.window.showTextDocument(doc, { preview: false });
}

// Status words and "N need(s) you" coloured with theme colours; everything else stays plain.
const WORD_COLORS = {
  "needs-approval": "errorForeground", "needs-input": "editorWarning.foreground", unread: "textLink.foreground",
  running: "descriptionForeground", idle: "disabledForeground", offline: "disabledForeground", unknown: "disabledForeground",
};
const wordTypes = Object.fromEntries(Object.entries(WORD_COLORS).map(([st, c]) => [st, vscode.window.createTextEditorDecorationType({
  color: new vscode.ThemeColor(c), ...(ATTN.includes(st) ? { fontWeight: "bold" } : {}),
})]));
const needType = vscode.window.createTextEditorDecorationType({ color: new vscode.ThemeColor("editorWarning.foreground") });
// State keywords at the start of mission, inbox and subtask rows: attention colours.
const KEYWORD_COLORS = { BLOCKED: "errorForeground", FOLLOWING: "editorWarning.foreground", INPROGRESS: "textLink.foreground", INBOX: "descriptionForeground", LATER: "descriptionForeground", SOME_DAY: "descriptionForeground", DONE: "disabledForeground", WONT: "disabledForeground" };
const keywordTypes = Object.fromEntries(Object.entries(KEYWORD_COLORS).map(([k, c]) => [k, vscode.window.createTextEditorDecorationType({ color: new vscode.ThemeColor(c), ...(k === "BLOCKED" ? { fontWeight: "bold" } : {}) })]));
const KEYWORD_RE = /^(\s*[▸▾\- ] )(BLOCKED|FOLLOWING|INPROGRESS|INBOX|LATER|SOME_DAY|DONE|WONT)\b/;
// The unread dot uses the accent (link) colour, like the unread marker in chat apps.
const unreadType = vscode.window.createTextEditorDecorationType({ color: new vscode.ThemeColor("textLink.foreground") });
const blockedType = vscode.window.createTextEditorDecorationType({ color: new vscode.ThemeColor("descriptionForeground"), fontStyle: "italic" });
const dimType = vscode.window.createTextEditorDecorationType({ color: new vscode.ThemeColor("disabledForeground") });
// Links: "↗ N" marker at the end of a line; the hover card and Ctrl+C o list them with real icons.
const linkMarkType = vscode.window.createTextEditorDecorationType({ color: new vscode.ThemeColor("textLink.foreground"), textDecoration: "underline dotted" });
// Experiment (agenticWork.iconFont): draw link icons inside the text buffer with VS Code's own
// icon font. The editor can't put codicons in text, but a decoration's CSS can switch font-family
// to "codicon", which the workbench already loads. Unofficial: a VS Code update could break it.
const ICON_CHAR = { pr: "\uEA64", jira: "\uEB0C", issue: "\uEB0C", teams: "\uEAC7", note: "\uEB26", github: "\uEA84", web: "\uEB15" };
const iconFontType = vscode.window.createTextEditorDecorationType({
  after: { color: new vscode.ThemeColor("textLink.foreground"), textDecoration: "none; font-family: codicon; font-size: 14px; vertical-align: middle; letter-spacing: 0.4ch" },
});
// One icon per kind; a link we can't place gets the plain chain.
const LINK_ICON = { pr: "git-pull-request", issue: "issue-opened", jira: "issues", teams: "comment-discussion", note: "note", github: "github", web: "link" };
function resolveLink(l, missionId) {
  const x = resolveKind(l, missionId);
  // A labelled link ("[PR: export fix](url)") shows its label; what it is moves to the detail.
  return l.label && l.kind !== "note" ? { ...x, label: l.label, detail: [x.label, x.detail].filter(Boolean).join(" · ") } : x;
}
function resolveKind(l, missionId) {
  const short = (repo) => (repo || "").split("/").pop();
  switch (l.kind) {
    case "pr": return { icon: LINK_ICON.pr, label: `PR ${l.number}`, detail: short(l.repo), url: l.url };
    case "issue": return { icon: LINK_ICON.issue, label: `Issue ${l.number}`, detail: short(l.repo), url: l.url };
    case "jira": {
      const base = vscode.workspace.getConfiguration("agenticWork").get("jiraUrl");
      return { icon: LINK_ICON.jira, label: l.key, detail: "Jira", url: l.url || (base ? base.replace(/\/?$/, "/") + l.key : null) };
    }
    case "teams": return { icon: LINK_ICON.teams, label: "Teams message", detail: "", url: l.url };
    case "github": return { icon: LINK_ICON.github, label: l.path ? l.path.replace(/^(actions\/runs\/\d+).*/, "$1").slice(0, 50) : short(l.repo), detail: l.path ? short(l.repo) : "GitHub", url: l.url };
    case "note": return { icon: LINK_ICON.note, label: l.label || l.path, detail: "note", file: missionId && !/^\//.test(l.path) ? path.join(root, "missions", missionId, l.path) : l.path };
    default: return { icon: LINK_ICON.web, label: l.label || l.host || l.url, detail: "", url: l.url };
  }
}
const linksOf = (r) => (r?.links || []).map((l) => resolveLink(l, r.kind === "mission" ? r.id : null));
async function openResolved(x) {
  if (x.file) return vscode.window.showTextDocument(vscode.Uri.file(x.file));
  if (x.url) return vscode.env.openExternal(vscode.Uri.parse(x.url));
  vscode.window.showWarningMessage(x.icon === LINK_ICON.jira ? "Set agenticWork.jiraUrl to open Jira keys (for example https://your-jira/browse/)." : "This link has no target.");
}
// Links on a line of a mission file (for Ctrl+C o there).
function linksInLine(text) {
  const out = [];
  for (const m of text.matchAll(/https?:\/\/[^\s)\]>"'`]+/g)) {
    const url = m[0].replace(/[.,;:]+$/, "");
    const pr = /github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)/.exec(url);
    out.push(pr ? { icon: LINK_ICON.pr, label: `PR ${pr[2]}`, detail: pr[1], url } : /teams\.microsoft\.com/.test(url) ? { icon: LINK_ICON.teams, label: "Teams message", detail: "", url } : { icon: LINK_ICON.web, label: url.replace(/^https?:\/\//, "").slice(0, 60), detail: "", url });
  }
  return out;
}
const WORD_STATUS = Object.fromEntries(Object.entries(STATUS_WORD).map(([k, v]) => [v, k]));
function decorateOutline() {
  for (const ed of vscode.window.visibleTextEditors) {
    if (ed.document.uri.toString() !== OUTLINE_URI.toString()) continue;
    const ranges = Object.fromEntries(Object.keys(wordTypes).map((k) => [k, []]));
    const needs = [], dims = [], marks = [], dots = [], blocked = [], icons = [];
    const kws = Object.fromEntries(Object.keys(keywordTypes).map((k) => [k, []]));
    outlineRefs.forEach((r, line) => {
      if (!r || line >= ed.document.lineCount) return;
      const text = ed.document.lineAt(line).text;
      if (r.linkCol !== undefined) {
        marks.push(new vscode.Range(line, r.linkCol, line, text.length));
        const kinds = [...new Set((r.links || []).map((l) => (l.kind === "web" && /teams\.microsoft/.test(l.url || "") ? "teams" : l.kind)))];
        icons.push({ range: new vscode.Range(line, text.length, line, text.length), renderOptions: { after: { contentText: " " + kinds.map((k) => ICON_CHAR[k] || ICON_CHAR.web).join("") } } });
      }
      if ((r.head || r.kind === "inbox" || (typeof r.sub === "number" && !r.subWhy))) {
        const k = KEYWORD_RE.exec(text);
        if (k) kws[k[2]].push(new vscode.Range(line, k[1].length, line, k[1].length + k[2].length));
      }
      if (r.dim) dims.push(new vscode.Range(line, 0, line, text.length));
      if (r.blocked) { blocked.push(new vscode.Range(line, 0, line, text.length)); return; }
      if (r.kind === "attn-group") {
        for (const m of text.matchAll(/(\d+) (approve|answer)\b/g)) {
          const st = WORD_STATUS[m[2]];
          if (st) ranges[st].push({ range: new vscode.Range(line, m.index, line, m.index + m[0].length), hoverMessage: STATUS_LABEL[st] });
        }
      } else if (r.kind === "header" && r.pendingCol !== undefined) {
        const m = /↻[^]*?g to show/.exec(text);
        if (m) needs.push(new vscode.Range(line, m.index, line, m.index + m[0].length));
      } else if (r.kind === "session") {
        const m = /^(\s*)(\S+)/.exec(text);
        const st = m && WORD_STATUS[m[2]];
        if (st) ranges[st].push({ range: new vscode.Range(line, m[1].length, line, m[1].length + m[2].length), hoverMessage: STATUS_LABEL[st] });
      } else if (r.kind === "mission" && r.head) {
        const m = /\d+ needs? you/.exec(text);
        if (m) needs.push(new vscode.Range(line, m.index, line, m.index + m[0].length));
        const d = text.lastIndexOf("●");
        if (d >= 0) dots.push({ range: new vscode.Range(line, d, line, d + 1), hoverMessage: "A session finished a turn you haven't read" });
      }
    });
    for (const [st, t] of Object.entries(wordTypes)) ed.setDecorations(t, ranges[st]);
    for (const [k, t] of Object.entries(keywordTypes)) ed.setDecorations(t, kws[k]);
    ed.setDecorations(needType, needs);
    ed.setDecorations(dimType, dims);
    ed.setDecorations(linkMarkType, marks);
    ed.setDecorations(iconFontType, vscode.workspace.getConfiguration("agenticWork").get("iconFont") ? icons : []);
    ed.setDecorations(unreadType, dots);
    ed.setDecorations(blockedType, blocked);
  }
}

// Keep the cursor on the same item across re-renders. A command that moves an item (Shift+↑/↓,
// a state change) pins it: the first re-render that shows the item on another line puts the
// cursor there, even if another item took its old line, and then the pin ends. Moving the
// cursor (by hand or with a navigation command) drops the pin.
let lastRef = null;
let pinned = null; // { ref, fromLine, until }
const PIN_MS = 4000;
const pinFocus = (ref) => {
  const ed = vscode.window.visibleTextEditors.find((x) => x.document.uri.toString() === OUTLINE_URI.toString());
  pinned = { ref, fromLine: ed ? ed.selection.active.line : -1, until: Date.now() + PIN_MS };
  lastRef = ref;
};
const pinnedRef = () => (pinned && Date.now() < pinned.until ? pinned.ref : null);
function trackCursor(context) {
  context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection((e) => {
    if (e.textEditor.document.uri.toString() !== OUTLINE_URI.toString()) return;
    const byUser = e.kind === vscode.TextEditorSelectionChangeKind.Keyboard || e.kind === vscode.TextEditorSelectionChangeKind.Mouse;
    if (byUser) pinned = null;
    else if (pinnedRef()) return; // a re-render shifted lines under a pinned item: keep the pin
    lastRef = outlineRefs[e.selections[0].active.line] || lastRef;
  }));
  context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(() => decorateOutline()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("agenticWork.iconFont")) decorateOutline(); }));
  changeEmitter.event(() => setTimeout(() => {
    decorateOutline();
    const ed = vscode.window.visibleTextEditors.find((x) => x.document.uri.toString() === OUTLINE_URI.toString());
    const pin = pinnedRef();
    if (pin && ed) {
      const at = outlineRefs.findIndex((r) => sameRef(r, pin));
      if (at < 0 || at === pinned.fromLine) return; // the move hasn't shown up yet
      pinned = null;
      lastRef = pin;
    }
    const want = lastRef;
    if (!ed || !want) return;
    const line = outlineRefs.findIndex((r) => sameRef(r, want));
    if (line >= 0 && line !== ed.selection.active.line) {
      const pos = new vscode.Position(line, 2);
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos));
    }
  }, 30));
}

const outlineEditor = () => vscode.window.visibleTextEditors.find((x) => x.document.uri.toString() === OUTLINE_URI.toString());
function moveTo(line) {
  const ed = outlineEditor();
  if (!ed || line < 0 || line >= ed.document.lineCount) return false;
  const pos = new vscode.Position(line, /^\s*/.exec(ed.document.lineAt(line).text)[0].length);
  ed.selection = new vscode.Selection(pos, pos);
  ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  lastRef = outlineRefs[line] || lastRef;
  pinned = null;
  return true;
}
const rerender = (focus) => { if (focus) lastRef = focus; changeEmitter.fire(OUTLINE_URI); };

function currentRef() {
  const ed = vscode.window.activeTextEditor;
  if (!ed) return null;
  if (ed.document.uri.toString() === OUTLINE_URI.toString()) return outlineRefs[ed.selection.active.line] || null;
  if (ed.document.uri.scheme === SCHEME && ed.document.uri.path.startsWith("/session/")) {
    const [, , provider, id] = ed.document.uri.path.split("/");
    return { kind: "session", provider, id: id.replace(/\.md$/, "") };
  }
  if (isWorkFile(ed.document)) {
    const rel = path.relative(path.join(root, "missions"), ed.document.uri.fsPath).split(path.sep);
    if (rel.length === 2 && !rel[0].startsWith("..")) return { kind: "mission", id: rel[0] };
  }
  return null;
}
const need = (kinds) => {
  const r = currentRef();
  if (!r || !kinds.includes(r.kind)) { vscode.window.setStatusBarMessage(`Agentic Work: put the cursor on a ${kinds.join(" or ")}`, 2500); return null; }
  return r;
};
const target = (r) => (r.kind === "mission" ? { kind: "mission", id: r.id } : { kind: "inbox", key: r.key });
const itemOf = (r) => (r.kind === "mission" ? snap.missions.find((m) => m.id === r.id) : snap.inbox.find((i) => i.key === r.key));

function sessionDetail(idWithExt) {
  const id = idWithExt.replace(/\.md$/, "");
  const s = snap.sessions.find((x) => x.id === id);
  if (!s) return "# Session not found\n";
  const missions = (s.missions || []).map((m) => snap.missions.find((x) => x.id === m)?.title || m);
  return [
    `# ${s.title}`, "",
    `| | |`, `|---|---|`,
    `| Provider | ${s.provider} (${s.client || "?"}) |`,
    `| Status | **${s.status}** |`,
    `| Session id | \`${s.id}\` |`,
    `| Folder | ${s.cwd || ""} |`,
    `| Branch | ${s.branch || ""} |`,
    `| Jira | ${(s.jira || []).join(", ")} |`,
    `| Linked to | ${missions.join(", ") || "—"} |`,
    `| Suggested | ${(s.suggested || []).join(", ") || "—"} |`,
    `| Transcript | ${s.transcript || ""} |`, "",
    "## Last message", "", s.lastMessage || "_none yet_", "",
    "Keys: `a` acknowledge · `l` link · `r` resume in original client",
  ].join("\n");
}

// ------------------------------------------------------------------ commands
const commands = {
  openOutline,
  // g: show what changed (pending updates) and fetch a fresh snapshot.
  refresh: async () => { lastUserAction = Date.now(); const s = await call("work/snapshot", {}); if (s) snap = s; applyPending(); shownSnap = snap; pendingNew = 0; changeEmitter.fire(OUTLINE_URI); },
  help: async () => vscode.commands.executeCommand("markdown.showPreview", vscode.Uri.parse(`${SCHEME}:/help.md`)).then(undefined, async () => vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.parse(`${SCHEME}:/help.md`)))),
  toggleDone: () => toggleSection("done"),

  // TAB opens/closes what is under the cursor. On a line inside a mission (group header or
  // mission-level session) it closes the mission and moves there; on a session under a
  // subtask it closes that subtask. Section lines (DONE / WONT, other sessions, archived) toggle.
  cycleFold() {
    const r = currentRef();
    if (!r) return;
    if (r.kind === "toggle") return toggleSection(r.which);
    if (r.kind === "recurring" || r.routineId) {
      const id = r.routineId || r.id;
      openRecurring.set(id, !openRecurring.get(id));
      const subText = snap.recurring?.find((x) => x.id === id)?.subtask;
      return rerender({ kind: "recurring", id, head: true, subText });
    }
    if (r.kind === "attn-group") { attnOpen.set(r.id, !attnOpen.get(r.id)); return rerender(r); }
    if (r.kind === "session" && r.queue && r.group) { attnOpen.set(r.group, false); return rerender({ kind: "attn-group", id: r.group, head: true }); }
    if (r.kind === "mission" && r.head) {
      const m = snap.missions.find((x) => x.id === r.id);
      if (!m || !(m.subtaskList?.length || m.sessions.length)) return;
      // From the fold state, not from the lines below (they may not be redrawn yet).
      const isOpen = openMissions.has(r.id) ? openMissions.get(r.id) : defaultFold >= 1;
      openMissions.set(r.id, !isOpen);
      return rerender(r);
    }
    // The Subtasks line and the "N earlier done" line: their default comes from the fold level.
    if (r.kind === "mission" && (r.group === SUBTASKS || r.group === MORE_DONE)) {
      const k = subKey(r.id, r.moreDoneOf !== undefined ? `${MORE_DONE}\u0000${r.moreDoneOf}` : r.group);
      openSubs.set(k, !(openSubs.has(k) ? openSubs.get(k) : defaultFold >= (r.group === SUBTASKS ? 2 : 3)));
      return rerender(r);
    }
    if (r.kind === "mission" && r.subText !== undefined) {
      if (!r.subSessions && !r.subKids) return;
      const k = subKey(r.id, r.subText);
      openSubs.set(k, !(openSubs.has(k) ? openSubs.get(k) : defaultFold >= 2));
      return rerender(r);
    }
    if (r.kind === "session" && r.parentSub) {
      openSubs.set(subKey(r.parent, r.parentSub), false);
      return rerender({ kind: "mission", id: r.parent, sub: undefined, subText: r.parentSub });
    }
    const id = r.kind === "mission" ? r.id : r.parent;
    if (id) { openMissions.set(id, false); return rerender({ kind: "mission", id, head: true }); }
    if (r.under) return toggleSection(r.under);
  },
  // Shift+TAB cycles the four levels below.
  cycleFoldAll() { return commands.foldToLevel((defaultFold + 1) % 4 + 1); },
  // Alt+1 missions only / Alt+2 missions open with Sessions, Subtasks folded / Alt+3 Subtasks
  // open (open ones, last 3 done, earlier done folded) / Alt+4 earlier done open too.
  foldToLevel(level) {
    defaultFold = Math.max(0, Math.min(3, (Number(level?.level ?? level) || 1) - 1));
    openMissions.clear();
    openSubs.clear();
    const r = currentRef();
    if (defaultFold === 0 && r && !r.head && (r.parent || r.kind === "mission")) return rerender({ kind: "mission", id: r.parent || r.id, head: true });
    if (defaultFold === 1 && (r?.subText !== undefined || r?.group === MORE_DONE)) return rerender({ kind: "mission", id: r.id, group: SUBTASKS });
    if (defaultFold === 1 && r?.parentSub) return rerender({ kind: "mission", id: r.parent, group: SUBTASKS });
    rerender();
  },

  // Ctrl+C n / p / u: next / previous heading (missions, inbox items, section lines), parent.
  headingNext: () => moveTo(nextHeading(outlineRefs, outlineEditor()?.selection.active.line ?? -1, 1)),
  headingPrev: () => moveTo(nextHeading(outlineRefs, outlineEditor()?.selection.active.line ?? outlineRefs.length, -1)),
  headingParent: () => {
    const ed = outlineEditor();
    if (!ed || !moveTo(parentIndex(outlineRefs, ed.selection.active.line))) vscode.window.setStatusBarMessage("Agentic Work: already at the top level", 2000);
  },

  // Ctrl+C o: pick one of the line's links with ↑ ↓ and Enter (always a menu, even for one link).
  async openLinks(line) {
    let list;
    const ed = vscode.window.activeTextEditor;
    if (typeof line === "number") list = linksOf(outlineRefs[line]);
    else if (ed && isWorkFile(ed.document)) list = linksInLine(ed.document.lineAt(ed.selection.active.line).text);
    else list = linksOf(currentRef());
    if (!list.length) return vscode.window.setStatusBarMessage("Agentic Work: no links on this line", 2500);
    const pick = await vscode.window.showQuickPick(list.map((x) => ({ label: `$(${x.icon}) ${x.label}`, description: x.detail, detail: x.url || x.file || "no target (set agenticWork.jiraUrl)", x })), { placeHolder: "Open link — ↑ ↓ to choose, Enter to open" });
    if (pick) await openResolved(pick.x);
  },

  async filterMenu() {
    const states = SECTION_ORDER;
    const tags = [...new Set([...snap.missions, ...snap.inbox].flatMap((i) => i.tags || []))].sort();
    keyPick(`Filter${filterBy ? ` — now: ${require("./outline").filterLabel(filterBy)}` : ""}`, [
      { key: "n", label: "needs you", run: () => setFilter({ kind: "needs" }) },
      { key: "s", label: "state…", run: () => keyPick("Filter by state", Object.entries(STATE_KEYS).filter(([, st]) => states.includes(st)).map(([key, st]) => ({ key, label: st, run: () => setFilter({ kind: "state", value: st }) }))) },
      { key: "t", label: "tag…", run: async () => { const t = await vscode.window.showQuickPick(tags, { placeHolder: tags.length ? "Tag" : "No tags yet" }); if (t) setFilter({ kind: "tag", value: t }); } },
      { key: "/", label: "text…", run: async () => { const v = await vscode.window.showInputBox({ title: "Filter by text", prompt: "Matches titles, Jira keys, tags, subtasks and session titles" }); if (v?.trim()) setFilter({ kind: "text", value: v.trim() }); } },
      { key: "x", label: "clear filter", run: () => setFilter(null) },
    ]);
  },
  board: () => board.open(snap),

  // Cmd+Z / Ctrl+Z in the outline: undo your latest change to the work items (again: one further
  // back); Shift+Cmd+Z redoes. Agents' later changes to other lines stay.
  async undo(redo = false) {
    const r = await call("work/undo", { redo });
    if (!r) return;
    if (!r.undone) { vscode.window.setStatusBarMessage(`Agentic Work: ${r.reason}`, 3000); return; }
    vscode.window.setStatusBarMessage(`Agentic Work: ${redo ? "redid" : "undid"} ${r.kind}${r.by !== "human" ? ` by ${r.by}` : ""} · ${r.summary}`, 6000);
  },
  redo: () => commands.undo(true),
  // Ctrl+C h: recent changes (the mission under the cursor, else all); pick one to undo it,
  // whoever made it, e.g. a save that dropped a subtask. Redo (Shift+Cmd+Z) brings it back.
  async history() {
    const r = currentRef();
    const mission = r?.kind === "mission" ? r.id : r?.parent || undefined;
    const list = await call("work/history", { mission, limit: 60 });
    if (!list) return;
    if (!list.length) { vscode.window.setStatusBarMessage("Agentic Work: no changes recorded yet", 3000); return; }
    const pick = await vscode.window.showQuickPick(list.map((v) => ({
      label: `${v.kind}${v.undoes ? " (undo)" : ""}`,
      description: `${v.actor} · ${new Date(v.ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}${mission ? "" : ` · ${v.file.replace(/^missions\//, "").replace(/\/mission\.md$/, "")}`}`,
      detail: v.summary, v,
    })), { title: mission ? "Changes to this mission — pick one to undo it" : "Recent changes — pick one to undo it", matchOnDescription: true, matchOnDetail: true });
    if (!pick) return;
    const u = await call("work/undo", { version: pick.v.id });
    if (u?.undone) vscode.window.setStatusBarMessage(`Agentic Work: undid ${u.kind} by ${u.by} · ${u.summary}`, 6000);
  },

  // o: open the mission's first session in its own app (on a session line, that session).
  // The order is yours (Shift+Up/Down), so the top session is the one you sweep to.
  // Clears its dot: opening it is reading it. Approve / answer stay until really answered.
  async openMain() {
    const r = currentRef();
    if (!r) return;
    let target = r.kind === "session" ? r : null;
    if (!target) {
      const id = r.kind === "mission" ? r.id : r.parent;
      const m = snap?.missions.find((x) => x.id === id);
      // On a subtask: its own first session, else the mission's.
      const own = isSub(r) ? m?.sessions.filter((x) => x.subtask === r.subText) : [];
      const s = (own?.length && (own.find((x) => !x.archived) || own[0])) || (m && (m.sessions.find((x) => !x.archived) || m.sessions[0]));
      if (!s) { vscode.window.setStatusBarMessage("Agentic Work: no session linked to this mission yet (l links one)", 3000); return; }
      target = { kind: "session", id: s.id, provider: s.provider };
    }
    await openInApp(target);
    const s = snap?.sessions.find((x) => x.id === target.id);
    if (s?.status === "unread") await call("work/ackSession", { provider: s.provider, id: s.id });
  },
  async open(ref) {
    const r = ref && ref.kind ? ref : currentRef();
    if (!r) return;
    if (r.kind === "toggle") return toggleSection(r.which);
    if (r.kind === "attn-group") return commands.cycleFold();
    if (r.kind === "session" && !(ref && ref.detail)) return openInApp(r);
    if (r.kind === "recurring" && r.mission) return commands.open({ kind: "mission", id: r.mission, subText: r.subText });
    if (r.thread) return openInApp({ provider: "codex", id: r.thread });
    if (r.kind === "recurring-run" && r.url) return vscode.env.openExternal(vscode.Uri.parse(r.url));
    if (r.kind === "recurring") return vscode.window.showTextDocument(vscode.Uri.file(path.join(root, "recurring.md")));
    if (r.kind === "mission") {
      const ed = await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, "missions", r.id, "mission.md")));
      // On a subtask line, land on that subtask in the file.
      if (r.subText !== undefined) {
        const all = ed.document.getText().split("\n");
        const from = all.findIndex((l) => /^##\s+subtasks/i.test(l));
        const line = all.findIndex((l, n) => n > from && SUB_LINE.exec(l)?.[2] === r.subText);
        if (line >= 0) { const pos = new vscode.Position(line, 0); ed.selection = new vscode.Selection(pos, pos); ed.revealRange(new vscode.Range(pos, pos)); }
      }
      return;
    }
    if (r.kind === "inbox") {
      const it = itemOf(r);
      const doc = await vscode.workspace.openTextDocument(path.join(root, "inbox.md"));
      const ed = await vscode.window.showTextDocument(doc);
      const pos = new vscode.Position(it?.line || 0, 2);
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos));
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(`${SCHEME}:/session/${r.provider}/${r.id}.md`));
    await vscode.languages.setTextDocumentLanguage(doc, "markdown");
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
  },

  async capture() {
    const v = await vscode.window.showInputBox({ title: "Capture to inbox", prompt: "Title. Optional ':tag1:tag2:' suffix for tags." });
    if (!v?.trim()) return;
    const m = /^(.*?)(?:\s+(:[\w-]+(?::[\w-]+)*:))?$/.exec(v.trim());
    await call("work/capture", { title: m[1], tags: m[2] ? m[2].split(":").filter(Boolean) : [] });
  },

  async newMission() {
    const title = await vscode.window.showInputBox({ title: "New mission", prompt: "Mission title (Jira key optional)" });
    if (!title?.trim()) return;
    const jira = (title.match(/\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/) || [null])[0];
    const r = await call("work/createMission", { title: title.trim(), jira });
    if (r) vscode.window.showTextDocument(vscode.Uri.file(path.join(root, "missions", r.id, "mission.md")));
  },

  async promote() {
    const r = need(["inbox"]);
    if (r) await call("work/promote", { key: r.key });
  },

  async delete() {
    const r = need(["mission", "inbox"]);
    if (!r) return;
    const item = itemOf(r);
    const what = r.kind === "mission" ? `mission "${item?.title || r.id}"` : `inbox item "${item?.title || ""}"`;
    const detail = r.kind === "mission" ? "The whole mission folder (notes and evidence) moves to .trash/ in the work root, so you can move it back." : "The line is removed from inbox.md.";
    const ok = await vscode.window.showWarningMessage(`Delete ${what}?`, { modal: true, detail }, "Delete");
    if (ok !== "Delete") return;
    if (r.kind === "inbox") return call("work/update", { target: target(r), op: { type: "remove" } });
    const dir = path.join(root, "missions", r.id) + path.sep;
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input?.uri?.scheme === "file" && t.input.uri.fsPath.startsWith(dir));
    if (tabs.length) await vscode.window.tabGroups.close(tabs);
    const res = await call("work/deleteMission", { mission: r.id });
    if (res) vscode.window.setStatusBarMessage(`Agentic Work: moved to ${path.relative(root, res.trash)}`, 4000);
  },

  async setState() {
    const r = need(["mission", "inbox"]);
    if (!r) return;
    if (isSub(r)) {
      const qp = vscode.window.createQuickPick();
      qp.items = Object.entries(SUB_KEYS).map(([k, s]) => ({ label: `${k}  ${s || "open (no keyword)"}`, state: s, description: [s === (r.subState || null) ? "current" : "", REASON_STATES.includes(s) ? "asks why" : ""].filter(Boolean).join(" · ") }));
      qp.placeholder = "Subtask keyword — type the fast key (o p f b d w)";
      const done = (it) => { qp.hide(); if (it && it.state !== (r.subState || null)) commands.applyState(r, it.state); };
      qp.onDidChangeValue((v) => { const k = v.trim().toLowerCase(); if (k in SUB_KEYS) done({ state: SUB_KEYS[k] }); });
      qp.onDidAccept(() => done(qp.selectedItems[0]));
      qp.show();
      return;
    }
    const cur = itemOf(r)?.state;
    const picks = Object.entries(STATE_KEYS).map(([k, s]) => ({ label: `${k}  ${s}`, state: s, description: [s === cur ? "current" : "", REASON_STATES.includes(s) ? "asks why" : ""].filter(Boolean).join(" · ") }));
    const qp = vscode.window.createQuickPick();
    qp.items = picks;
    qp.placeholder = "State — type the fast key (i n p f b l s d w)";
    const done = (state) => { qp.hide(); if (state && state !== cur) commands.applyState(r, state); };
    qp.onDidChangeValue((v) => { const s = STATE_KEYS[v.trim().toLowerCase()]; if (s) done(s); });
    qp.onDidAccept(() => done(qp.selectedItems[0]?.state));
    qp.show();
  },

  async cycleState(dir = 1) {
    const r = need(["mission", "inbox"]);
    if (!r) return;
    if (isSub(r)) {
      const cur = r.subState || null;
      const i = SUB_CYCLE.indexOf(cur);
      return commands.applyState(r, SUB_CYCLE[((i < 0 ? 0 : i) + dir + SUB_CYCLE.length) % SUB_CYCLE.length]);
    }
    const cur = itemOf(r)?.state;
    const list = CYCLE.includes(cur) ? CYCLE : SECTION_ORDER;
    const next = list[(list.indexOf(cur) + dir + list.length) % list.length];
    await commands.applyState(r, next);
  },

  /** Set a state; BLOCKED / FOLLOWING / WONT first ask why (Esc cancels the change). */
  async applyState(r, state) {
    let note;
    if (REASON_STATES.includes(state)) {
      note = await vscode.window.showInputBox({ title: `Move to ${state}`, prompt: `Why ${state}? It is logged as a progress line.`, placeHolder: state === "FOLLOWING" ? "e.g. PR opened, waiting on review" : state === "BLOCKED" ? "e.g. waiting on DNS fix from platform team" : "e.g. superseded by …", ignoreFocusOut: true, validateInput: (v) => (v.trim() ? null : "A reason is required") });
      if (!note?.trim()) return;
    }
    if (isSub(r)) {
      pinFocus({ kind: "mission", id: r.id, sub: r.sub, subText: r.subText, subParent: r.subParent });
      return call("work/update", { target: target(r), op: { type: "setSubtaskState", index: r.sub, state, ...(note ? { note: note.trim() } : {}) } });
    }
    if (r.head || r.kind === "inbox") pinFocus({ kind: r.kind, id: r.id, key: r.key, head: true });
    await call("work/update", { target: target(r), op: { type: "setState", state, ...(note ? { note: note.trim() } : {}) } });
  },
  stateNext: () => commands.cycleState(1),
  statePrev: () => commands.cycleState(-1),

  // Shift+↑ / Shift+↓: move whatever is under the cursor up / down among its siblings, and the
  // cursor goes with it. Missions and inbox items move inside their section (top = most
  // important); a session moves inside its mission or subtask (the first one is what "o" opens);
  // an open subtask moves among the open subtasks.
  async move(dir) {
    const r = need(["mission", "inbox", "session"]);
    if (!r) return;
    if (r.kind === "session") {
      const m = r.parent && snap?.missions.find((x) => x.id === r.parent);
      if (!m) { vscode.window.setStatusBarMessage("Agentic Work: only sessions under a mission can be moved", 2500); return; }
      const known = new Set((m.subtaskList || []).map((t) => t.text));
      const group = r.parentSub ? m.sessions.filter((x) => x.subtask === r.parentSub) : m.sessions.filter((x) => !x.subtask || !known.has(x.subtask));
      const i = group.findIndex((x) => x.id === r.id), other = group[i + dir];
      if (i < 0 || !other) return;
      pinFocus(r);
      return call("work/swapSessions", { mission: m.id, id: r.id, other: other.id });
    }
    if (r.kind === "mission" && typeof r.sub === "number") {
      const m = snap?.missions.find((x) => x.id === r.id);
      const list = m?.subtaskList || [];
      const t = list[r.sub];
      if (!t || t.done) { vscode.window.setStatusBarMessage("Agentic Work: done subtasks keep their order; move an open one", 2500); return; }
      // Among open siblings (same parent); children and links move with it.
      const open = list.filter((x) => x.parent === t.parent && !x.done).map((x) => x.index);
      const k = open.indexOf(r.sub), other = open[k + dir];
      if (other === undefined) return;
      pinFocus(r);
      return call("work/swapSubtasks", { mission: m.id, index: r.sub, other });
    }
    if (r.kind === "mission" && !r.head) return; // a Sessions / Subtasks / why line: nothing to move
    pinFocus({ kind: r.kind, id: r.id, key: r.key, head: true });
    // Sorted by state, a row moves among rows of its own state; otherwise past any open row.
    await call("work/update", { target: target(r), op: { type: "move", dir, ...(sortByState ? { scope: "state" } : {}) } });
  },
  // S (or Ctrl+C s): sort the list by attention (BLOCKED, FOLLOWING, INPROGRESS, INBOX, LATER,
  // SOME_DAY) and back to your own order. Only the view changes; the cursor stays on its row.
  toggleSortByState() {
    sortByState = !sortByState;
    const r = currentRef();
    rerender(r && (r.head || r.kind === "inbox") ? { kind: r.kind, id: r.id, key: r.key, head: true } : r);
    vscode.window.setStatusBarMessage(`Agentic Work: ${sortByState ? "sorted by state" : "your own order"}`, 2000);
  },
  moveUp: () => commands.move(-1),
  moveDown: () => commands.move(1),

  async progress() {
    const r = need(["mission"]);
    if (!r) return;
    const text = await vscode.window.showInputBox({ title: `Progress — ${itemOf(r)?.title}`, prompt: "One line" });
    if (text?.trim()) await call("work/update", { target: target(r), op: { type: "appendProgress", text } });
  },

  // Alt+→ / Alt+←: the subtask (with its children) goes under the one above / up one level.
  async indent(dir) {
    const r = currentRef();
    if (!isSub(r)) return vscode.window.setStatusBarMessage("Agentic Work: put the cursor on a subtask", 2500);
    const m = snap?.missions.find((x) => x.id === r.id);
    const list = m?.subtaskList || [];
    const t = list[r.sub];
    const parent = dir > 0 ? [...list.slice(0, r.sub)].reverse().find((x) => x.parent === t.parent) : list[t.parent];
    if (!parent) return vscode.window.setStatusBarMessage(dir > 0 ? "Agentic Work: no subtask above at this level to go under" : "Agentic Work: already at the top level", 2500);
    // Keep it visible: its new parent opens.
    if (dir > 0) openSubs.set(subKey(r.id, parent.text), true);
    pinFocus({ kind: "mission", id: r.id, subText: r.subText, subParent: dir > 0 ? parent.text : list[parent.parent]?.text });
    return call("work/update", { target: target(r), op: { type: "indentSubtask", index: r.sub, dir } });
  },
  indentIn: () => commands.indent(1),
  indentOut: () => commands.indent(-1),

  // Alt+Enter (org's M-RET): a new subtask after this one at the same level; on a mission, at the end.
  async addSibling() {
    const r = need(["mission"]);
    if (!r) return;
    if (!isSub(r)) return commands.subtask();
    const text = await vscode.window.showInputBox({ title: `New subtask after "${r.subText}"` });
    if (!text?.trim()) return;
    pinFocus({ kind: "mission", id: r.id, subText: text.trim(), subParent: r.subParent });
    await call("work/update", { target: target(r), op: { type: "addSubtask", text, after: r.sub } });
  },

  async subtask() {
    const r = need(["mission"]);
    if (!r) return;
    const text = await vscode.window.showInputBox({ title: `Subtask — ${itemOf(r)?.title}` });
    if (text?.trim()) await call("work/update", { target: target(r), op: { type: "addSubtask", text } });
  },

  // i: session detail (RET opens the session in its own app).
  detail: () => { const r = need(["session"]); if (r) return commands.open({ ...r, detail: true }); },

  async ack() {
    const r = currentRef();
    if (r?.kind === "attn-group") { for (const x of r.sessions) await call("work/ackSession", x); return; }
    if (!need(["session", "mission"])) return;
    if (r.kind === "recurring-review") return call("work/reviewRecurring", { id: r.id, run: r.run });
    if (r.kind === "session") return call("work/ackSession", { provider: r.provider, id: r.id });
    const m = snap.missions.find((x) => x.id === r.id);
    for (const s of m.sessions.filter((x) => ["unread", "needs-input", "needs-approval"].includes(x.status))) await call("work/ackSession", { provider: s.provider, id: s.id });
  },

  async link() {
    const r = need(["session", "mission"]);
    if (!r) return;
    // Subtask line: link a session to this subtask (sessions already on the mission first).
    if (r.kind === "mission" && r.subText !== undefined) {
      const m = snap.missions.find((x) => x.id === r.id);
      const mine = new Set(m.sessions.map((x) => x.id));
      const cands = snap.sessions.filter((x) => !x.archived).sort((a, b) => mine.has(b.id) - mine.has(a.id) || (b.lastActivity || 0) - (a.lastActivity || 0));
      const pick = await vscode.window.showQuickPick(cands.map((x) => ({ label: x.title, description: `${x.provider} · ${x.status}${mine.has(x.id) ? " · on this mission" : ""}`, detail: x.aliases?.length ? x.aliases.join(" · ") : undefined, x })), { placeHolder: `Session for subtask "${r.subText}"`, matchOnDetail: true });
      if (pick) await call("work/linkSession", { mission: r.id, provider: pick.x.provider, id: pick.x.id, subtask: r.subText });
      return;
    }
    // Session already inside a mission: move it to one of its subtasks, or to another mission.
    if (r.kind === "session" && r.parent) {
      const m = snap.missions.find((x) => x.id === r.parent);
      const opts = [{ label: "$(arrow-up) Mission level", subtask: null }, ...(m.subtaskList || []).map((t) => ({ label: t.text, description: t.done ? "done" : "", subtask: t.text })), { label: "$(link) Another mission…", other: true }];
      const pick = await vscode.window.showQuickPick(opts, { placeHolder: "Move this session to…" });
      if (!pick) return;
      if (!pick.other) return call("work/linkSession", { mission: m.id, provider: r.provider, id: r.id, subtask: pick.subtask });
    }
    if (r.kind === "session") {
      const s = snap.sessions.find((x) => x.id === r.id);
      const ms = [...snap.missions].filter((m) => !["DONE", "WONT"].includes(m.state))
        .sort((a, b) => (s.suggested?.includes(b.id) ? 1 : 0) - (s.suggested?.includes(a.id) ? 1 : 0));
      const pick = await vscode.window.showQuickPick(ms.map((m) => ({ label: m.title, description: `${m.state}${s.suggested?.includes(m.id) ? " · suggested" : ""}`, id: m.id })), { placeHolder: `Link "${s.title}" to…` });
      if (pick) await call("work/linkSession", { mission: pick.id, provider: s.provider, id: s.id });
    } else {
      const unlinked = snap.sessions.filter((s) => !s.missions?.includes(r.id)).sort((a, b) => (b.suggested?.includes(r.id) ? 1 : 0) - (a.suggested?.includes(r.id) ? 1 : 0) || (b.lastActivity || 0) - (a.lastActivity || 0));
      const pick = await vscode.window.showQuickPick(unlinked.map((s) => ({ label: s.title, description: `${s.provider} · ${s.status}${s.suggested?.includes(r.id) ? " · suggested" : ""}`, detail: s.aliases?.length ? s.aliases.join(" · ") : undefined, s })), { placeHolder: "Link which session?", matchOnDetail: true });
      if (pick) await call("work/linkSession", { mission: r.id, provider: pick.s.provider, id: pick.s.id });
    }
  },

  toggleOthers: () => toggleSection("others"),
  toggleArchived: () => toggleSection("archived"),

  async archive() {
    const r = need(["session"]);
    if (!r) return;
    const s = snap.sessions.find((x) => x.id === r.id);
    if (s?.archived) return vscode.window.setStatusBarMessage("Agentic Work: already archived (u unarchives)", 2500);
    vscode.window.setStatusBarMessage("Agentic Work: archiving…", 2000);
    const res = await call("work/archiveSession", { provider: r.provider, id: r.id });
    if (!res) return;
    const where = res.inProvider === "done" ? "here and in Codex" : res.inProvider === "unsupported" ? `here (${r.provider} has no archive API)` : `here; Codex archive ${res.inProvider}`;
    vscode.window.setStatusBarMessage(`Agentic Work: archived ${where}`, 4000);
  },

  async unlink() {
    const r = need(["session", "mission"]);
    if (!r) return;
    const arch = r.kind === "session" && snap.sessions.find((x) => x.id === r.id)?.archived;
    if (arch) {
      const res = await call("work/archiveSession", { provider: r.provider, id: r.id, archive: false });
      if (res) vscode.window.setStatusBarMessage(`Agentic Work: unarchived${res.inProvider === "done" ? " here and in Codex" : ""}`, 3000);
      return;
    }
    if (r.kind === "session") {
      const s = snap.sessions.find((x) => x.id === r.id);
      for (const m of s.missions || []) await call("work/unlinkSession", { mission: m, id: s.id });
    } else {
      const m = snap.missions.find((x) => x.id === r.id);
      const pick = await vscode.window.showQuickPick(m.sessions.map((s) => ({ label: s.title, description: s.provider, id: s.id })), { placeHolder: "Unlink which session?" });
      if (pick) await call("work/unlinkSession", { mission: m.id, id: pick.id });
    }
  },

  async resume() {
    const r = need(["session"]);
    if (!r) return;
    const s = snap.sessions.find((x) => x.id === r.id);
    const bundledCodex = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    const cmd = s.provider === "claude" ? `claude --resume ${s.id}`
      : s.provider === "codex" ? `"${fs.existsSync(bundledCodex) ? bundledCodex : "codex"}" resume ${s.id}` : null;
    if (!cmd) {
      await vscode.commands.executeCommand("workbench.action.chat.focusAgentSessionsViewer").then(undefined, () => {});
      return vscode.window.showInformationMessage("Copilot sessions open from the Chat sessions view (direct open by id isn't verified yet).");
    }
    const term = vscode.window.createTerminal({ name: `${s.provider}: ${s.title.slice(0, 30)}`, cwd: s.cwd && fs.existsSync(s.cwd) ? s.cwd : undefined });
    term.show();
    term.sendText(cmd);
  },

  // Mission-file helpers (org-style): toggle the checkbox on the current line.
  toggleCheckbox() {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return;
    if (ed.document.uri.toString() === OUTLINE_URI.toString()) {
      const r = currentRef();
      if (r?.kind === "recurring") {
        if (r.due) return call("work/completeRecurring", { id: r.id, due: r.due });
        return vscode.window.setStatusBarMessage("Agentic Work: no manual occurrence is due on this line", 2500);
      }
      if (r?.sub === undefined) return vscode.window.setStatusBarMessage("Agentic Work: put the cursor on a subtask (TAB shows them)", 2500);
      return call("work/update", { target: { kind: "mission", id: r.id }, op: { type: "checkSubtask", text: r.subText, done: !r.subDone } });
    }
    const line = ed.document.lineAt(ed.selection.active.line);
    const m = /^(\s*- \[)( |x|X)(\])/.exec(line.text);
    if (!m) {
      // Keyword subtask lines (inside "## Subtasks"): toggle DONE.
      let inSubs = false;
      for (let n = line.lineNumber; n >= 0; n--) { const h = /^##\s+(.*)$/.exec(ed.document.lineAt(n).text); if (h) { inSubs = /^subtasks/i.test(h[1].trim()); break; } }
      const k = inSubs && /^(\s*- )((?:INPROGRESS|FOLLOWING|BLOCKED|DONE|WONT) )?/.exec(line.text);
      if (!k) return;
      const start = new vscode.Position(line.lineNumber, k[1].length);
      ed.edit((b) => b.replace(new vscode.Range(start, start.translate(0, (k[2] || "").length)), k[2] === "DONE " ? "" : "DONE "));
      return;
    }
    const pos = new vscode.Position(line.lineNumber, m[1].length);
    ed.edit((b) => b.replace(new vscode.Range(pos, pos.translate(0, 1)), m[2] === " " ? "x" : " "));
  },
};

// Open a session where it lives: Codex and Claude desktop through their deep links. Copilot chats
// are scoped to the workspace they started in, so the service hands the open to the VS Code
// window that has the session's folder; that window comes to the front and opens the chat.
async function openInApp(r) {
  const s = snap.sessions.find((x) => x.id === r.id);
  const provider = s?.provider || r.provider;
  if (provider === "codex") return vscode.env.openExternal(vscode.Uri.parse(`codex://threads/${r.id}`));
  if (provider === "claude") return vscode.env.openExternal(vscode.Uri.parse(`claude://resume?session=${r.id}`));
  const res = await call("work/openSession", { provider, id: r.id });
  if (!res || res.ok) return;
  if (res.reason === "no-window" && res.cwd && fs.existsSync(res.cwd)) {
    const go = await vscode.window.showInformationMessage(`No VS Code window has ${path.basename(res.cwd)} open. Open it, then the chat?`, "Open folder");
    if (go) await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(res.cwd), { forceNewWindow: true });
    return;
  }
  await vscode.commands.executeCommand("workbench.action.chat.focusAgentSessionsViewer").then(undefined, () => {});
  vscode.window.setStatusBarMessage(`Agentic Work: open "${s?.title || r.id}" from the Chat sessions view`, 4000);
}

// Tell the service which folders this window has, so it can route Copilot chats here.
function reportFolders() {
  conn?.notify("work/window", { folders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath) });
}

async function openSessionHere(msg) {
  await vscode.commands.executeCommand("workbench.action.focusWindow").then(undefined, () => {});
  const opened = await vscode.commands.executeCommand("workbench.action.chat.openSessionInEditorGroup", [{ resource: vscode.Uri.parse(msg.resource) }])
    .then(() => true, (e) => { out.appendLine(`open ${msg.resource}: ${e.message}`); return false; });
  if (!opened) await vscode.commands.executeCommand("workbench.action.chat.focusAgentSessionsViewer").then(undefined, () => {});
}

// ------------------------------------------------------------------ sections, menus, Ctrl+C prefix
function toggleSection(which) {
  if (which === "done") showDone = !showDone;
  else if (which === "recurring") showRecurring = !showRecurring;
  else if (which === "others") showOthers = !showOthers;
  else if (which === "archived") showArchived = !showArchived;
  else if (which === "attn") showAllAttention = !showAllAttention;
  rerender({ kind: "toggle", which });
}
function setFilter(f) {
  filterBy = f;
  rerender();
  vscode.window.setStatusBarMessage(f ? `Agentic Work: filter ${require("./outline").filterLabel(f)} (Ctrl+C f x clears)` : "Agentic Work: filter cleared", 3000);
}

// A QuickPick where typing an item's key runs it at once (which-key style).
function keyPick(title, items) {
  const qp = vscode.window.createQuickPick();
  qp.title = title;
  qp.placeholder = "Type a key, or pick with ↑ ↓ and Enter · Esc closes";
  qp.matchOnDescription = false;
  qp.items = items.map((it) => ({ label: `${it.key.padEnd(7)}${it.label}`, description: it.description || "", it }));
  let ran = false;
  const go = (it) => { if (ran || !it) return; ran = true; qp.hide(); Promise.resolve(it.run()).catch(report); };
  qp.onDidChangeValue((v) => { const k = v.slice(-1); const hit = items.find((it) => it.key === k); if (hit) go(hit); });
  qp.onDidAccept(() => go(qp.selectedItems[0]?.it));
  qp.onDidHide(() => {
    qp.dispose();
    // A late hide event must not clear a menu opened after this one.
    if (menuOpen?.qp === qp) { menuOpen = null; vscode.commands.executeCommand("setContext", "agenticWork.menu", false); }
  });
  vscode.commands.executeCommand("setContext", "agenticWork.menu", true);
  qp.show();
  menuOpen = { qp, items };
  return qp;
}

// Ctrl+C is a prefix: a second key within the delay runs at once and no menu shows; after the
// delay a which-key menu lists what the next key does in this context.
let prefixTimer = null, prefixCtx = "other", menuOpen = null;
const ctxOf = (ed) => !ed ? "other" : ed.document.uri.toString() === OUTLINE_URI.toString() ? "outline" : isWorkFile(ed.document) ? "work" : "other";
const ALL = ["outline", "work", "other"];
const MENU = [
  { key: "n", label: "next heading", ctx: ["outline"], run: () => commands.headingNext() },
  { key: "p", label: "previous heading", ctx: ["outline"], run: () => commands.headingPrev() },
  { key: "p", label: "add progress", ctx: ["work"], run: () => commands.progress() },
  { key: "u", label: "parent heading", ctx: ["outline"], run: () => commands.headingParent() },
  { key: "s", label: "add subtask", ctx: ["work"], run: () => commands.subtask() },
  { key: "f", label: "filter…", ctx: ["outline"], run: () => commands.filterMenu() },
  { key: "t", label: "state…", ctx: ["outline", "work"], run: () => commands.setState() },
  { key: "ctrl+c", label: "tick subtask or due routine", ctx: ["outline", "work"], run: () => commands.toggleCheckbox() },
  { key: "ctrl+t", label: "state…", ctx: ["work"], hidden: true, run: () => commands.setState() },
  { key: "o", label: "open link…", ctx: ["outline", "work"], run: () => commands.openLinks() },
  { key: "l", label: "link session", ctx: ["outline"], run: () => commands.link() },
  { key: "d", label: "delete…", ctx: ["outline", "work"], run: () => commands.delete() },
  { key: "h", label: "history / undo…", ctx: ["outline", "work"], run: () => commands.history() },
  { key: "s", label: "sort by state / own order", ctx: ["outline"], run: () => commands.toggleSortByState() },
  { key: "a", label: "outline", ctx: ALL, run: () => openOutline() },
  { key: "c", label: "capture to inbox", ctx: ALL, run: () => commands.capture() },
  { key: "?", label: "all keys", ctx: ALL, run: () => commands.help() },
];
// The "agenticWork.prefix" context key is set asynchronously, so a fast second key can reach
// VS Code before it: then the key's own binding runs (o opens a session) or, in a file, it is
// typed. Both are caught here while the prefix is pending (prefixTimer is set synchronously):
// single-key commands are routed to the chord, and a temporary "type" handler takes typed keys.
const pkgBindings = (() => { try { return require("./package.json").contributes.keybindings; } catch { return []; } })();
const SINGLE_KEY_OF = {};
for (const b of pkgBindings) {
  if (b.command === "agenticWork.chord" || !/^([a-z?]|shift\+[a-z/])$/.test(b.key)) continue;
  const name = b.command.replace(/^agenticWork\./, "");
  SINGLE_KEY_OF[name] = b.key === "shift+/" ? "?" : b.key.startsWith("shift+") ? b.key.slice(6).toUpperCase() : b.key;
}
let typeHook = null;
const prefixPending = () => !!prefixTimer;
function endPrefix() {
  clearTimeout(prefixTimer);
  prefixTimer = null;
  if (typeHook) { const h = typeHook; typeHook = null; h.dispose(); }
  vscode.commands.executeCommand("setContext", "agenticWork.prefix", false);
}
commands.prefix = () => {
  prefixCtx = ctxOf(vscode.window.activeTextEditor);
  vscode.commands.executeCommand("setContext", "agenticWork.prefix", true);
  if (!typeHook) {
    // Another extension (a vim mode) may own "type": then only the routing above applies.
    try {
      typeHook = vscode.commands.registerCommand("type", (args) => {
        const text = args?.text ?? "";
        if (prefixPending() && text.length === 1) return commands.chord(text);
        return vscode.commands.executeCommand("default:type", args);
      });
    } catch { typeHook = null; }
  }
  vscode.window.setStatusBarMessage("C-c-", 1500);
  clearTimeout(prefixTimer);
  const delay = vscode.workspace.getConfiguration("agenticWork").get("whichKeyDelay", 600);
  prefixTimer = setTimeout(() => {
    endPrefix();
    const items = MENU.filter((m) => m.ctx.includes(prefixCtx) && !m.hidden);
    keyPick("C-c", items.map((m) => ({ ...m, key: m.key === "ctrl+c" ? "C-c" : m.key })));
  }, delay);
};
commands.chord = (key) => {
  endPrefix();
  if (menuOpen) menuOpen.qp.hide();
  if (key === "escape") return;
  const hit = MENU.find((m) => m.key === key && m.ctx.includes(prefixCtx));
  if (!hit) return vscode.window.setStatusBarMessage(`C-c ${key} is not defined here`, 2000);
  return hit.run();
};

function devReload(context) {
  let t = null;
  const fire = (f) => {
    if (!/\.(js|json)$/.test(f || "")) return;
    clearTimeout(t);
    t = setTimeout(() => {
      try { fs.writeFileSync(path.join(DEV, "reloads.log"), `${new Date().toISOString()} ${f}\n`, { flag: "a" }); } catch {}
      vscode.commands.executeCommand("workbench.action.reloadWindow");
    }, 400);
  };
  for (const dir of [__dirname, path.join(__dirname, "syntaxes")]) {
    const w = fs.watch(dir, (ev, f) => fire(f));
    context.subscriptions.push({ dispose: () => w.close() });
  }
  // Service code changes are picked up by the build-id check on reconnect; force one.
  const sw = fs.watch(SERVICE_DIR, (ev, f) => /\.mjs$/.test(f || "") && fire(f.replace(/\.mjs$/, ".js")));
  context.subscriptions.push({ dispose: () => sw.close() });
  try { fs.writeFileSync(path.join(DEV, "ready"), new Date().toISOString()); } catch {}
}

// ------------------------------------------------------------------ activate
function activate(context) {
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusItem.command = "agenticWork.openOutline";
  statusItem.text = "$(checklist)";
  statusItem.show();
  context.subscriptions.push(statusItem, out, vscode.workspace.registerTextDocumentContentProvider(SCHEME, new OutlineProvider()));
  for (const [name, fn] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`agenticWork.${name}`, (...a) => {
      // A fast second key after Ctrl+C that reached its own binding: run the chord instead.
      if (prefixPending() && SINGLE_KEY_OF[name] && name !== "prefix" && name !== "chord") return Promise.resolve(commands.chord(SINGLE_KEY_OF[name])).catch(report);
      if (!NAV_COMMANDS.has(name)) { lastUserAction = Date.now(); if (applyPending()) changeEmitter.fire(OUTLINE_URI); }
      return Promise.resolve(commands[name](...a)).catch(report);
    }));
  }
  board.init(context, {
    open: (ref) => commands.open(ref),
    setState: (ref, state) => commands.applyState(ref, state),
    move: (ref, dir) => call("work/update", { target: target(ref), op: { type: "move", dir } }),
  });
  trackCursor(context);
  context.subscriptions.push(
    // Cmd+click on "↗ N" opens the same menu as Ctrl+C o.
    vscode.languages.registerDocumentLinkProvider({ language: "agentic-outline" }, {
      provideDocumentLinks(doc) {
        const links = [];
        outlineRefs.forEach((r, line) => {
          if (r?.linkCol === undefined || line >= doc.lineCount) return;
          const l = new vscode.DocumentLink(new vscode.Range(line, r.linkCol, line, doc.lineAt(line).text.length), vscode.Uri.parse(`command:agenticWork.openLinks?${encodeURIComponent(JSON.stringify([line]))}`));
          l.tooltip = "Open a link";
          links.push(l);
        });
        return links;
      },
    }),
    // Hover over "↗ N": the links with VS Code's own icons, clickable.
    vscode.languages.registerHoverProvider({ language: "agentic-outline" }, {
      provideHover(doc, pos) {
        const r = outlineRefs[pos.line];
        if (r?.linkCol === undefined || pos.character < r.linkCol - 1) return null;
        const md = new vscode.MarkdownString(undefined, true);
        md.isTrusted = true;
        for (const x of linksOf(r)) {
          const target = x.file ? `command:vscode.open?${encodeURIComponent(JSON.stringify([vscode.Uri.file(x.file)]))}` : x.url;
          md.appendMarkdown(`$(${x.icon}) ${target ? `[${x.label}](${target})` : x.label}${x.detail ? ` · ${x.detail}` : ""}  \n`);
        }
        md.appendMarkdown(`\n---\nCtrl+C o to open with the keyboard`);
        return new vscode.Hover(md, new vscode.Range(pos.line, r.linkCol, pos.line, doc.lineAt(pos.line).text.length));
      },
    }),
  );
  // Context key for mission-file keybindings.
  const setCtx = () => vscode.commands.executeCommand("setContext", "agenticWork.inWorkFile", !!vscode.window.activeTextEditor && isWorkFile(vscode.window.activeTextEditor.document));
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(setCtx));
  // A key with no Ctrl+C meaning (typed into a file) cancels the pending prefix.
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((e) => { if (prefixTimer && e.contentChanges.length && e.document.uri.scheme === "file") endPrefix(); }));
  if (DEV) devReload(context);
  keepConnected(context).then(() => {
    setCtx();
    if (vscode.workspace.getConfiguration("agenticWork").get("openOnStartup")) openOutline();
    if (process.env.AGENTIC_WORK_SELFTEST) require("./selftest").run({ vscode, root, commands, call, board, getSnap: () => snap, getRefs: () => outlineRefs, OUTLINE_URI, serviceDir: SERVICE_DIR, getMenu: () => menuOpen }).catch(report);
  }).catch(report);
}

module.exports = { activate, deactivate() { try { conn?.close(); } catch {} } };
