// Board view: same snapshot as the outline, grouped in state columns.
// Keyboard: arrows move focus, Shift+←/→ move the card to the previous/next column,
// Shift+↑/↓ move a card up / down (the order is the priority), Enter opens. Mouse: drag between columns, double-click opens.
const vscode = require("vscode");
const crypto = require("crypto");

const COLUMNS = ["INBOX", "NEXT", "INPROGRESS", "FOLLOWING", "BLOCKED", "LATER", "DONE"];
let panel = null;
let actions = null;
let last = null;

function init(context, a) {
  actions = a;
  context.subscriptions.push({ dispose: () => panel?.dispose() });
}

function cards(snap) {
  const sessions = new Map(snap.sessions.map((s) => [s.id, s]));
  return [
    ...snap.missions.map((m) => ({
      ref: { kind: "mission", id: m.id }, title: require("./outline").showTitle(m), state: m.state, rank: m.order ?? 1e9, jira: m.jira,
      unread: m.unread,
      subtasks: m.subtasks, attention: m.attention,
      sessions: m.sessions.map((s) => ({ provider: s.provider, status: s.status, title: sessions.get(s.id)?.title || s.title })),
      progress: m.lastProgress,
    })),
    ...snap.inbox.map((i) => ({ ref: { kind: "inbox", key: i.key }, title: i.title, state: i.state, rank: 2e9 + (i.line || 0), jira: i.jira, inbox: true, sessions: [] })),
  ].map((c) => ({ ...c, column: c.state === "WONT" ? "DONE" : c.state === "SOME_DAY" ? "LATER" : c.state }));
}

