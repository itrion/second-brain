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
const NOT_JIRA = new Set(["UTF", "ISO", "SHA", "RFC", "TLS", "SSL", "HTTP", "HTTPS", "IPV", "CVE", "X"]);
export function classifyUrl(url) {
  url = url.replace(/[.,;:]+$/, "");
  let m;
  if ((m = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url))) return { kind: "pr", url, repo: m[1], number: m[2] };
  if ((m = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/.exec(url))) return { kind: "issue", url, repo: m[1], number: m[2] };
  if ((m = /\/browse\/([A-Z][A-Z0-9]{1,9}-\d{1,7})\b/.exec(url))) return { kind: "jira", url, key: m[1] };
  if (/^https?:\/\/teams\.microsoft\.com\//.test(url)) return { kind: "teams", url };
  return { kind: "web", url, host: (/^https?:\/\/([^/]+)/.exec(url) || [])[1] || url };
}
export function extractLinks(text) {
  const out = [];
  for (const m of text.matchAll(URL_RE)) out.push(classifyUrl(m[0]));
  for (const m of text.matchAll(FILE_LINK_RE)) out.push({ kind: "note", path: m[2], label: m[1] || m[2] });
  const plain = text.replace(URL_RE, " ").replace(FILE_LINK_RE, " ");
  for (const m of plain.matchAll(JIRA_RE)) if (!NOT_JIRA.has(m[0].split("-")[0])) out.push({ kind: "jira", key: m[0] });
  return dedupeLinks(out);
}
function dedupeLinks(list) {
  const seen = new Set();
  return list.filter((l) => {
    const k = l.kind === "jira" ? `jira:${l.key}` : l.kind === "note" ? `note:${l.path}` : l.url;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------------------------------------------------------------- missions

export function parseMission(text, id) {
  const { fm, body } = splitFrontmatter(text);
  const data = fm ? parseYamlSubset(fm) : {};
  const subtasks = [];
  const progress = [];
  const missionText = [];
  let section = null;
  let cur = null; // subtask whose indented lines we are reading
  for (const line of body.split("\n")) {
    const h = /^##\s+(.*)$/.exec(line);
    if (h) { section = h[1].trim().toLowerCase(); cur = null; continue; }
    const t = /^\s*- \[( |x|X)\] (.*)$/.exec(line);
    if (t && section === "subtasks") { cur = { done: t[1] !== " ", text: t[2], extra: [] }; subtasks.push(cur); continue; }
    if (section === "subtasks" && cur && /^\s+\S/.test(line)) { cur.extra.push(line); continue; }
    if (section === "subtasks") { cur = null; continue; }
    if (section === "progress") { if (/^- /.test(line)) progress.push(line.slice(2)); continue; }
    missionText.push(line); // description and any other section: links show on the mission
  }
  for (const s of subtasks) { s.links = extractLinks([s.text, ...s.extra].join("\n")); delete s.extra; }
  const title = data.title || (/^#\s+(.*)$/m.exec(body)?.[1]) || id;
  const jira = [].concat(data.jira || []).filter(Boolean);
  const links = dedupeLinks([...jira.map((key) => ({ kind: "jira", key })), ...extractLinks(missionText.join("\n"))]);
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
 * ops: setState, setPriority, setTitle, appendProgress, addSubtask, checkSubtask,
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
    case "addSubtask":
      if (!op.text?.trim()) throw new Error("subtask text is empty");
      return [appendToSection(text, "Subtasks", `- [ ] ${op.text.trim()}${op.url ? `\n  - ${checkUrl(op.url)}` : ""}`)];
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
      // Subtask: an indented line after the subtask and any lines already indented under it.
      const lines = text.split("\n");
      let off = 0, found = -1;
      for (let i = 0; i < lines.length; i++) {
        const m = /^\s*- \[[ xX]\] (.*)$/.exec(lines[i]);
        if (m && m[1] === op.subtask) { found = i; break; }
      }
      if (found < 0) throw new Error(`subtask not found: ${op.subtask}`);
      let end = found + 1;
      while (end < lines.length && /^\s+\S/.test(lines[end]) && !/^\s*- \[[ xX]\] /.test(lines[end])) end++;
      for (let i = 0; i < end; i++) off += lines[i].length + 1;
      return [{ start: off, end: off, newText: `  - ${url}\n` }];
    }
    case "checkSubtask": {
      const re = /^(\s*- \[)( |x|X)(\] )(.*)$/gm;
      let m, i = 0;
      const want = String(op.text ?? "").toLowerCase();
      const exact = typeof op.index !== "number" && [...text.matchAll(re)].some((x) => x[4].toLowerCase() === want);
      re.lastIndex = 0;
      while ((m = re.exec(text))) {
        const t = m[4].toLowerCase();
        const matches = typeof op.index === "number" ? i === op.index : exact ? t === want : t.includes(want);
        if (matches) {
          const pos = m.index + m[1].length;
          return [{ start: pos, end: pos + 1, newText: op.done === false ? " " : "x" }];
        }
        i++;
      }
      throw new Error(`subtask not found: ${op.text ?? op.index}`);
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
    // Swap two subtasks (each with its indented lines) by their index in the Subtasks section.
    case "swapSubtasks": {
      const lines = text.split("\n");
      const blocks = [];
      let section = null, cur = null;
      lines.forEach((line, n) => {
        const h = /^##\s+(.*)$/.exec(line);
        if (h) { section = h[1].trim().toLowerCase(); cur = null; return; }
        if (section !== "subtasks") return;
        if (/^\s*- \[( |x|X)\] /.test(line)) { cur = { start: n, end: n + 1 }; blocks.push(cur); return; }
        if (cur && /^\s+\S/.test(line)) { cur.end = n + 1; return; }
        cur = null;
      });
      const [a, b] = [op.index, op.otherIndex].sort((x, y) => x - y).map((k) => blocks[k]);
      if (!a || !b || a === b) throw new Error(`subtask not found: ${op.index}/${op.otherIndex}`);
      const offset = (n) => lines.slice(0, n).reduce((o, l) => o + l.length + 1, 0);
      const seg = (blk) => lines.slice(blk.start, blk.end).join("\n");
      const start = offset(a.start), end = offset(b.end) - 1;
      const middle = lines.slice(a.end, b.start);
      const newText = [seg(b), ...middle, seg(a)].join("\n");
      return [{ start, end, newText }];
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
    // Swap with the neighbour of the same state (the outline shows inbox items by state).
    const same = parseInbox(text).filter((i) => i.state === item.state);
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
