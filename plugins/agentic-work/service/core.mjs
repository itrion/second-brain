// Work-item model: mission folders (mission.md with frontmatter) and a flat inbox.md.
// Pure functions: parse text -> model, and compute minimal text edits for operations.
// No dependencies; the frontmatter parser supports only the subset this format uses.

export const ACTIVE_STATES = ["INBOX", "INPROGRESS", "FOLLOWING", "BLOCKED", "LATER", "SOME_DAY"];
// NEXT was merged into INBOX (2026-12-17). Old files and older agents may still say NEXT.
const LEGACY_STATES = { NEXT: "INBOX" };
export const normState = (s) => { const u = String(s ?? "").toUpperCase(); return LEGACY_STATES[u] || u; };
export const DONE_STATES = ["DONE", "WONT"];
export const STATES = [...ACTIVE_STATES, ...DONE_STATES];
export const PRIORITIES = ["A", "B", "C"];
// Moving into these states must say why (the reason becomes a progress line / change-log entry).
export const REASON_STATES = ["BLOCKED", "FOLLOWING", "WONT"];
function needReason(state, note) {
  if (REASON_STATES.includes(state) && !(typeof note === "string" && note.trim())) throw new Error(`moving to ${state} needs a reason`);
}
export const JIRA_RE = /\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/g;

const MISSION_KEYS = ["id", "title", "state", "order", "priority", "tags", "jira", "created", "sessions"];
const SESSION_KEYS = ["provider", "id", "client", "title", "linked", "ack"];

// ---------------------------------------------------------------- frontmatter

export function splitFrontmatter(text) {
  if (!text.startsWith("---\n")) return { fm: null, fmEnd: 0, body: text };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { fm: null, fmEnd: 0, body: text };
  const close = text.indexOf("\n", end + 4);
  const fmEnd = close < 0 ? text.length : close + 1;
  return { fm: text.slice(4, end + 1), fmEnd, body: text.slice(fmEnd) };
}

const unquote = (v) => {
  v = v.trim();
  if (v === "" || v === "~" || v === "null") return null;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1).replace(/\\"/g, '"');
  return v;
};
// Split on commas that are outside quotes (for inline lists).
const splitList = (s) => {
  const out = [];
  let cur = "", q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === q && s[i - 1] !== "\\") q = null; }
    else if (c === '"' || c === "'") { q = c; cur += c; }
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
};
const parseScalar = (v) => {
  v = v.trim();
  const q = v[0];
  if (q === '"' || q === "'") {
    // Quoted: take up to the matching unescaped quote; ignore any trailing comment.
    for (let i = 1; i < v.length; i++) if (v[i] === q && v[i - 1] !== "\\") return unquote(v.slice(0, i + 1));
    return unquote(v);
  }
  if (v.startsWith("[")) {
    const end = v.lastIndexOf("]");
    return splitList(v.slice(1, end)).map(unquote).filter((x) => x !== null);
  }
  return unquote(v.replace(/\s+#.*$/, ""));
};

export function parseYamlSubset(src) {
  const out = {};
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rest] = m;
    if (rest.trim() !== "") { out[key] = parseScalar(rest); continue; }
    // Block value: a list of scalars or of flat maps.
    const items = [];
    while (i + 1 < lines.length && /^\s+-/.test(lines[i + 1])) {
      i++;
      const first = /^\s+-\s*(.*)$/.exec(lines[i])[1];
      const kv = /^([A-Za-z_][\w-]*):(.*)$/.exec(first);
      if (!kv) { items.push(parseScalar(first)); continue; }
      const obj = { [kv[1]]: parseScalar(kv[2]) };
      while (i + 1 < lines.length && /^\s{3,}[A-Za-z_][\w-]*:/.test(lines[i + 1]) && !/^\s+-/.test(lines[i + 1])) {
        i++;
        const k2 = /^\s+([A-Za-z_][\w-]*):(.*)$/.exec(lines[i]);
        obj[k2[1]] = parseScalar(k2[2]);
      }
      items.push(obj);
    }
    out[key] = items.length ? items : null;
  }
  return out;
}