function open(snap) {
  last = snap;
  if (panel) { panel.reveal(); return update(snap); }
  panel = vscode.window.createWebviewPanel("agenticWork.board", "Agentic Work — Board", vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
  panel.onDidDispose(() => { panel = null; });
  panel.webview.onDidReceiveMessage((m) => {
    if (m.type === "open") actions.open(m.ref);
    if (m.type === "setState") actions.setState(m.ref, m.state);
    if (m.type === "move") actions.move(m.ref, m.dir);
  });
  panel.webview.html = html();
  update(snap);
}

function update(snap) {
  last = snap;
  if (panel) panel.webview.postMessage({ type: "data", columns: COLUMNS, cards: cards(snap), attention: snap.attention.length });
}

function html() {
  const nonce = crypto.randomBytes(16).toString("base64");
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); color: var(--vscode-foreground); margin: 0; padding: 8px; }
  header { display:flex; gap:16px; align-items:baseline; margin-bottom:8px; color: var(--vscode-descriptionForeground); }
  header b { color: var(--vscode-foreground); }
  .board { display:flex; gap:8px; align-items:flex-start; overflow-x:auto; }
  .col { flex: 1 0 210px; max-width: 320px; background: var(--vscode-sideBar-background); border:1px solid var(--vscode-panel-border); border-radius:4px; padding:6px; min-height: 60vh; }
  .col.drop { outline: 2px dashed var(--vscode-focusBorder); }
  .col h2 { font-size: 0.85em; letter-spacing: .05em; margin: 2px 4px 8px; color: var(--vscode-descriptionForeground); }
  .card { background: var(--vscode-editor-background); border:1px solid var(--vscode-panel-border); border-radius:4px; padding:6px 8px; margin-bottom:6px; cursor:grab; }
  .card:focus { outline: 2px solid var(--vscode-focusBorder); }
  .card.attn { border-left: 3px solid var(--vscode-editorWarning-foreground); }
  .card .t { font-weight: 600; }
  .meta { font-size: .85em; color: var(--vscode-descriptionForeground); margin-top:3px; display:flex; gap:8px; flex-wrap:wrap; }
  .dot { color: var(--vscode-textLink-foreground); }
  .s { font-size:.8em; padding:0 4px; border-radius:3px; border:1px solid var(--vscode-panel-border); }
  .needs-approval, .needs-input { color: var(--vscode-editorError-foreground); } .unread { color: var(--vscode-textLink-foreground); } .running { color: var(--vscode-testing-iconPassed); }
  .prog { font-size:.8em; color: var(--vscode-descriptionForeground); margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
</style></head><body>
<header><b>Board</b><span id="attn"></span><span>←↑↓→ move · Shift+←/→ change state · Shift+↑/↓ move up / down · Enter open · drag to move</span></header>
<div class="board" id="board"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let data = { columns: [], cards: [] }, focusKey = vscode.getState()?.focusKey || null;
const keyOf = (r) => r.kind + ":" + (r.id || r.key);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
const LABEL = { "needs-approval":"approve", "needs-input":"answer", unread:"●", running:"running", idle:"idle", offline:"offline", unknown:"?" };
function draw() {
  document.getElementById("attn").textContent = data.attention ? "⚑ " + data.attention + " waiting on you" : "";
  const b = document.getElementById("board");
  b.innerHTML = data.columns.map((col) => {
    const cs = data.cards.filter((c) => c.column === col).sort((a, z) => a.rank - z.rank);
    return '<div class="col" data-col="' + col + '"><h2>' + col + ' (' + cs.length + ')</h2>' + cs.map((c) =>
      '<div class="card' + (c.attention ? ' attn' : '') + '" tabindex="0" draggable="true" data-key="' + esc(keyOf(c.ref)) + '">' +
      '<div class="t">' + esc(c.title) + (c.unread ? ' <span class="dot">●</span>' : '') + '</div>' +
      '<div class="meta">' + (c.inbox ? '<span>inbox</span>' : '') + (c.jira?.length ? '<span>' + esc(c.jira.join(", ")) + '</span>' : '') +
      (c.subtasks?.total ? '<span>' + c.subtasks.done + '/' + c.subtasks.total + '</span>' : '') +
      c.sessions.map((s) => '<span class="s ' + s.status + '" title="' + esc(s.title) + '">' + s.provider + ' ' + LABEL[s.status] + '</span>').join('') + '</div>' +
      (c.progress ? '<div class="prog">' + esc(c.progress) + '</div>' : '') + '</div>').join('') + '</div>';
  }).join('');
  const f = focusKey && b.querySelector('[data-key="' + CSS.escape(focusKey) + '"]');
  (f || b.querySelector(".card"))?.focus();
}
const cardByKey = (k) => data.cards.find((c) => keyOf(c.ref) === k);
const setFocus = (el) => { if (!el) return; el.focus(); focusKey = el.dataset.key; vscode.setState({ focusKey }); };
document.addEventListener("focusin", (e) => { if (e.target.classList?.contains("card")) { focusKey = e.target.dataset.key; vscode.setState({ focusKey }); } });
document.addEventListener("keydown", (e) => {
  const el = document.activeElement;
  if (!el?.classList.contains("card")) return;
  const card = cardByKey(el.dataset.key);
  const col = el.parentElement, cols = [...document.querySelectorAll(".col")], ci = cols.indexOf(col);
  const inCol = [...col.querySelectorAll(".card")], ri = inCol.indexOf(el);
  if (e.key === "Enter") return vscode.postMessage({ type: "open", ref: card.ref });
  if (e.shiftKey && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
    const next = data.columns[ci + (e.key === "ArrowRight" ? 1 : -1)];
    if (next) vscode.postMessage({ type: "setState", ref: card.ref, state: next });
    return e.preventDefault();
  }
  if (e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    vscode.postMessage({ type: "move", ref: card.ref, dir: e.key === "ArrowUp" ? -1 : 1 });
    return e.preventDefault();
  }
  if (e.key === "ArrowDown") setFocus(inCol[ri + 1]);
  if (e.key === "ArrowUp") setFocus(inCol[ri - 1]);
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    for (let j = ci + (e.key === "ArrowRight" ? 1 : -1); j >= 0 && j < cols.length; j += e.key === "ArrowRight" ? 1 : -1) {
      const cs = cols[j].querySelectorAll(".card");
      if (cs.length) { setFocus(cs[Math.min(ri, cs.length - 1)]); break; }
    }
  }
  if (e.key.startsWith("Arrow")) e.preventDefault();
});
document.addEventListener("dblclick", (e) => { const el = e.target.closest(".card"); if (el) vscode.postMessage({ type: "open", ref: cardByKey(el.dataset.key).ref }); });
document.addEventListener("dragstart", (e) => { const el = e.target.closest(".card"); if (el) e.dataTransfer.setData("text/plain", el.dataset.key); });
document.addEventListener("dragover", (e) => { const col = e.target.closest(".col"); if (col) { e.preventDefault(); col.classList.add("drop"); } });
document.addEventListener("dragleave", (e) => e.target.closest?.(".col")?.classList.remove("drop"));
document.addEventListener("drop", (e) => {
  const col = e.target.closest(".col"); if (!col) return;
  e.preventDefault(); col.classList.remove("drop");
  const card = cardByKey(e.dataTransfer.getData("text/plain"));
  if (card && card.column !== col.dataset.col) { focusKey = keyOf(card.ref); vscode.postMessage({ type: "setState", ref: card.ref, state: col.dataset.col }); }
});
window.addEventListener("message", (e) => { if (e.data.type === "data") { data = e.data; draw(); } });
</script></body></html>`;
}

module.exports = { init, open, update, cards, COLUMNS };
