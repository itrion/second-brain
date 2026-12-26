// Renders a work snapshot as a keyboard-driven text buffer (org-agenda style).
// Returns { text, refs } where refs[line] says which item that line belongs to.
//
// Layout (columns are fixed so headings never look nested by accident):
//   ▸ Mission title                                   2/5 ● 1 needs you  ↗ 2
//       blocked by: waiting on DNS fix        (BLOCKED missions only)
//       waiting on: PR review from platform   (FOLLOWING missions only)
//       Sessions
//         unread   Session title          codex · 2h   (first one: "o" on the mission opens it)
//     ▸ Subtasks 2/5                          (folded until Alt+3 or TAB)
//       ▾            Subtask text                   1/3
//                 running  Session on that subtask   claude · 5m
//         ▸ BLOCKED    Child subtask  · 1 session
//                      blocked by: design sign-off
//       ▸ 4 earlier done                      (open with TAB or Alt+4)
// Subtasks are org headings: a keyword column (blank = open), nested by Alt+←/→.
//   - Inbox item
// col 0 fold mark (or "-" for inbox), col 2 title. There is no priority: order is set by hand
// (Shift+↑/↓) and the top of a section is the most important.

// The outline starts sorted by state, with Johan's order inside each state. S switches
// to his manual order. DONE / WONT fold away at the bottom.
const SECTION_ORDER = ["BLOCKED", "FOLLOWING", "INPROGRESS", "INBOX", "LATER", "SOME_DAY", "DONE", "WONT"];
const DEFAULT_SORT_BY_STATE = true;
const CLOSED = ["DONE", "WONT"];
// Session status as a short word; the extension colours the ones that need you.
const STATUS_WORD = {
  "needs-approval": "approve", "needs-input": "answer", unread: "●",
  running: "running", idle: "idle", offline: "offline", unknown: "unknown",
};
const STATUS_LABEL = {
  "needs-approval": "needs approval", "needs-input": "asks you something", unread: "finished, not read yet",
  running: "running", idle: "idle", offline: "offline", unknown: "unknown",
};
const ATTN = ["needs-approval", "needs-input"];
const SUGGEST_WINDOW_MS = 24 * 3600000;
const ATTN_CAP = 5;
const word = (st) => STATUS_WORD[st] || "unknown";

const ago = (ms, now) => {
  if (!ms) return "";
  const m = Math.round((now - ms) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
};
const pad = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n); };
const subKey = (missionId, text) => `${missionId}\u0000${text}`;
// Done subtasks shown under a mission; earlier ones fold behind "N earlier done" (TAB opens it).
const DONE_SHOWN = 3;
const MORE_DONE = "\u0001more-done";
// Lines with links end in a quiet "↗ N"; hover (or Ctrl+C o) shows them with real icons.
// Callers pass lines already padded to their full column layout, so "↗" sits in the same column
// whether or not the cells before it are empty. Lines without links lose the trailing spaces.
const withLinks = (line, ref, links) => {
  if (!links?.length) return [line.trimEnd(), ref];
  return [`${line} ↗ ${links.length}`, { ...ref, links, linkCol: line.length + 1 }];
};
// Mission and inbox rows share one grid: fold mark, title, subtasks, unread dot, "N need you".
// An empty cell keeps its width so nothing after it moves. The issue key is only a link (↗).
const TITLE_W = 58, SUBS_W = 6, NEED_W = 12;
// Full grid width: subtask rows pad to it so their "↗" lines up with the missions'.
const ROW_W = 2 + TITLE_W + 1 + SUBS_W + 3 + NEED_W;
const cells = (subs, dot, need) => ` ${pad(subs, SUBS_W)} ${dot || " "} ${pad(need, NEED_W)}`;
// Fold groups under a mission, keyed like subtasks: the Subtasks block and its earlier done ones.
const SUBTASKS = "\u0001subtasks";
// Subtask keyword column: "INPROGRESS" is the widest; a blank one keeps titles aligned.
const KW_W = 10;
// Why-lines (blocked by / waiting on) may reach the end of the subtask counter column.
const WHY_W = 2 + TITLE_W + 1 + SUBS_W;