const quoteIfNeeded = (v) => {
  const s = String(v);
  return /^[\w./@#+-][\w ./@#+:()&'-]*$/.test(s) && !/: /.test(s) && !/ #/.test(s) && s.trim() === s ? s : JSON.stringify(s);
};

export function serializeFrontmatter(data) {
  const keys = [...MISSION_KEYS.filter((k) => k in data), ...Object.keys(data).filter((k) => !MISSION_KEYS.includes(k))];
  const lines = [];
  for (const k of keys) {
    const v = data[k];
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0 && k !== "tags")) continue;
    if (Array.isArray(v) && v.length && typeof v[0] === "object") {
      lines.push(`${k}:`);
      for (const obj of v) {
        const ks = [...SESSION_KEYS.filter((x) => x in obj), ...Object.keys(obj).filter((x) => !SESSION_KEYS.includes(x))].filter((x) => obj[x] !== null && obj[x] !== undefined);
        ks.forEach((x, j) => lines.push(`${j === 0 ? "  - " : "    "}${x}: ${quoteIfNeeded(obj[x])}`));
      }
    } else if (Array.isArray(v)) {
      lines.push(`${k}: [${v.map(quoteIfNeeded).join(", ")}]`);
    } else {
      lines.push(`${k}: ${quoteIfNeeded(v)}`);
    }
  }
  return `---\n${lines.join("\n")}\n---\n`;
}

