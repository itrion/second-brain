// WorkStore: the single writer for work items.
// - A file that is open in an editor is changed through that editor's buffer
//   (versioned `workspace/applyEdit`, retried if the human typed meanwhile). The editor
//   saves only if the buffer was clean; otherwise the human's save persists it.
// - A file that isn't open is written to disk atomically.
// - Every change is appended to <root>/.changes.jsonl with its actor.
import { History, reverse, minimalEdit } from "./history.mjs";
import fs from "node:fs";
import { codexThreadArchive } from "./codex-archive.mjs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  parseMission, parseInbox, missionEdits, inboxEdits, inboxAddEdit, newMissionText, applyEdits,
  offsetToPos, slugify, ACTIVE_STATES,
} from "./core.mjs";
import { deriveStatus, publicSession, ATTENTION } from "./sessions.mjs";
import { CodexSchedules, localDate, manualOccurrence, parseRecurring, recurringEdit, routineDefinition, scheduledOccurrence } from "./recurring.mjs";

const DATED = /^\d{4}-\d{2}-\d{2}-/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RECENT_UNLINKED_MS = 7 * 86400000;

export class WorkStore extends EventEmitter {
  constructor({ root, stateDir, sessions }) {
    super();
    this.root = path.resolve(root);
    this.missionsDir = path.join(this.root, "missions");
    this.inboxFile = path.join(this.root, "inbox.md");
    this.recurringFile = path.join(this.root, "recurring.md");
    this.changesFile = path.join(this.root, ".changes.jsonl");
    this.stateFile = path.join(stateDir, "state.json");
    this.sessions = sessions;
    this.schedules = new CodexSchedules(sessions.home || process.env.HOME);
    this.open = new Map(); // uri -> { text, version, conn }
    this.locks = new Map(); // file -> promise chain
    this.ownWrites = new Map(); // file -> content we just wrote (to ignore our own watcher events)
    this.history = new History(this.root); // every version of every work file, for undo
    this.missions = [];
    this.inbox = [];
    fs.mkdirSync(this.missionsDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    this.state = this.loadState();
    this.load();
  }

  // ---------------------------------------------------------------- state & log
  loadState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, "utf8")); } catch {}
    const s = { attentionSince: Date.now(), acks: {} };
    fs.writeFileSync(this.stateFile, JSON.stringify(s, null, 2));
    return s;
  }
  saveState() { fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2)); }
  log(rec) { fs.appendFileSync(this.changesFile, JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n"); }

  // ---------------------------------------------------------------- reading
  uriOf(file) { return pathToFileURL(file).href; }
  missionFile(id) { return path.join(this.missionsDir, id, "mission.md"); }
  readText(file) {
    const doc = this.open.get(this.uriOf(file));
    if (doc) { this.history.seed(file, doc.text); return doc.text; }
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch {}
    this.history.seed(file, text);
    return text;
  }

  load() {
    let dirs = [];
    try { dirs = fs.readdirSync(this.missionsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
    this.missions = dirs
      .filter((id) => fs.existsSync(this.missionFile(id)))
      .map((id) => ({ ...parseMission(this.readText(this.missionFile(id)), id), dir: id, file: this.missionFile(id) }));
    this.inbox = parseInbox(this.readText(this.inboxFile)).map((i) => ({ ...i, file: this.inboxFile }));
  }

  // Mission folders start with their creation date (2026-12-15-title) so they sort in time on
  // disk; the id without the date still works, so older references keep resolving.
  findMission(id) {
    const m = this.missions.find((x) => x.id === id || x.dir === id) || this.missions.find((x) => x.dir.replace(DATED, "") === id);
    if (!m) throw new Error(`mission not found: ${id}`);
    return m;
  }

  // ---------------------------------------------------------------- editor documents
  attachEditor(conn) {
    conn.onNotification("textDocument/didOpen", ({ textDocument: d }) => {
      if (!this.mine(d.uri)) return;
      this.open.set(d.uri, { text: d.text, version: d.version, conn });
      this.reload();
    });
    conn.onNotification("textDocument/didChange", ({ textDocument: d, contentChanges }) => {
      const doc = this.open.get(d.uri);
      if (!doc) return;
      doc.text = contentChanges.at(-1).text;
      doc.version = d.version;
      this.reload();
    });
    conn.onNotification("textDocument/didClose", ({ textDocument: d }) => {
      if (this.open.get(d.uri)?.conn === conn) this.open.delete(d.uri);
      this.reload();
    });
    conn.onNotification("textDocument/didSave", ({ textDocument: d, reason }) => {
      if (!this.mine(d.uri) || reason === "agent-edit") return; // the edit itself is already logged
      const file = fileURLToPath(d.uri);
      this.log({ actor: "human", kind: "save", target: path.relative(this.root, file) });
      this.observeDisk(file);
    });
    conn.on("close", () => {
      for (const [uri, doc] of this.open) if (doc.conn === conn) this.open.delete(uri);
      this.reload();
    });
  }
  mine(uri) {
    try { const f = fileURLToPath(uri); return f.startsWith(this.root + path.sep) && f.endsWith(".md"); } catch { return false; }
  }

  // ---------------------------------------------------------------- writing
  withLock(file, fn) {
    const prev = this.locks.get(file) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.locks.set(file, next.catch(() => {}));
    return next;
  }

  /** Apply edits computed from the file's current text (buffer if open, else disk). */
  change(file, compute, { actor, kind, target, note, undoes }) {
    const extra = { ...(note ? { note } : {}), ...(undoes ? { undoes } : {}) };
    return this.withLock(file, async () => {
      const uri = this.uriOf(file);
      for (let attempt = 1; attempt <= 6; attempt++) {
        const doc = this.open.get(uri);
        if (doc && !doc.conn.closed) {
          const before = doc.text;
          const edits = compute(before);
          if (!edits.length) return { via: "editor-buffer", applied: true, noop: true };
          const lsp = edits.map((e) => ({ range: { start: offsetToPos(doc.text, e.start), end: offsetToPos(doc.text, e.end) }, newText: e.newText }));
          let res;
          try {
            res = await doc.conn.request("workspace/applyEdit", {
              label: `${actor}: ${kind}`,
              edit: { documentChanges: [{ textDocument: { uri, version: doc.version }, edits: lsp }] },
            }, 15000);
          } catch {
            // Unresponsive editor: stop routing through it and write to disk instead.
            this.open.delete(uri);
            continue;
          }
          if (res?.applied) {
            const v = this.history.record(file, before, applyEdits(before, edits), { actor, kind, ...extra });
            this.log({ actor, kind, target, ...extra, via: "editor-buffer", attempt, saved: !!res.saved, ...(v ? { version: v.id } : {}) });
            this.reload();
            return { via: "editor-buffer", applied: true, saved: !!res.saved };
          }
          if (doc.conn.closed) continue; // editor went away: fall through to disk
          await sleep(120);
          continue;
        }
        let text = "";
        try { text = fs.readFileSync(file, "utf8"); } catch {}
        const edits = compute(text);
        if (!edits.length) return { via: "disk", applied: true, noop: true };
        const next = applyEdits(text, edits);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, next);
        fs.renameSync(tmp, file);
        this.ownWrites.set(file, next);
        const v = this.history.record(file, text, next, { actor, kind, ...extra });
        this.log({ actor, kind, target, ...extra, via: "disk", ...(v ? { version: v.id } : {}) });
        this.reload();
        return { via: "disk", applied: true };
      }
      throw new Error(`could not apply ${kind} to ${target}: the editor kept rejecting stale edits`);
    });
  }

  // Re-parse now (so the next snapshot is current); debounce only the change broadcast.
  reload() {
    this.load();
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => this.emit("changed"), 50);
  }

  watch() {
    try {
      this.watcher = fs.watch(this.root, { recursive: true }, (_e, name) => {
        if (!name || name.startsWith(".changes") || name.startsWith(".trash") || name.startsWith(".history") || name.includes(".tmp-")) return;
        const file = path.join(this.root, name);
        if (this.ownWrites.has(file)) {
          try { if (fs.readFileSync(file, "utf8") === this.ownWrites.get(file)) return; } catch {}
          this.ownWrites.delete(file);
        }
        if (file.endsWith(".md")) this.observeDisk(file);
        this.reload();
      });
    } catch { /* recursive watch unsupported: rely on editor notifications */ }
  }

  // A file changed on disk without going through change(): a save from an editor (human) or another
  // program. Keep it as a version so it can be undone too.
  observeDisk(file) {
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch { return; }
    const human = this.open.has(this.uriOf(file));
    const v = this.history.observe(file, text, { actor: human ? "human" : "external", kind: human ? "save" : "edit" });
    if (v && !human) this.log({ actor: "external", kind: "edit", target: v.file, version: v.id });
  }

  // ---------------------------------------------------------------- undo
  // Undo reverses the actor's latest change that isn't undone yet; pressing it again goes further
  // back. Redo reverses the latest undo, until the actor makes a new change. `version` undoes one
  // specific change, whoever made it (e.g. a save that dropped a line). Undo and redo are changes
  // themselves, so they show in the log and in history.
  history_(opts = {}) {
    const file = opts.mission ? this.findMission(opts.mission).file : null;
    const all = this.history.all(file);
    return all.map(({ before, after, ...v }) => ({ ...v, summary: summarize(before, after) })).reverse().slice(0, opts.limit || 50);
  }

  async undo(actor = "human", { redo = false, version } = {}) {
    const all = this.history.all();
    const undone = new Set(all.filter((v) => v.undoes).map((v) => v.undoes));
    let v;
    if (version) {
      v = all.find((x) => x.id === version || x.id.startsWith(version));
      if (!v) throw new Error(`version not found: ${version}`);
    } else if (redo) {
      const lastNew = [...all].reverse().find((x) => x.actor === actor && x.kind !== "undo" && x.kind !== "redo");
      v = [...all].reverse().find((x) => x.actor === actor && x.kind === "undo" && !undone.has(x.id) && (!lastNew || x.ts >= lastNew.ts));
      if (!v) return { undone: false, reason: "nothing to redo" };
    } else {
      v = [...all].reverse().find((x) => x.actor === actor && x.kind !== "undo" && !undone.has(x.id));
      if (!v) return { undone: false, reason: "nothing to undo" };
    }
    const file = path.join(this.root, v.file);
    let conflict = false;
    await this.change(file, (text) => {
      const r = reverse(text, v.before, v.after);
      if (r.conflict) { conflict = true; return []; }
      return r.text === text ? [] : [minimalEdit(text, r.text)];
    }, { actor, kind: redo ? "redo" : "undo", target: v.file, undoes: v.id });
    if (conflict) throw new Error(`can't ${redo ? "redo" : "undo"} ${v.kind} on ${v.file}: those lines changed again since`);
    return { undone: true, version: v.id, kind: v.kind, by: v.actor, file: v.file, ts: v.ts, summary: summarize(v.before, v.after) };
  }

  // ---------------------------------------------------------------- operations
  async updateMission(id, op, actor) {
    const m = this.findMission(id);
    return this.change(m.file, (text) => missionEdits(text, op, { actor }), { actor, kind: op.type, target: `missions/${m.dir}`, note: typeof op.note === "string" ? op.note.trim() || undefined : undefined });
  }

  async updateInbox(key, op, actor) {
    return this.change(this.inboxFile, (text) => inboxEdits(text, key, op), { actor, kind: op.type, target: "inbox.md", note: typeof op.note === "string" ? op.note.trim() || undefined : undefined });
  }

  async update(target, op, actor = "human") {
    if (target.kind === "mission" && op.type === "move") return this.moveMission(target.id, op.dir, actor, op.scope);
    if (target.kind === "mission") return this.updateMission(target.id, op, actor);
    if (target.kind === "inbox") return this.updateInbox(target.key, op, actor);
    throw new Error(`unknown target kind ${target.kind}`);
  }

  async capture({ title, tags = [], state = "INBOX" }, actor = "human") {
    if (!title?.trim()) throw new Error("title is empty");
    await this.change(this.inboxFile, (text) => [inboxAddEdit(text, { title: title.trim(), tags, state })], { actor, kind: "capture", target: "inbox.md" });
    return { ok: true };
  }

  // Missions sort by `order` inside their state section (lower = higher up). Moving one only
  // rewrites that mission: it takes the midpoint between its new neighbours.
  sortedMissions(state) {
    return this.missions.filter((m) => !state || m.state === state)
      .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || String(a.created || "").localeCompare(String(b.created || "")) || a.dir.localeCompare(b.dir));
  }

  // scope "state": among missions of the same state (the outline sorted by state); otherwise
  // among all open missions, whatever their state (the outline's own order).
  async moveMission(id, dir, actor = "human", scope) {
    await this.seedOrder(actor);
    const m = this.findMission(id);
    const closed = (x) => x.state === "DONE" || x.state === "WONT";
    const list = scope === "state" || closed(m) ? this.sortedMissions(m.state) : this.sortedMissions().filter((x) => !closed(x));
    const i = list.findIndex((x) => x.dir === m.dir);
    const j = i + (dir < 0 ? -1 : 1);
    if (j < 0 || j >= list.length) return { moved: false };
    const n = list[j], beyond = list[j + (dir < 0 ? -1 : 1)];
    const order = beyond ? Math.round(((n.order + beyond.order) / 2) * 1e6) / 1e6 : n.order + (dir < 0 ? -10 : 10);
    await this.updateMission(m.dir, { type: "setOrder", order }, actor);
    return { moved: true, order };
  }

  // Give every mission an `order`. The first time, it keeps the order the outline showed before
  // (old priority A, B, none, C, then creation date); later, missions without one go last.
  async seedOrder(actor = "service") {
    const missing = this.missions.filter((m) => m.order === null);
    if (!missing.length) return { seeded: 0 };
    const rank = { A: 0, B: 1, C: 3 };
    const first = missing.length === this.missions.length;
    const list = first
      ? [...this.missions].sort((a, b) => (rank[a.priority] ?? 2) - (rank[b.priority] ?? 2) || String(a.created || "").localeCompare(String(b.created || "")) || a.dir.localeCompare(b.dir))
      : missing;
    let next = first ? 10 : Math.max(...this.missions.map((m) => m.order ?? 0)) + 10;
    for (const m of list) { await this.updateMission(m.dir, { type: "setOrder", order: next }, actor); next += 10; }
    return { seeded: list.length };
  }

  async createMission({ title, state = "INBOX", tags = [], jira = null, body = "" }, actor = "human") {
    if (!title?.trim()) throw new Error("title is empty");
    const created = localDate();
    const base = `${created}-${slugify(title)}`;
    let id = base, n = 2;
    while (fs.existsSync(path.join(this.missionsDir, id))) id = `${base}-${n++}`;
    const order = Math.max(0, ...this.missions.map((m) => m.order ?? 0)) + 10; // new missions go last
    const text = newMissionText({ id, title: title.trim(), state, order, tags, jira, created, body });
    await this.change(this.missionFile(id), () => [{ start: 0, end: 0, newText: text }], { actor, kind: "createMission", target: `missions/${id}` });
    this.load();
    return { id };
  }

  // One-off: give date-less mission folders their creation date as prefix. Missions open in an
  // editor are skipped (renaming under an open buffer would make a save recreate the old folder).
  async datePrefixFolders(actor = "human") {
    const renamed = [], skipped = [];
    for (const m of [...this.missions]) {
      if (DATED.test(m.dir)) continue;
      if (this.open.has(this.uriOf(m.file))) { skipped.push(m.dir); continue; }
      const created = /^\d{4}-\d{2}-\d{2}$/.test(String(m.created || "")) ? m.created : localDate(fs.statSync(m.file).birthtimeMs);
      let dir = `${created}-${m.dir}`, n = 2;
      while (fs.existsSync(path.join(this.missionsDir, dir))) dir = `${created}-${m.dir}-${n++}`;
      fs.renameSync(path.join(this.missionsDir, m.dir), path.join(this.missionsDir, dir));
      this.log({ actor, kind: "renameMission", target: `missions/${dir}`, from: `missions/${m.dir}` });
      renamed.push({ from: m.dir, to: dir });
    }
    this.load();
    for (const r of renamed) await this.updateMission(r.to, { type: "setId", id: r.to }, actor);
    this.emit("changed");
    return { renamed, skipped };
  }

  async promote(key, actor = "human") {
    const item = this.inbox.find((i) => i.key === key);
    if (!item) throw new Error(`inbox item not found: ${key}`);
    const { id } = await this.createMission({
      title: item.title, state: item.state, tags: item.tags,
      jira: item.jira[0] || null,
    }, actor);
    await this.updateInbox(key, { type: "remove" }, actor);
    return { id };
  }

  // Deleting moves the whole mission folder to <root>/.trash/ so a mistake can be undone by
  // moving it back. Human-only: not exposed to agents (MCP / aw).
  async deleteMission(id, actor = "human") {
    const m = this.findMission(id);
    const dir = path.join(this.missionsDir, m.dir);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const trash = path.join(this.root, ".trash", `${m.dir}-${stamp}`);
    await (this.locks.get(m.file) || Promise.resolve()).catch(() => {});
    fs.mkdirSync(path.dirname(trash), { recursive: true });
    fs.renameSync(dir, trash);
    const prefix = this.uriOf(dir) + "/";
    for (const uri of [...this.open.keys()]) if (uri.startsWith(prefix)) this.open.delete(uri);
    this.log({ actor, kind: "deleteMission", target: `missions/${m.dir}`, trash: path.relative(this.root, trash) });
    this.reload();
    return { trash };
  }

  async writeNote(id, name, content, actor) {
    const m = this.findMission(id);
    const safe = String(name).replace(/[^\w.-]+/g, "-").replace(/^\.+/, "").slice(0, 80) || "note";
    if (safe === "mission.md") throw new Error("use the mission tools to change mission.md");
    const file = path.join(this.missionsDir, m.dir, safe.endsWith(".md") ? safe : `${safe}.md`);
    await this.change(file, (text) => [{ start: 0, end: text.length, newText: content.endsWith("\n") ? content : content + "\n" }], { actor, kind: "writeNote", target: path.relative(this.root, file) });
    return { file };
  }

  setRecurring(input, actor) {
    const mission = input.mission ? this.findMission(input.mission).dir : undefined;
    const subtask = input.subtask ? this.resolveSubtask(mission, input.subtask) : undefined;
    const schedule = input.kind === "scheduled" ? this.schedules.read().schedules.find((s) => s.id === input.id) : null;
    const item = routineDefinition(input, mission, subtask, schedule);
    return this.change(this.recurringFile, (text) => {
      const { routines } = parseRecurring(text);
      const existing = routines.find((r) => r.id === item.id);
      if (existing && existing.kind !== item.kind) throw new Error("this recurring item id already tracks a different kind of work");
      if (existing?.reviewed) item.reviewed = existing.reviewed;
      const next = existing ? routines.map((r) => r.id === item.id ? item : r) : [...routines, item];
      return recurringEdit(text, { routines: next });
    }, { actor, kind: "setRecurring", target: item.id });
  }

  completeRecurring({ id, due, url }, actor) {
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error("use an HTTP or HTTPS link for completion evidence");
    const on = localDate();
    return this.change(this.recurringFile, (text) => {
      const { routines, completions } = parseRecurring(text);
      const item = routines.find((r) => r.id === id && r.kind === "manual");
      if (!item) throw new Error("manual routine not found");
      const occurrence = manualOccurrence(item, completions, on);
      if (completions.some((r) => r.routine === id && r.due === due)) return [];
      if (!occurrence?.due || due !== occurrence.next) throw new Error("the selected occurrence is no longer due");
      return recurringEdit(text, { completions: [...completions, { routine: id, due, on, url }] });
    }, { actor, kind: "completeRecurring", target: id });
  }

  reviewRecurring({ id, run }, actor) {
    if (typeof run !== "string" || !run || /[\r\n]/.test(run)) throw new Error("select a scheduled run to acknowledge");
    return this.change(this.recurringFile, (text) => {
      const { routines } = parseRecurring(text);
      const item = routines.find((r) => r.id === id && r.kind === "scheduled");
      if (!item) throw new Error("scheduled routine not found");
      if (item.reviewed === run) return [];
      const info = scheduledOccurrence(item, this.schedules.read(), this.sessions);
      if (info.review?.id !== run) throw new Error("the selected run no longer needs review");
      return recurringEdit(text, { routines: routines.map((r) => r.id === id ? { ...r, reviewed: run } : r) });
    }, { actor, kind: "reviewRecurring", target: id });
  }

  recurringSnapshot(now) {
    const { routines, completions } = parseRecurring(this.readText(this.recurringFile));
    const schedules = routines.some((r) => r.kind === "scheduled") ? this.schedules.read(now) : null;
    return routines.flatMap((item) => {
      const info = item.kind === "manual"
        ? manualOccurrence(item, completions, localDate(now))
        : item.kind === "scheduled" && scheduledOccurrence(item, schedules, this.sessions);
      return info ? [{ ...item, ...info }] : [];
    });
  }

  async ackSession(provider, id, actor = "human") {
    const linked = this.missions.filter((m) => m.sessions.some((s) => s.id === id));
    for (const m of linked) await this.updateMission(m.dir, { type: "ackSession", sessionId: id }, actor);
    this.state.acks[`${provider}:${id}`] = Date.now();
    this.saveState();
    this.emit("changed");
    return { ok: true, linked: linked.length };
  }

  /** Missions a session is linked to (folder names), for log records. */
  missionsOf(id) { return this.missions.filter((m) => m.sessions.some((e) => e.id === id)).map((m) => m.dir); }

  /** Log sessions archived (or unarchived) in their own app, so reports can count them as finished
   *  work. The first run only records what is already archived, without logging it. */
  recordNativeArchives() {
    const seen = this.state.nativeArchived;
    const first = !seen;
    const next = {};
    let changed = first;
    for (const [key, s] of this.sessions.sessions || []) {
      if (!s.nativeArchived) continue;
      next[key] = seen?.[key] || Date.now();
      if (!first && !seen[key]) {
        this.log({ actor: `${s.provider} app`, kind: "archiveSession", target: key, title: s.title || null, missions: this.missionsOf(s.id), native: true });
        changed = true;
      }
    }
    for (const key of Object.keys(seen || {})) if (!next[key]) {
      const s = this.sessions.sessions?.get(key);
      if (s && !s.nativeArchived) {
        this.log({ actor: `${s.provider} app`, kind: "unarchiveSession", target: key, title: s.title || null, missions: this.missionsOf(s.id), native: true });
        changed = true;
      } else next[key] = seen[key]; // no longer in the index window: keep the record
    }
    if (changed || Object.keys(next).length !== Object.keys(seen || {}).length) { this.state.nativeArchived = next; this.saveState(); }
  }

  // Archive hides a session from the outline (it never returns to NEEDS YOU or suggestions until
  // unarchived). Codex threads are also archived in Codex itself; Claude and Copilot have no API.
  async archiveSession(provider, id, actor = "human", { archive = true, providerArchive = codexThreadArchive } = {}) {
    const key = `${provider}:${id}`;
    this.state.archived ||= {};
    const s = this.sessions.sessions?.get(key);
    if (archive) this.state.archived[key] = { at: Date.now(), provider, id, title: s?.title || this.state.archived[key]?.title || null };
    else delete this.state.archived[key];
    this.saveState();
    let inProvider = "unsupported";
    // The dev/test VS Code reads real sessions; it must never archive real Codex threads.
    if (provider === "codex" && process.env.AGENTIC_WORK_NO_PROVIDER_ARCHIVE) inProvider = "skipped (dev instance)";
    else if (provider === "codex") {
      const r = await providerArchive(id, { archive });
      inProvider = r.ok ? "done" : `failed: ${r.error}`;
    }
    this.log({ actor, kind: archive ? "archiveSession" : "unarchiveSession", target: key, title: s?.title || this.state.archived[key]?.title || null, missions: this.missionsOf(id), inProvider });
    this.emit("changed");
    return { ok: true, inProvider };
  }

  async linkSession(missionId, provider, id, actor = "human", subtask) {
    const r = this.sessions.resolve(provider, id);
    if (!r) throw new Error(`no session ${id} in the local index; pass its provider too`);
    ({ provider, id } = r);
    const s = this.sessions.get(provider, id);
    const op = { type: "linkSession", session: { provider, id, client: s.client, title: s.title } };
    if (subtask !== undefined) op.subtask = subtask ? this.resolveSubtask(missionId, subtask) : null;
    return this.updateMission(missionId, op, actor);
  }

  async addLink(missionId, url, subtask, actor = "human") {
    const op = { type: "addLink", url };
    if (subtask) op.subtask = this.resolveSubtask(missionId, subtask);
    return this.updateMission(missionId, op, actor);
  }

  // Exact (case-insensitive) match first, then a unique partial match; store the full text.
  resolveSubtask(missionId, text) {
    const m = this.findMission(missionId);
    const q = String(text).trim().toLowerCase();
    const exact = m.subtasks.find((t) => t.text.toLowerCase() === q);
    if (exact) return exact.text;
    const part = m.subtasks.filter((t) => t.text.toLowerCase().includes(q));
    if (part.length === 1) return part[0].text;
    throw new Error(part.length ? `subtask "${text}" matches ${part.length} subtasks; be more specific` : `subtask not found: ${text}`);
  }

  // ---------------------------------------------------------------- snapshot
  snapshot() {
    const now = Date.now();
    const since = this.state.attentionSince || 0;
    const linkedBy = new Map(); // sessionId -> [{ mission, entry }]
    for (const m of this.missions) for (const e of m.sessions) {
      if (!linkedBy.has(e.id)) linkedBy.set(e.id, []);
      linkedBy.get(e.id).push({ mission: m, entry: e });
    }
    const seen = new Set();
    const sessions = [];
    const archived = this.state.archived || {};
    for (const s of this.sessions.list()) {
      const links = linkedBy.get(s.id) || [];
      const isArchived = !!archived[`${s.provider}:${s.id}`] || !!s.nativeArchived;
      if (!links.length && now - s.lastActivity > RECENT_UNLINKED_MS) continue;
      const ack = Math.max(this.state.acks[`${s.provider}:${s.id}`] || 0, ...links.map((l) => Date.parse(l.entry.ack || 0) || 0));
      const status = deriveStatus(s, { ack, since, now });
      const pub = publicSession(s, status);
      pub.archived = isArchived;
      pub.missions = links.map((l) => l.mission.dir);
      pub.suggested = links.length || isArchived ? [] : this.missions
        .filter((m) => ACTIVE_STATES.includes(m.state) && (m.jira.some((k) => pub.jira.includes(k)) || (pub.cwd && pub.cwd.includes(`/${m.dir}`))))
        .map((m) => m.dir);
      pub.since = status === "needs-approval" ? s.approvalSince : status === "needs-input" ? s.inputSince || s.turnEndedAt : s.turnEndedAt || s.lastActivity;
      sessions.push(pub);
      seen.add(s.id);
    }
    // Linked sessions the index hasn't seen (older than the scan window, or another machine).
    for (const [id, links] of linkedBy) if (!seen.has(id)) {
      const e = links[0].entry;
      // A linked session whose transcript Codex moved away when it was archived natively.
      const native = !!this.sessions.nativeArchivedIds?.has(`${e.provider}:${id}`);
      sessions.push({ provider: e.provider, id, client: e.client, title: e.title || (native ? "(archived)" : "(not found locally)"), status: native ? "offline" : "unknown", archived: native || !!archived[`${e.provider}:${id}`], missions: links.map((l) => l.mission.dir), suggested: [], jira: [] });
    }
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const missions = this.missions.map((m) => {
      const ms = m.sessions.map((e) => byId.get(e.id)).filter(Boolean);
      const subOf = new Map(m.sessions.map((e) => [e.id, e.subtask || null]));
      return {
        id: m.dir, title: m.title, state: m.state, order: m.order, tags: m.tags, jira: m.jira, file: m.file, created: m.created,
        blockedBy: m.state === "BLOCKED" ? m.blockedBy : null,
        waitingOn: m.state === "FOLLOWING" ? m.waitingOn : null,
        lastActivity: Math.max(0, ...ms.map((s) => s.lastActivity || 0)),
        // Like org's [/] cookie: the mission counts its top-level subtasks; each subtask counts its children.
        subtasks: { done: m.subtasks.filter((t) => t.depth === 0 && t.done).length, total: m.subtasks.filter((t) => t.depth === 0).length },
        lastProgress: m.lastProgress,
        recentProgress: m.recentProgress,
        subtaskList: m.subtasks,
        links: m.links,
        sessions: ms.map((s) => ({ provider: s.provider, id: s.id, title: s.title, status: s.status, archived: !!s.archived, subtask: subOf.get(s.id), lastActivity: s.lastActivity || 0 })),
        attention: ms.filter((s) => !s.archived && ATTENTION.has(s.status)).length,
        unread: ms.some((s) => !s.archived && s.status === "unread"),
        open: this.open.has(this.uriOf(m.file)),
      };
    });
    // Archived sessions the index no longer sees (Codex moves archived transcripts away).
    for (const a of Object.values(archived)) if (!byId.has(a.id)) sessions.push({ provider: a.provider, id: a.id, title: a.title || "(archived)", status: "offline", archived: true, missions: [], suggested: [], jira: [], lastActivity: a.at });
    const attention = sessions.filter((s) => !s.archived && ATTENTION.has(s.status)).sort((a, b) => (a.since || 0) - (b.since || 0));
    return {
      root: this.root,
      generatedAt: new Date(now).toISOString(),
      missions,
      recurring: this.recurringSnapshot(now),
      inbox: this.inbox.map(({ file, ...i }) => i),
      sessions,
      attention: attention.map((s) => ({ provider: s.provider, id: s.id })),
      hidden: this.sessions.hiddenCounts?.() || { helper: 0, test: 0 },
    };
  }
}

// One line describing a change: the first added / removed lines.
function summarize(before, after) {
  const a = new Set(before.split("\n")), b = new Set(after.split("\n"));
  const added = after.split("\n").filter((l) => l.trim() && !a.has(l));
  const removed = before.split("\n").filter((l) => l.trim() && !b.has(l));
  const show = (l) => l.trim().replace(/\s+/g, " ").slice(0, 70);
  return [...removed.slice(0, 2).map((l) => `- ${show(l)}`), ...added.slice(0, 2).map((l) => `+ ${show(l)}`)].join("  ") + (removed.length + added.length > 4 ? "  …" : "");
}