// ---------------------------------------------------------------- order & filter
// Missions: their hand-set `order` (lower = higher up), then creation date. Inbox: file order.
const byOrder = (a, b) => (a.kind === b.kind ? 0 : a.kind === "mission" ? -1 : 1)
  || (a.kind === "mission" ? (a.order ?? Infinity) - (b.order ?? Infinity) || String(a.created || "").localeCompare(String(b.created || "")) : (a.line ?? 0) - (b.line ?? 0));
const sessionSort = (a, b) => ATTN.includes(b.status) - ATTN.includes(a.status) || (b.status === "unread") - (a.status === "unread") || (b.lastActivity || 0) - (a.lastActivity || 0);

// filter: null | { kind: "needs" | "state" | "tag" | "text", value }
function filterLabel(f) {
  if (!f) return "";
  return f.kind === "needs" ? "needs you" : f.kind === "text" ? `"${f.value}"` : `${f.kind} ${f.value}`;
}
function itemMatches(it, f) {
  if (!f) return true;
  const q = String(f.value || "").toLowerCase();
  switch (f.kind) {
    case "needs": return it.kind === "mission" && it.sessions.some((s) => !s.archived && ATTN.includes(s.status));
    case "state": return it.state === f.value;
    case "tag": return (it.tags || []).some((t) => t.toLowerCase() === q);
    case "text": return [it.title, ...(it.jira || []), ...(it.tags || []), ...((it.subtaskList || []).map((t) => t.text)), ...((it.sessions || []).map((s) => s.title))]
      .some((x) => String(x || "").toLowerCase().includes(q));
    default: return true;
  }
}
// Session lists follow "needs you" and text filters; mission-only filters (state, tag) hide them.
// The issue key lives in the jira field (shown in its own column and as a link), so a title that
// starts with the same key shows without it: "PAY-1 – Fix x" reads "Fix x". Display only.
const showTitle = (it) => {
  let t = String(it?.title || "");
  for (const key of it?.jira || []) {
    const cut = t.replace(new RegExp(`^\\s*\\[?${key}\\]?[\\s\\-–—:|]*`), "");
    if (cut && cut !== t) { t = cut; break; }
  }
  return t || String(it?.title || "");
};
const sessionMatches = (s, f) => !f || (f.kind === "needs" ? ATTN.includes(s.status) : f.kind === "text" ? [s.title, ...(s.aliases || [])].join("\n").toLowerCase().includes(String(f.value).toLowerCase()) : false);

const runDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const displayDate = (date) => typeof date === "number" ? runDate.format(date) : date;
const threadLink = (thread) => ({ kind: "web", label: "Codex session", url: `codex://threads/${thread}` });