// ---------------------------------------------------------------- links
// Links found in mission text, classified so the outline can show the right icon. Deterministic:
// only real URLs, Markdown links to files, and Jira keys; "#3021" alone is just text.
const URL_RE = /https?:\/\/[^\s)\]>"'`]+/g;
const FILE_LINK_RE = /\[([^\]]*)\]\((?!https?:)([^)\s]+)\)/g;
const LABELLED_URL_RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
const NOT_JIRA = new Set(["UTF", "ISO", "SHA", "RFC", "TLS", "SSL", "HTTP", "HTTPS", "IPV", "CVE", "X"]);
// Links are normalized so the same target counts once: a PR or issue drops its comment anchor,
// /files and query (https://github.com/o/r/pull/1#discussion_r2 is PR o/r#1); a Jira link is its
// key on its site; other URLs lose trailing punctuation and a trailing slash.
export function classifyUrl(url) {
  url = url.replace(/[.,;:!?]+$/, "").replace(/(\/)+$/, "");
  let m;
  if ((m = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url))) return { kind: "pr", url: `https://github.com/${m[1]}/pull/${m[2]}`, repo: m[1], number: m[2] };
  if ((m = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/.exec(url))) return { kind: "issue", url: `https://github.com/${m[1]}/issues/${m[2]}`, repo: m[1], number: m[2] };
  if ((m = /^(https?:\/\/[^/]+)\/browse\/([A-Z][A-Z0-9]{1,9}-\d{1,7})\b/.exec(url))) return { kind: "jira", url: `${m[1]}/browse/${m[2]}`, key: m[2] };
  if (/^https?:\/\/teams\.microsoft\.com\//.test(url)) return { kind: "teams", url };
  // Anything else on GitHub (a repo, a file, a CI run): the GitHub icon, labelled by its path.
  if ((m = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)(?:\/([^?#]*))?/.exec(url))) return { kind: "github", url, repo: m[1], path: (m[2] || "").replace(/\/+$/, "") };
  return { kind: "web", url, host: (/^https?:\/\/([^/]+)/.exec(url) || [])[1] || url };
}
export function extractLinks(text) {
  const out = [];
  // "[label](https://…)": the label says which one it is (agents add the main PRs this way).
  for (const m of text.matchAll(LABELLED_URL_RE)) out.push({ ...classifyUrl(m[2]), label: m[1].trim() });
  text = text.replace(LABELLED_URL_RE, " ");
  for (const m of text.matchAll(URL_RE)) out.push(classifyUrl(m[0]));
  for (const m of text.matchAll(FILE_LINK_RE)) out.push({ kind: "note", path: m[2], label: m[1] || m[2] });
  const plain = text.replace(URL_RE, " ").replace(FILE_LINK_RE, " ");
  for (const m of plain.matchAll(JIRA_RE)) if (!NOT_JIRA.has(m[0].split("-")[0])) out.push({ kind: "jira", key: m[0] });
  return dedupeLinks(out);
}
function dedupeLinks(list) {
  const seen = new Set();
  return list.filter((l) => {
    const k = l.kind === "jira" ? `jira:${l.key}` : l.kind === "note" ? `note:${l.path}` : l.kind === "pr" || l.kind === "issue" ? `${l.kind}:${l.repo.toLowerCase()}#${l.number}` : String(l.url).replace(/^https?:\/\/([^/]+)/, (h) => h.toLowerCase());
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------------------------------------------------------------- subtasks
// Subtasks are org-style headings: "- [KEYWORD ]text", nested by indentation (two spaces a
// level). No keyword means open. An indented bullet that starts with a link stays a link of the
// subtask above it, not a child. Legacy "- [ ] text" / "- [x] text" (and "[NEXT]"/"[DONE]"
// after the checkbox) still read: [ ] is open, [x] is DONE.
export const SUB_STATES = ["INPROGRESS", "FOLLOWING", "BLOCKED", "DONE", "WONT"];
const LEGACY_SUB = { NEXT: null, TODO: null, INBOX: null, INPROGRESS: "INPROGRESS", FOLLOWING: "FOLLOWING", BLOCKED: "BLOCKED", DONE: "DONE", WONT: "WONT" };
const LINK_START = /^(https?:\/\/|\[[^\]]*\]\()/;

/** Subtask nodes of a mission text, in document order. Line numbers index text.split("\n"). */
export function subtaskNodes(text) {
  const lines = text.split("\n");
  const nodes = [];
  let section = null, stack = [], cur = null;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const h = /^##\s+(.*)$/.exec(line);
    if (h) { section = h[1].trim().toLowerCase(); stack = []; cur = null; continue; }
    if (section !== "subtasks") continue;
    const b = /^(\s*)- (.*)$/.exec(line);
    const indent = b ? b[1].replace(/\t/g, "  ").length : 0;
    if (b && !(indent > 0 && cur && LINK_START.test(b[2]))) {
      let rest = b[2], state = null, legacy = false;
      const cb = /^\[( |x|X)\] (.*)$/.exec(rest);
      if (cb) {
        legacy = true; rest = cb[2]; state = cb[1] === " " ? null : "DONE";
        const kw = /^\[([A-Z_]+)\] (.*)$/.exec(rest);
        if (kw && kw[1] in LEGACY_SUB) { state = LEGACY_SUB[kw[1]] ?? (cb[1] === " " ? null : "DONE"); rest = kw[2]; }
      } else {
        const kw = /^([A-Z_]+) (.*)$/.exec(rest);
        if (kw && SUB_STATES.includes(kw[1])) { state = kw[1]; rest = kw[2]; }
      }
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      cur = { index: nodes.length, line: n, indent, depth: stack.length, parent: stack.length ? stack[stack.length - 1].index : -1, state, done: DONE_STATES.includes(state), text: rest, legacy, ownEnd: n + 1, end: n + 1, extra: [] };
      nodes.push(cur);
      stack.push(cur);
      continue;
    }
    if (cur && /^\s+\S/.test(line)) { cur.extra.push(line); cur.ownEnd = n + 1; continue; }
    if (/^\S/.test(line)) stack = []; // a line at the margin that is not a bullet ends the tree
    cur = null;
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const x = nodes[i];
    x.end = Math.max(x.end, x.ownEnd);
    if (x.parent >= 0) nodes[x.parent].end = Math.max(nodes[x.parent].end, x.end);
  }
  return nodes;
}

const subLine = (indent, state, text) => `${" ".repeat(indent)}- ${state ? state + " " : ""}${text}`;
const lineOffset = (lines, n) => lines.slice(0, n).reduce((o, l) => o + l.length + 1, 0);

function findSub(nodes, op) {
  if (typeof op.index === "number") return nodes[op.index] || null;
  const want = String(op.text ?? op.subtask ?? "").toLowerCase();
  return nodes.find((x) => x.text.toLowerCase() === want) || nodes.find((x) => x.text.toLowerCase().includes(want)) || null;
}

function subReason(progress, text, state) {
  // Walk back through progress; a rename line means older entries use the old text.
  for (let i = progress.length - 1; i >= 0; i--) {
    const tail = ` Subtask "${text}" → ${state}: `;
    const k = progress[i].indexOf(tail);
    if (k >= 0) return { text: progress[i].slice(k + tail.length).trim() };
    const r = / Subtask "(.*)" renamed to "(.*)"$/.exec(progress[i]);
    if (r && r[2] === text) text = r[1];
  }
  return null;
}

// ---------------------------------------------------------------- missions

export function parseMission(text, id) {
  const { fm, body } = splitFrontmatter(text);
  const data = fm ? parseYamlSubset(fm) : {};
  const progress = [];
  const missionText = [];
  let section = null;
  for (const line of body.split("\n")) {
    const h = /^##\s+(.*)$/.exec(line);
    if (h) { section = h[1].trim().toLowerCase(); continue; }
    if (section === "subtasks") continue;
    if (section === "progress") { if (/^- /.test(line)) progress.push(line.slice(2)); continue; }
    missionText.push(line); // description and any other section: links show on the mission
  }
  const nodes = subtaskNodes(body);
  const subtasks = nodes.map((x) => {
    const reason = x.state === "BLOCKED" || x.state === "FOLLOWING" ? subReason(progress, x.text, x.state) : null;
    return { index: x.index, text: x.text, state: x.state, done: x.done, depth: x.depth, parent: x.parent, links: extractLinks([x.text, ...x.extra].join("\n")), ...(reason ? { reason } : {}) };
  });
  const title = data.title || (/^#\s+(.*)$/m.exec(body)?.[1]) || id;
  const jira = [].concat(data.jira || []).filter(Boolean);
  // The mission line shows the jira field and the links in its description (agents attach the
  // main PRs there, labelled); a subtask line shows its own. A key without a URL and the same key
  // with one count once (the one with the URL wins).
  const all = [...jira.map((key) => ({ kind: "jira", key })), ...extractLinks(missionText.join("\n"))];
  const withUrl = new Map(all.filter((l) => l.kind === "jira" && l.url).map((l) => [l.key, l]));
  const links = dedupeLinks(all.map((l) => (l.kind === "jira" && !l.url && withUrl.has(l.key) ? withUrl.get(l.key) : l)));
  return {
    kind: "mission",
    id: data.id || id,
    title,
    state: STATES.includes(normState(data.state)) ? normState(data.state) : "INBOX",
    priority: PRIORITIES.includes(data.priority) ? data.priority : null,
    tags: [].concat(data.tags || []),
    jira,
    created: data.created || null,
    sessions: Array.isArray(data.sessions) ? data.sessions.filter((s) => s && s.id) : [],
    subtasks,
    // Manual position (lower = higher up). There is no priority field: the order is the priority.
    order: data.order !== undefined && data.order !== null && data.order !== "" && Number.isFinite(Number(data.order)) ? Number(data.order) : null,
    lastProgress: progress.at(-1) || null,
    recentProgress: progress.slice(-3),
    blockedBy: lastReason(progress, "BLOCKED"),
    waitingOn: lastReason(progress, "FOLLOWING"),
    links,
    frontmatter: data,
  };
}

// The reason of the latest "State → STATE: reason" progress line, with who wrote it and when.
function lastReason(progress, state) {
  for (let i = progress.length - 1; i >= 0; i--) {
    const m = new RegExp(`^(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}) \\(([^)]+)\\) State → ${state}: (.+)$`).exec(progress[i]);
    if (m) return { text: m[3].trim(), actor: m[2], at: m[1] };
  }
  return null;
}

export function newMissionText({ id, title, state = "INBOX", order = null, tags = [], jira = null, created, body = "" }) {
  return serializeFrontmatter({ id, title, state, order, tags, jira, created }) +
    `\n${body ? body.trim() + "\n\n" : ""}## Subtasks\n\n## Progress\n`;
}

// ---------------------------------------------------------------- inbox

// Line format: "- STATE [#P] Title words :tag1:tag2:"
const INBOX_LINE = /^- (\S+)(?: \[#([ABC])\])? (.*?)(?:\s+(:[\w-]+(?::[\w-]+)*:))?\s*$/;

export function parseInbox(text) {
  const items = [];
  text.split("\n").forEach((line, lineNo) => {
    const m = INBOX_LINE.exec(line);
    if (!m || !STATES.includes(normState(m[1]))) return;
    const title = m[3];
    items.push({
      kind: "inbox",
      key: inboxKey(title),
      line: lineNo,
      state: normState(m[1]),
      priority: m[2] || null,
      title,
      tags: m[4] ? m[4].split(":").filter(Boolean) : [],
      jira: title.match(JIRA_RE) || [],
    });
  });
  return items;
}

export function inboxKey(title) {
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h.toString(36);
}

export const formatInboxLine = ({ state, priority, title, tags }) =>
  `- ${state}${priority ? ` [#${priority}]` : ""} ${title}${tags?.length ? ` :${tags.join(":")}:` : ""}`;

export const INBOX_HEADER = "# Inbox\n\n";

// ---------------------------------------------------------------- edits
// An edit is { start, end, newText } in character offsets; positions are computed by callers.

export const offsetToPos = (text, offset) => {
  const before = text.slice(0, offset).split("\n");
  return { line: before.length - 1, character: before.at(-1).length };
};

export const applyEdits = (text, edits) =>
  [...edits].sort((a, b) => b.start - a.start).reduce((t, e) => t.slice(0, e.start) + e.newText + t.slice(e.end), text);

const stamp = (now) => {
  const d = now ? new Date(now) : new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function frontmatterEdit(text, mutate) {
  const { fm, fmEnd } = splitFrontmatter(text);
  const data = fm ? parseYamlSubset(fm) : {};
  mutate(data);
  return { start: 0, end: fm ? fmEnd : 0, newText: serializeFrontmatter(data) + (fm ? "" : "\n") };
}

// Insert a line at the end of a "## <name>" section, creating the section if missing.
function appendToSection(text, name, line) {
  const re = new RegExp(`^##\\s+${name}\\s*$`, "im");
  const m = re.exec(text);
  if (!m) {
    const sep = text.endsWith("\n") ? (text.endsWith("\n\n") ? "" : "\n") : "\n\n";
    return { start: text.length, end: text.length, newText: `${sep}## ${name}\n\n${line}\n` };
  }
  const afterHeading = text.indexOf("\n", m.index) + 1 || text.length;
  const next = text.slice(afterHeading).search(/^##\s/m);
  let end = next < 0 ? text.length : afterHeading + next;
  // Insert after the last non-blank line of the section.
  let insertAt = end;
  while (insertAt > afterHeading && text[insertAt - 1] === "\n" && text[insertAt - 2] === "\n") insertAt--;
  if (insertAt === afterHeading) {
    // Empty section: put a blank line after the heading, then the item.
    // Keep a blank line before the next heading, if there is one.
    const tail = text.slice(afterHeading, end);
    const gap = next >= 0 ? "\n" : "";
    if (tail.startsWith("\n")) return { start: afterHeading + 1, end: afterHeading + 1, newText: `${line}\n${gap}` };
    return { start: afterHeading, end: afterHeading, newText: `\n${line}\n${gap}` };
  }
  const needsNl = text[insertAt - 1] !== "\n";
  return { start: insertAt, end: insertAt, newText: `${needsNl ? "\n" : ""}${line}\n` };
}

/**
 * Compute edits for an operation on a mission.md text.
 * ops: setState, setPriority, setTitle, appendProgress, addSubtask, checkSubtask, setSubtaskState,
 *      indentSubtask, normalizeSubtasks,
 *      linkSession, unlinkSession, swapSessions, swapSubtasks, ackSession
 */
const checkUrl = (u) => {
  const s = String(u || "").trim();
  if (!/^https?:\/\/\S+$/.test(s) && !/^\[[^\]]*\]\([^)\s]+\)$/.test(s)) throw new Error(`not a link: ${u} (use an http(s) URL or [label](file.md))`);
  return s;
};

export function missionEdits(text, op, { actor = "human", now } = {}) {
  switch (op.type) {
    case "setState": {
      const state = normState(op.state);
      if (!STATES.includes(state)) throw new Error(`unknown state ${op.state}`);
      needReason(state, op.note);
      const edits = [frontmatterEdit(text, (d) => { d.state = state; })];
      // Only a state change with a reason earns a progress line; the change log records every change.
      if (typeof op.note === "string" && op.note.trim()) edits.push(appendToSection(text, "Progress", `- ${stamp(now)} (${actor}) State → ${state}: ${op.note.trim()}`));
      return edits;
    }
    case "setPriority":
      if (op.priority !== null && !PRIORITIES.includes(op.priority)) throw new Error(`unknown priority ${op.priority}`);
      return [frontmatterEdit(text, (d) => { d.priority = op.priority; })];
    case "setOrder":
      if (!Number.isFinite(op.order)) throw new Error(`bad order ${op.order}`);
      return [frontmatterEdit(text, (d) => { d.order = op.order; })];
    case "setTitle":
      return [frontmatterEdit(text, (d) => { d.title = op.title; })];
    case "setId":
      return [frontmatterEdit(text, (d) => { d.id = op.id; })];
    case "appendProgress":
      if (!op.text?.trim()) throw new Error("progress text is empty");
      return [appendToSection(text, "Progress", `- ${stamp(now)} (${actor}) ${op.text.trim().replace(/\n+/g, " ")}`)];
    case "addSubtask": {
      if (!op.text?.trim()) throw new Error("subtask text is empty");
      const t = op.text.trim().replace(/\n+/g, " ");
      if (typeof op.after !== "number") return [appendToSection(text, "Subtasks", `${subLine(0, null, t)}${op.url ? `\n  - ${checkUrl(op.url)}` : ""}`)];
      // A sibling right after another subtask (and its children), at the same depth.
      const nodes = subtaskNodes(text), a = nodes[op.after];
      if (!a) throw new Error(`subtask not found: ${op.after}`);
      const lines = text.split("\n");
      const add = `${subLine(a.indent, null, t)}\n${op.url ? `${" ".repeat(a.indent + 2)}- ${checkUrl(op.url)}\n` : ""}`;
      if (a.end >= lines.length) return [{ start: text.length, end: text.length, newText: `${text.endsWith("\n") ? "" : "\n"}${add}` }];
      const at = lineOffset(lines, a.end);
      return [{ start: at, end: at, newText: add }];
    }
    case "setSubtaskState": {
      const state = op.state ? String(op.state).toUpperCase() : null;
      if (state && !SUB_STATES.includes(state)) throw new Error(`unknown subtask state ${op.state}; one of ${SUB_STATES.join(" ")} (or none for open)`);
      needReason(state, op.note);
      const x = findSub(subtaskNodes(text), op);
      if (!x) throw new Error(`subtask not found: ${op.text ?? op.index}`);
      const lines = text.split("\n");
      const at = lineOffset(lines, x.line);
      const edits = [{ start: at, end: at + lines[x.line].length, newText: subLine(x.indent, state, x.text) }];
      if (typeof op.note === "string" && op.note.trim()) edits.push(appendToSection(text, "Progress", `- ${stamp(now)} (${actor}) Subtask "${x.text}" → ${state}: ${op.note.trim().replace(/\n+/g, " ")}`));
      return edits;
    }
    // Rename keeps the line's keyword, its indented links and children, and moves the sessions
    // linked to it; the progress line records the old title (and lets its reason follow it).
    case "renameSubtask": {
      const to = String(op.to ?? "").replace(/\s+/g, " ").trim();
      if (!to) throw new Error("the new subtask title is empty");
      const nodes = subtaskNodes(text), x = findSub(nodes, op);
      if (!x) throw new Error(`subtask not found: ${op.text ?? op.index}`);
      if (x.text === to) return [];
      if (nodes.some((y) => y !== x && y.text === to)) throw new Error(`another subtask already has that title: ${to}`);
      const lines = text.split("\n");
      const at = lineOffset(lines, x.line);
      const edits = [{ start: at, end: at + lines[x.line].length, newText: subLine(x.indent, x.state, to) }];
      const { fm } = splitFrontmatter(text);
      if (fm && (parseYamlSubset(fm).sessions || []).some((s) => s.subtask === x.text)) {
        edits.push(frontmatterEdit(text, (d) => { for (const s of d.sessions || []) if (s.subtask === x.text) s.subtask = to; }));
      }
      edits.push(appendToSection(text, "Progress", `- ${stamp(now)} (${actor}) Subtask "${x.text}" renamed to "${to}"`));
      return edits;
    }
    // Alt+Right / Alt+Left: make a subtask (with its children) a child of the one above it, or
    // move it up one level. Lines below at a deeper indent follow the text, as in org.
    case "indentSubtask": {
      const nodes = subtaskNodes(text), x = findSub(nodes, op);
      if (!x) throw new Error(`subtask not found: ${op.text ?? op.index}`);
      let target;
      if (op.dir > 0) {
        const prev = nodes.slice(0, x.index).reverse().find((y) => y.parent === x.parent);
        if (!prev) throw new Error("no subtask above at the same level to go under");
        target = prev.indent + 2;
      } else {
        if (x.parent < 0) throw new Error("already at the top level");
        target = nodes[x.parent].indent;
      }
      const delta = target - x.indent;
      const lines = text.split("\n");
      const block = lines.slice(x.line, x.end).map((l) => (!l.trim() ? l : delta > 0 ? " ".repeat(delta) + l : l.replace(new RegExp(`^ {0,${-delta}}`), "")));
      const start = lineOffset(lines, x.line);
      return [{ start, end: start + lines.slice(x.line, x.end).join("\n").length, newText: block.join("\n") }];
    }
    // Rewrite legacy "- [ ] / - [x] [KEYWORD]" subtask lines as plain keyword lines.
    case "normalizeSubtasks": {
      const lines = text.split("\n");
      return subtaskNodes(text).filter((x) => x.legacy).map((x) => {
        const at = lineOffset(lines, x.line);
        return { start: at, end: at + lines[x.line].length, newText: subLine(x.indent, x.state, x.text) };
      });
    }
    case "addLink": {
      const url = checkUrl(op.url);
      if (!op.subtask) {
        // Mission level: at the end of the description, before the first "## " section.
        const { fmEnd } = splitFrontmatter(text);
        const start = fmEnd || 0;
        const rel = text.slice(start).search(/^##\s/m);
        const end = rel < 0 ? text.length : start + rel;
        const kept = text.slice(start, end).trimEnd();
        return [{ start, end, newText: `${kept || ""}\n- ${url}\n${rel < 0 ? "" : "\n"}`.replace(/^(\S)/, "\n$1") }];
      }
      // Subtask: an indented line right after the subtask's own lines, before its children.
      const x = subtaskNodes(text).find((y) => y.text === op.subtask);
      if (!x) throw new Error(`subtask not found: ${op.subtask}`);
      const lines = text.split("\n");
      const add = `${" ".repeat(x.indent + 2)}- ${url}`;
      if (x.ownEnd >= lines.length) return [{ start: text.length, end: text.length, newText: `${text.endsWith("\n") ? "" : "\n"}${add}\n` }];
      const off = lineOffset(lines, x.ownEnd);
      return [{ start: off, end: off, newText: `${add}\n` }];
    }
    case "checkSubtask": {
      const x = findSub(subtaskNodes(text), op);
      if (!x) throw new Error(`subtask not found: ${op.text ?? op.index}`);
      const lines = text.split("\n");
      const at = lineOffset(lines, x.line);
      return [{ start: at, end: at + lines[x.line].length, newText: subLine(x.indent, op.done === false ? null : "DONE", x.text) }];
    }
    case "linkSession":
      return [frontmatterEdit(text, (d) => {
        const list = Array.isArray(d.sessions) ? d.sessions : [];
        const existing = list.find((s) => s.id === op.session.id);
        if (!existing) {
          const e = { provider: op.session.provider, id: op.session.id, client: op.session.client || null, title: op.session.title || null, linked: new Date(now || Date.now()).toISOString().slice(0, 16) };
          if (op.subtask) e.subtask = op.subtask;
          list.push(e);
        } else if (op.subtask !== undefined) {
          // Re-linking moves the session to another subtask (null/"" = mission level).
          if (op.subtask) existing.subtask = op.subtask; else delete existing.subtask;
        }
        d.sessions = list;
      })];
    case "unlinkSession":
      return [frontmatterEdit(text, (d) => { d.sessions = (d.sessions || []).filter((s) => s.id !== op.sessionId); })];
    // Order is meaning: the first session is the one "o" opens. Shift+Up/Down swaps two neighbours.
    case "swapSessions":
      return [frontmatterEdit(text, (d) => {
        const list = d.sessions || [];
        const i = list.findIndex((s) => s.id === op.sessionId), j = list.findIndex((s) => s.id === op.otherId);
        if (i < 0 || j < 0) throw new Error(`session not linked to this mission: ${i < 0 ? op.sessionId : op.otherId}`);
        [list[i], list[j]] = [list[j], list[i]];
        for (const s of list) delete s.main; // the old "main" mark is gone: order decides
      })];
    // Swap two sibling subtasks (each with its links and children) by their index.
    case "swapSubtasks": {
      const lines = text.split("\n");
      const nodes = subtaskNodes(text);
      const [a, b] = [op.index, op.otherIndex].sort((x, y) => x - y).map((k) => nodes[k]);
      if (!a || !b || a === b) throw new Error(`subtask not found: ${op.index}/${op.otherIndex}`);
      if (a.parent !== b.parent) throw new Error("only subtasks at the same level under the same parent can swap");
      const seg = (x) => lines.slice(x.line, x.end).join("\n");
      const start = lineOffset(lines, a.line), end = lineOffset(lines, b.end) - 1;
      const middle = lines.slice(a.end, b.line);
      return [{ start, end, newText: [seg(b), ...middle, seg(a)].join("\n") }];
    }
    case "ackSession":
      return [frontmatterEdit(text, (d) => {
        for (const s of d.sessions || []) if (s.id === op.sessionId) s.ack = new Date(now || Date.now()).toISOString().slice(0, 19);
      })];
    default:
      throw new Error(`unknown op ${op.type}`);
  }
}

/** Compute edits for an operation on one inbox item. */
export function inboxEdits(text, key, op) {
  const item = parseInbox(text).find((i) => i.key === key);
  if (!item) throw new Error(`inbox item not found: ${key}`);
  const lines = text.split("\n");
  const lineStart = (n) => lines.slice(0, n).reduce((acc, l) => acc + l.length + 1, 0);
  const start = lineStart(item.line);
  const end = start + lines[item.line].length;
  if (op.type === "move") {
    // Swap with the next open item (or, sorted by state, the next one of the same state).
    const closed = (s) => s === "DONE" || s === "WONT";
    const same = parseInbox(text).filter((i) => (op.scope === "state" || closed(item.state) ? i.state === item.state : !closed(i.state)));
    const other = same[same.findIndex((i) => i.key === key) + (op.dir < 0 ? -1 : 1)];
    if (!other) return [];
    const os = lineStart(other.line);
    return [{ start, end, newText: lines[other.line] }, { start: os, end: os + lines[other.line].length, newText: lines[item.line] }];
  }
  const next = { ...item };
  switch (op.type) {
    case "setState": next.state = normState(op.state); if (!STATES.includes(next.state)) throw new Error(`unknown state ${op.state}`); needReason(next.state, op.note); break;
    case "setPriority": next.priority = op.priority; break;
    case "setTitle": next.title = op.title; break;
    case "remove": return [{ start, end: Math.min(end + 1, text.length), newText: "" }];
    default: throw new Error(`op ${op.type} is not supported on inbox items (promote to a mission first)`);
  }
  return [{ start, end, newText: formatInboxLine(next) }];
}

export function inboxAddEdit(text, item) {
  const base = text || INBOX_HEADER;
  const prefix = text ? "" : INBOX_HEADER;
  const at = text.length;
  const sep = base.endsWith("\n") || base === "" ? "" : "\n";
  return { start: at, end: at, newText: `${prefix}${sep}${formatInboxLine({ state: "INBOX", ...item })}\n` };
}

export const slugify = (title) => title.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "mission";