// ---------------------------------------------------------------- render
// open: Map missionId -> bool; subOpen: Map subKey -> bool. Missing entries use defaultFold
// (Alt+1..4, Shift+TAB cycles): 0 all folded; 1 missions open with Sessions, Subtasks folded;
// 2 Subtasks open (open ones, last 3 done, "N earlier done" folded); 3 earlier done open too.
function render(snap, {
  now = Date.now(), open = new Map(), subOpen = new Map(), defaultFold = 0,
  showDone = false, showOthers = false, showArchived = false, filter = null,
  showRecurring = false, openRecurring = new Map(),
  attnOpen = new Map(), showAllAttention = false, pending = 0, sortByState = DEFAULT_SORT_BY_STATE,
} = {}) {
  const lines = [];
  const refs = [];
  const push = (text, ref = null) => { lines.push(text.trimEnd()); refs.push(ref); };
  const missionsById = new Map(snap.missions.map((m) => [m.id, m]));
  const sessionsById = new Map(snap.sessions.map((s) => [s.id, s]));
  const isOpen = (id) => (open.has(id) ? open.get(id) : defaultFold >= 1);
  const isSubOpen = (k) => (subOpen.has(k) ? subOpen.get(k) : defaultFold >= 2);
  const groupOpen = (id, g, level) => { const k = subKey(id, g); return subOpen.has(k) ? subOpen.get(k) : defaultFold >= level; };

  const view = [sortByState ? "sorted: state" : "", filter ? `filter: ${filterLabel(filter)}` : ""].filter(Boolean).join("   ");
  const upd = pending ? `↻ ${pending > 0 ? `${pending} new` : "changes"} · g to show` : "";
  const TITLE = "Getting Things Done";
  push(`${TITLE}${view ? "   " + view : ""}${upd ? "   " + upd : ""}`.padEnd(ROW_W - 8) + "C-c menu", upd ? { kind: "header", pendingCol: `${TITLE}${view ? "   " + view : ""}   `.length } : null);
  push("");


  // Work items by state, each section in hand-set order.
  const items = [
    ...snap.missions.map((m) => ({ ...m, kind: "mission" })),
    ...snap.inbox.map((i) => ({ ...i, kind: "inbox" })),
  ].filter((it) => itemMatches(it, filter));
  const order = (group) => group.sort(byOrder);
  const byState = (a, b) => SECTION_ORDER.indexOf(a.state) - SECTION_ORDER.indexOf(b.state);
  const routines = snap.recurring || [];
  const dedicated = new Set(routines.filter((r) => r.dedicated === "true").map((r) => r.mission));
  const active = order(items.filter((i) => !CLOSED.includes(i.state) && (i.kind !== "mission" || !dedicated.has(i.id))));
  if (sortByState) active.sort(byState); // stable: his own order inside each state
  const visibleRoutines = routines.filter((r) => {
    if (!filter) return true;
    if (filter.kind === "text" && r.title.toLowerCase().includes(String(filter.value || "").toLowerCase())) return true;
    if (filter.kind === "needs" && (r.due || r.review)) return true;
    const mission = missionsById.get(r.mission);
    return !!mission && itemMatches(mission, filter);
  });
  const reviews = visibleRoutines.filter((r) => r.review);

  const sessLine = (x, indent, width, ref, mark = "") => push(`${indent}${mark}${pad(x.archived ? "archived" : word(x.status), 8)} ${pad(x.title || x.id, width)} ${x.provider}${x.lastActivity ? ` · ${ago(x.lastActivity, now)}` : ""}`, ref);

  const why = (lead, r) => pad(`${lead}${String(r.text).replace(/\s+/g, " ")}`, WHY_W).trimEnd();

  // One level of subtasks (children of `parent`, -1 = top): open ones in file order, then the
  // last DONE_SHOWN closed ones; earlier closed ones fold behind "N earlier done" at the bottom.
  const subLevel = (it, ss, list, parent, ind, ref) => {
    const kids = list.filter((t) => t.parent === parent);
    const closed = kids.filter((t) => t.done);
    const cut = Math.max(0, closed.length - DONE_SHOWN);
    const earlier = closed.slice(0, cut);
    const groupKey = parent < 0 ? MORE_DONE : `${MORE_DONE}\u0000${list[parent].text}`;
    kids.filter((t) => !t.done).forEach((t) => subRow(it, ss, list, t, ind, ref));
    closed.slice(cut).forEach((t) => subRow(it, ss, list, t, ind, ref));
    if (earlier.length) {
      const showEarlier = groupOpen(it.id, groupKey, 3);
      push(`${ind}${showEarlier ? "▾" : "▸"} ${earlier.length} earlier done`, { ...ref, group: MORE_DONE, moreDoneOf: parent < 0 ? undefined : list[parent].text, dim: true });
      if (showEarlier) earlier.forEach((t) => subRow(it, ss, list, t, ind, ref));
    }
  };
  const subRow = (it, ss, list, t, ind, ref) => {
    const mine = ss.filter((x) => x.subtask === t.text);
    const kids = list.filter((k) => k.parent === t.index);
    const has = mine.length || kids.length;
    const so = has && isSubOpen(subKey(it.id, t.text));
    const hint = mine.length && !so ? `  · ${mine.length} session${mine.length > 1 ? "s" : ""}` : "";
    const head = `${ind}${!has ? " " : so ? "▾" : "▸"} ${pad(t.state || "", KW_W)} ${t.text}${hint}`;
    const count = kids.length ? `${kids.filter((k) => k.done).length}/${kids.length}` : "";
    // A counter sits in the missions' subtask column; long titles push it right, never cut.
    const row = count ? (head.length < 2 + TITLE_W ? `${head.padEnd(2 + TITLE_W)} ${count}` : `${head}  ${count}`) : head;
    const sref = { ...ref, sub: t.index, subText: t.text, subDone: t.done, subState: t.state, subParent: t.parent < 0 ? undefined : list[t.parent].text, dim: t.done, subSessions: mine.length, subKids: kids.length };
    push(...withLinks(row.padEnd(ROW_W), sref, t.links));
    const under = `${ind}  ${" ".repeat(KW_W + 1)}`;
    if (t.state === "BLOCKED" && t.reason) push(why(`${under}blocked by: `, t.reason), { ...sref, subWhy: true, dim: false, blocked: true });
    if (t.state === "FOLLOWING" && t.reason) push(why(`${under}waiting on: `, t.reason), { ...sref, subWhy: true, dim: true });
    if (!so) return;
    mine.forEach((x) => sessLine(x, under, 40, { kind: "session", id: x.id, provider: x.provider, parent: it.id, parentSub: t.text }));
    if (kids.length) subLevel(it, ss, list, t.index, `${ind}  `, ref);
  };

  const item = (it, ind, section) => {
    const closed = CLOSED.includes(it.state);
    // Keyword column at the start of every row, so a state change never moves the row.
    const label = `${pad(it.state, KW_W)} `;
    if (it.kind === "inbox") {
      push(...withLinks(`${ind}- ${label}${pad(showTitle(it), TITLE_W - label.length)}${cells("", "", "")}`, { kind: "inbox", key: it.key, head: true, dim: closed, section }, (it.jira || []).map((key) => ({ kind: "jira", key }))));
      return;
    }
    const subs = it.subtasks.total ? `${it.subtasks.done}/${it.subtasks.total}` : "";
    const waiting = it.sessions.filter((x) => !x.archived && ATTN.includes(x.status)).length;
    const need = waiting ? `${waiting} need${waiting > 1 ? "" : "s"} you` : "";
    const dot = it.sessions.some((x) => !x.archived && x.status === "unread") ? "●" : "";
    // Older snapshots have flat subtasks without index/parent: top level, in order.
    const list = (it.subtaskList || []).map((t, i) => ({ index: i, parent: -1, depth: 0, state: t.done ? "DONE" : null, ...t }));
    const known = new Set(list.map((t) => t.text));
    // Sessions keep the order in the mission file: you set it with Shift+Up/Down, and "o" opens the first.
    const ss = [...it.sessions];
    // A session linked to a subtask that no longer exists (renamed/removed) shows at mission level.
    const missionSessions = ss.filter((x) => !x.subtask || !known.has(x.subtask));
    const whyOf = it.state === "BLOCKED" ? it.blockedBy : it.state === "FOLLOWING" ? it.waitingOn : null;
    const hasChildren = list.length || ss.length || whyOf;
    const opened = hasChildren && isOpen(it.id);
    const ref = { kind: "mission", id: it.id };
    push(...withLinks(`${ind}${!hasChildren ? " " : opened ? "▾" : "▸"} ${label}${pad(showTitle(it), TITLE_W - label.length)}${cells(subs, dot, need)}`, { ...ref, head: true, dim: closed, section }, it.links));
    if (!opened) return;
    // Why it is blocked / what it waits on: the keyword says the state; the reason shows once
    // the mission is open (TAB). One line, cut to the grid; the mission file has the full reason.
    const whyLead = `${ind}${" ".repeat(2 + KW_W + 1)}`;
    if (it.state === "BLOCKED" && it.blockedBy) push(why(`${whyLead}blocked by: `, it.blockedBy), { ...ref, blocked: true });
    if (it.state === "FOLLOWING" && it.waitingOn) push(why(`${whyLead}waiting on: `, it.waitingOn), { ...ref, waiting: true, dim: true });
    if (missionSessions.length) {
      push(`${ind}    Sessions`, { ...ref, group: "sessions" });
      missionSessions.forEach((x) => sessLine(x, `${ind}      `, 40, { kind: "session", id: x.id, provider: x.provider, parent: it.id }));
    }
    if (list.length) {
      const subsOpen = groupOpen(it.id, SUBTASKS, 2);
      push(`${ind}    ${subsOpen ? "▾" : "▸"} Subtasks ${subs}`, { ...ref, group: SUBTASKS });
      if (subsOpen) subLevel(it, ss, list, -1, `${ind}      `, ref);
    }
    push("");
  };

  // 2. Attention queue: only approvals and questions. Grouped by mission, in the order the
  // missions appear below (sections, then hand-set order); sessions without a mission come last.
  // Sessions of one mission share a line ("1 approve · 2 answer"); TAB opens it. At most
  // ATTN_CAP lines show; the rest wait behind "N more". Only a text filter narrows it.
  const attention = snap.attention.map((a) => sessionsById.get(a.id)).filter((s) => s && (filter?.kind !== "text" || sessionMatches(s, filter)));
  push(`NEEDS YOU (${attention.length + reviews.length})`);
  const groups = [];
  const byMission = new Map();
  for (const s of attention) {
    const mid = s.missions?.[0];
    if (mid && byMission.has(mid)) { byMission.get(mid).sessions.push(s); continue; }
    const g = { mission: mid ? missionsById.get(mid) : null, mid, sessions: [s] };
    if (mid) byMission.set(mid, g);
    groups.push(g);
  }
  const pos = new Map();
  // Missions in the order the list below shows them; closed ones after.
  [...active.filter((x) => x.kind === "mission"), ...snap.missions.filter((m) => CLOSED.includes(m.state)).map((m) => ({ ...m, kind: "mission" })).sort(byOrder)]
    .forEach((m, i) => { if (!pos.has(m.id)) pos.set(m.id, i); });
  groups.sort((a, b) => (a.mid ? pos.get(a.mid) ?? 1e6 : 1e9) - (b.mid ? pos.get(b.mid) ?? 1e6 : 1e9));
  const single = (s, indent, withMission) => {
    const where = withMission ? (s.missions?.length ? `→ ${showTitle(missionsById.get(s.missions[0])) || s.missions[0]}` : s.suggested?.length ? `? ${showTitle(missionsById.get(s.suggested[0])) || s.suggested[0]}` : "") : "";
    return `${indent}${pad(word(s.status), 8)} ${pad(s.title, 44)} ${withMission ? pad(where, 36) + " " : ""}${s.provider} · ${ago(s.since, now)}`;
  };
  const shown = showAllAttention ? groups : groups.slice(0, ATTN_CAP);
  for (const g of shown) {
    if (g.sessions.length === 1 || !g.mid) {
      const s = g.sessions[0];
      push(single(s, "    ", true), { kind: "session", id: s.id, provider: s.provider, queue: true });
      continue;
    }
    const open = attnOpen.get(g.mid) || false;
    const counts = ATTN.map((st) => [st, g.sessions.filter((x) => x.status === st).length]).filter(([, n]) => n).map(([st, n]) => `${n} ${word(st)}`).join(" · ");
    push(`  ${open ? "▾" : "▸"} ${pad(g.mission ? showTitle(g.mission) : g.mid, 44)} ${counts}`, { kind: "attn-group", id: g.mid, head: true, sessions: g.sessions.map((x) => ({ provider: x.provider, id: x.id })) });
    if (open) g.sessions.forEach((s) => push(single(s, "      ", false), { kind: "session", id: s.id, provider: s.provider, queue: true, group: g.mid }));
  }
  const shownReviews = showAllAttention ? reviews : reviews.slice(0, Math.max(0, ATTN_CAP - shown.length));
  for (const r of shownReviews) {
    const review = r.review;
    const ref = { kind: "recurring-review", id: r.id, run: review.id, thread: review.thread, head: true };
    const links = review.thread ? [threadLink(review.thread)] : [];
    push(...withLinks(`    review   ${r.title}  ·  ${review.status} ${displayDate(review.at)}`, ref, links));
  }
  const needsCount = groups.length + reviews.length;
  if (needsCount > ATTN_CAP) push(`  ${showAllAttention ? "▾ show fewer" : `▸ ${needsCount - ATTN_CAP} more`}`, { kind: "toggle", which: "attn" });
  push("");

  // 3. One list of open work: missions, then inbox lines, in his order (or sorted by state).
  active.forEach((it) => item(it, "", "active"));
  if (active.length && lines[lines.length - 1] !== "") push("");
  if (visibleRoutines.length) {
    const due = visibleRoutines.filter((r) => r.due).length;
    const counts = [due ? `${due} due` : "", reviews.length ? `${reviews.length} to review` : ""].filter(Boolean).join(" · ");
    push(`${showRecurring ? "▾" : "▸"} RECURRING${counts ? ` (${counts})` : ""}`, { kind: "toggle", which: "recurring" });
    if (showRecurring) for (const r of visibleRoutines) {
      const manual = r.kind === "manual";
      const isOpen = openRecurring.get(r.id);
      const state = { unavailable: "UNKNOWN", interrupted: "ABORTED" }[r.status] || r.status?.toUpperCase();
      const status = manual ? (r.due ? "DUE" : "NEXT") : state;
      const next = r.next ? `  ·  ${manual && r.due ? "due" : "next"} ${displayDate(r.next)}` : "";
      const last = r.runs[0] && !manual ? `  ·  last ${displayDate(r.runs[0].at)}` : "";
      const mission = missionsById.get(r.mission);
      const links = r.thread ? [threadLink(r.thread)] : [];
      if (mission?.file) links.unshift({ kind: "note", label: "Mission", path: mission.file });
      push(...withLinks(`  ${isOpen ? "▾" : "▸"} ${pad(status, KW_W)} ${pad(manual ? "You" : "Codex", 5)} ${r.title}${last}${next}`,
        { kind: "recurring", id: r.id, head: true, mission: mission?.id, subText: r.subtask, thread: r.thread, due: r.due ? r.next : null, under: "recurring" },
        links));
      if (!isOpen) continue;
      if (!r.runs.length) push("    No recorded occurrences");
      for (const run of r.runs) {
        const runLinks = run.thread ? [threadLink(run.thread)] : [];
        if (run.url) runLinks.push({ kind: "web", label: "Completion evidence", url: run.url });
        push(...withLinks(`    ${displayDate(run.at)}  ${run.status}`,
          { kind: "recurring-run", id: `${r.id}:${run.id}`, routineId: r.id, thread: run.thread, url: run.url, dim: true },
          runLinks));
      }
    }
    push("");
  }
  // DONE / WONT: one foldable line; inside, missions open and navigate like the others.
  const closedItems = order(items.filter((i) => CLOSED.includes(i.state)));
  if (closedItems.length) {
    push(`${showDone ? "▾" : "▸"} DONE / WONT (${closedItems.length})`, { kind: "toggle", which: "done" });
    if (showDone) closedItems.forEach((it) => item(it, "  ", "closed"));
    if (lines[lines.length - 1] !== "") push("");
  }

  // 3. Unlinked sessions: only likely links are shown; the rest and archived ones fold away.
  const attentionIds = new Set(snap.attention.map((a) => a.id));
  const sOrder = sessionSort;
  const unlinked = snap.sessions.filter((s) => !s.missions?.length && !s.archived && !attentionIds.has(s.id) && sessionMatches(s, filter)).sort(sOrder);
  const suggestions = unlinked.filter((s) => s.suggested?.length && now - (s.lastActivity || 0) < SUGGEST_WINDOW_MS);
  const others = unlinked.filter((s) => !suggestions.includes(s));
  const archived = snap.sessions.filter((s) => s.archived && !s.missions?.length && (filter?.kind !== "text" || sessionMatches(s, filter))).sort(sOrder);
  const loose = (s, label, ref) => {
    const hint = s.suggested?.length ? `? ${showTitle(missionsById.get(s.suggested[0])) || s.suggested[0]}` : "";
    push(`  ${pad(label || word(s.status), 8)} ${pad(s.title, 44)} ${pad(hint, 36)} ${s.provider} · ${ago(s.lastActivity, now)}`, { kind: "session", id: s.id, provider: s.provider, archived: !!s.archived, ...ref });
  };
  if (suggestions.length) {
    push(`LINK SUGGESTIONS (${suggestions.length}, l to link)`);
    suggestions.forEach((s) => loose(s));
    push("");
  }
  const hid = snap.hidden ? snap.hidden.helper + snap.hidden.test : 0;
  push(`${showOthers ? "▾" : "▸"} ${others.length} other session${others.length === 1 ? "" : "s"}${hid ? `   (${hid} helper and test runs not shown)` : ""}`, { kind: "toggle", which: "others" });
  if (showOthers) others.forEach((s) => loose(s, null, { under: "others" }));
  push(`${showArchived ? "▾" : "▸"} ${archived.length} archived`, { kind: "toggle", which: "archived" });
  if (showArchived) archived.forEach((s) => loose(s, "archived", { under: "archived" }));
  return { text: lines.join("\n") + "\n", refs };
}

// ---------------------------------------------------------------- navigation helpers
const isHeading = (r) => !!r && (r.head || r.kind === "toggle");
// Parent line of the line at index i: session under a subtask -> subtask; anything inside a
// mission -> mission; a closed mission -> the DONE / WONT line; others/archived rows -> toggle.
function parentIndex(refs, i) {
  const r = refs[i];
  if (!r) return -1;
  if (r.routineId) return refs.findIndex((x) => x?.kind === "recurring" && x.id === r.routineId);
  if (r.kind === "session" && r.queue && r.group) return refs.findIndex((x) => x && x.kind === "attn-group" && x.id === r.group);
  if (r.kind === "session" && r.parentSub) return refs.findIndex((x) => x && x.kind === "mission" && x.id === r.parent && x.subText === r.parentSub);
  // A nested subtask (or its why-line) -> its parent subtask; a why-line of a top one -> that subtask.
  if (r.kind === "mission" && r.subWhy) return refs.findIndex((x) => x && x.kind === "mission" && x.id === r.id && x.subText === r.subText && !x.subWhy);
  if (r.kind === "mission" && r.subParent !== undefined) return refs.findIndex((x) => x && x.kind === "mission" && x.id === r.id && x.subText === r.subParent && !x.subWhy);
  if (r.kind === "session" && r.parent) return refs.findIndex((x) => x && x.head && x.kind === "mission" && x.id === r.parent);
  if (r.kind === "mission" && !r.head) return refs.findIndex((x) => x && x.head && x.kind === "mission" && x.id === r.id);
  if (r.head && r.section === "closed") return refs.findIndex((x) => x && x.kind === "toggle" && x.which === "done");
  if (r.under) return refs.findIndex((x) => x && x.kind === "toggle" && x.which === r.under);
  return -1;
}
const nextHeading = (refs, i, dir) => {
  for (let j = i + dir; j >= 0 && j < refs.length; j += dir) if (isHeading(refs[j])) return j;
  return -1;
};

const sameRef = (a, b) => !!a && !!b && a.kind === b.kind && (a.id ?? a.key ?? a.which) === (b.id ?? b.key ?? b.which)
  && a.subText === b.subText && a.group === b.group && a.moreDoneOf === b.moreDoneOf && !!a.subWhy === !!b.subWhy && a.parent === b.parent && a.parentSub === b.parentSub && !!a.head === !!b.head && !!a.queue === !!b.queue;

const HELP = `# Getting Things Done — keys

## Ctrl+C menu (anywhere except the terminal)

Press \`Ctrl+C\`, then a key. If you pause, a menu shows what each key does.

| Key | Outline | Mission file | Elsewhere |
|---|---|---|---|
| n | Next heading | | |
| p | Previous heading | Add progress | |
| u | Parent heading | | |
| s | | Add subtask | |
| f | Filter… | | |
| t | Set state | Set state | |
| Ctrl+C | Subtask DONE / open again | Subtask DONE / open again | |
| o | Open a link of this line (menu: ↑ ↓, Enter) | Open a link of this line | |
| l | Link session (to a subtask on a subtask line) | | |
| d | Delete mission / inbox item | | |
| h | History: pick any change (by anyone) to undo it | History of this mission | |
| a | Open the outline | Open the outline | Open the outline |
| c | Capture to inbox | Capture to inbox | Capture to inbox |
| ? | This help | This help | This help |

## Outline buffer (single keys)

| Key | Action |
|---|---|
| ↑ / ↓ | Move line by line |
| TAB | Open / close the mission, Subtasks line, subtask, "N earlier done" line or section under the cursor |
| Shift+TAB | Cycle the four fold levels below |
| Alt+1 / 2 / 3 / 4 | Fold everything to a level: missions only / missions open with Sessions (Subtasks folded) / Subtasks open (open ones, last 3 done) / earlier done open too |
| o | Open the mission's first session in its own app (on a session line: that session); clears its dot |
| RET | Open mission file; open a session in its own app (Codex, Claude desktop, Copilot chat); toggles a section line |
| i | Session details |
| g | Show updates waiting (↻ in the header) and refresh |
| c | Capture an inbox item (\`Title :tag:\` sets tags) |
| N | New mission |
| P | Promote inbox item to a mission |
| X | Delete mission (moved to .trash/, restorable) or inbox item |
| t | Set state (fast keys: i p f b l s d w); on a subtask, its keyword (o p f b d w; o = open) |
| S (or Ctrl+C s) | Toggle between state order (default) and your own order |
| Shift+← / Shift+→ | Previous / next state. In state order, the row moves to its new state. On a subtask: open → INPROGRESS → FOLLOWING → BLOCKED → DONE (BLOCKED, FOLLOWING, WONT ask why) |
| Alt+→ / Alt+← | Subtask (with its children) under the one above / up one level |
| Alt+Enter | New subtask after the one under the cursor, same level |
| Shift+↑ / Shift+↓ (or Alt+↑ / Alt+↓) | Move what is under the cursor: a mission or inbox item in the list (sorted by state: among its own state), a session in its mission or subtask, an open subtask among its open siblings, with its children |
| Cmd+Z / Ctrl+Z (or Ctrl+/) | Undo your latest change to the work items; again goes one further back. Agents' later changes to other lines stay |
| Shift+Cmd+Z / Ctrl+Shift+Z | Redo your latest undo |
| p | Add a progress line |
| s | Add a subtask |
| a | Mark a session as read (clears its dot or its answer) |
| l | Link a session to a mission; on a subtask line, link a session to that subtask |
| u | Unlink session (unarchive if archived) |
| x | Archive the session under the cursor (also in Codex for Codex threads) |
| r | Resume session in its original client |
| D / U / Z | Show / hide DONE and WONT / other sessions / archived sessions |
| b | Board view |

o opens a mission's first session: put the one you follow on top with Shift+↑. Sweep the list top to bottom and press o where you see a ●.
Order is priority: the top of each section matters most. Move items with Shift+↑ / Shift+↓.
Links: a line ending in \`↗ N\` has N links (PRs, Jira issues, Teams messages, notes). Hover it to see them, or press \`Ctrl+C o\`. Agents add them with \`aw ref <mission> <url> [--subtask "<text>"]\`; Jira keys in the text link through the \`agenticWork.jiraUrl\` setting.
NEEDS YOU only lists sessions stopped on you: approve (a permission is waiting) and answer (the agent asked you something, with a question tool or in plain text). It follows the order of the missions below; sessions without a mission come last. Sessions of one mission share a line (TAB opens it, a marks them all as read); after 5 lines the rest wait behind "N more". While you look at the outline, new lines never push it around: the header shows "↻ N new · g to show".
A finished turn that asks nothing is not urgent: it shows a ● on its session and on its mission line until you open it (RET) or press a.
BLOCKED comes first, above NEEDS YOU, and only when something is blocked; each blocked mission shows why under its title ("blocked by: …"), from the reason given when it moved to BLOCKED. FOLLOWING missions show what they wait on ("waiting on: …") the same way.
Session status: approve · answer (need you, coloured) · ● unread · running · idle · offline.
Agents link a session to a subtask with \`aw link <mission> --subtask "<text>"\`.
`;

module.exports = { render, showTitle, sameRef, parentIndex, nextHeading, isHeading, subKey, MORE_DONE, SUBTASKS, HELP, SECTION_ORDER, DEFAULT_SORT_BY_STATE, STATUS_LABEL, STATUS_WORD, ATTN, filterLabel };
