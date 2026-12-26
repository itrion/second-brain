// End-to-end self-test, run inside an isolated VS Code instance (test/run-vscode-e2e.sh).
// Drives the real outline commands and a real agent path (MCP process -> service -> buffer).
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn } = require("child_process");
const { SUBTASKS } = require("./outline");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run({ vscode, root, commands, call, board, getSnap, getRefs, OUTLINE_URI, serviceDir, getMenu }) {
  const result = { steps: {}, ok: false };
  const step = (name, ok, detail) => { result.steps[name] = { ok: !!ok, ...(detail ? { detail } : {}) }; };
  const until = async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 100) { const v = fn(); if (v) return v; await sleep(100); } return null; };
  const cursorOn = async (pred) => {
    const ed = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === OUTLINE_URI.toString());
    await vscode.window.showTextDocument(ed.document, ed.viewColumn);
    const line = await until(() => { const i = getRefs().findIndex((r) => r && pred(r)); return i >= 0 ? i + 1 : null; });
    if (!line) throw new Error("outline line not found");
    const pos = new vscode.Position(line - 1, 2);
    vscode.window.activeTextEditor.selection = new vscode.Selection(pos, pos);
    await sleep(50);
  };

  // A real agent: the MCP server as a child process.
  const mcp = spawn(process.env.AGENTIC_NODE || "node", [path.join(serviceDir, "mcp.mjs"), "--root", root], { env: process.env, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  readline.createInterface({ input: mcp.stdout }).on("line", (l) => { try { const m = JSON.parse(l); waiting.get(m.id)?.(m); } catch {} });
  let rid = 0;
  const rpc = (method, params) => new Promise((resolve) => { const i = ++rid; waiting.set(i, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
  const tool = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); if (r.result?.isError) throw new Error(r.result.content[0].text); return r.result.content[0].text; };

  try {
    await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "codex-mcp-client", version: "x" }, capabilities: {} });

    // 1. Outline opens and shows the fake session, whose turn ends with a question (needs you).
    await commands.openOutline();
    const outline = await until(() => vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === OUTLINE_URI.toString()));
    await until(() => getSnap().sessions.length);
    step("outlineOpens", outline && outline.document.languageId === "agentic-outline" && outline.document.getText().includes("NEEDS YOU (1)"), outline?.document.getText().split("\n").slice(3, 5).join(" | "));
    step("defaultStateOrder", outline?.document.lineAt(0).text.includes("sorted: state"));

    // 2. An agent captures an inbox item; it appears in the outline.
    await tool("work_capture", { title: "Fix json block ABC-436412" });
    const inbox = await until(() => getSnap().inbox.find((i) => i.title.includes("json block")));
    // The outline holds back new lines while it is on screen: the header says so, g shows them.
    const held = await until(() => /↻ .* g to show/.test(outline.document.lineAt(0).text) || outline.document.getText().includes("Fix json block"), 3000);
    const heldBack = !!held && !outline.document.getText().includes("Fix json block");
    await commands.refresh();
    step("agentCapture", inbox && (await until(() => outline.document.getText().includes("Fix json block"))), { heldBackUntilG: heldBack });

    // 3. P on the inbox line promotes it to a mission (key-driven).
    await cursorOn((r) => r.kind === "inbox");
    await commands.promote();
    const mission = await until(() => getSnap().missions.find((m) => m.title.includes("json block")));
    step("promote", mission && mission.state === "INBOX" && mission.jira.includes("ABC-436412"));

    // 4. Shift+→ moves INBOX -> INPROGRESS; Shift+↓ moves it below the next INPROGRESS mission
    // (order is set by hand). The cursor stays on the item.
    const other = await call("work/createMission", { title: "Second mission", state: "INPROGRESS" });
    await until(() => getSnap().missions.find((m) => m.id === other.id));
    await commands.refresh();
    await until(() => getRefs().some((r) => r && r.head && r.id === mission.id));
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.head);
    await commands.stateNext();
    const nowIn = !!(await until(() => getSnap().missions.find((m) => m.id === mission.id).state === "INPROGRESS"));
    await sleep(300);
    await commands.refresh();
    const headLine = (id) => getRefs().findIndex((r) => r && r.head && r.kind === "mission" && r.id === id);
    const aboveBefore = !!(await until(() => headLine(mission.id) >= 0 && headLine(other.id) >= 0 && headLine(mission.id) < headLine(other.id), 3000));
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.head);
    await commands.moveDown();
    const moved = await until(() => headLine(mission.id) > headLine(other.id));
    // The cursor travels with the moved heading (not left on the line it used to occupy).
    const follows = !!(await until(() => vscode.window.activeTextEditor.selection.active.line === headLine(mission.id), 3000));
    await commands.moveUp();
    const back = await until(() => headLine(mission.id) < headLine(other.id));
    const followsUp = !!(await until(() => vscode.window.activeTextEditor.selection.active.line === headLine(mission.id), 3000));
    step("stateAndMoveKeys", nowIn && aboveBefore && !!moved && follows && !!back && followsUp, { nowIn, aboveBefore, moved: !!moved, follows, back: !!back, followsUp });

    // 5. The fake Codex session (branch has ABC-436412) is suggested for the new mission; link it.
    const sess = await until(() => getSnap().sessions.find((s) => s.suggested?.includes(mission.id)));
    step("suggestByJira", !!sess, sess && { id: sess.id, status: sess.status });
    if (sess) await call("work/linkSession", { mission: mission.id, provider: sess.provider, id: sess.id });
    const linked = await until(() => getSnap().missions.find((m) => m.id === mission.id && m.attention === 1));
    step("linkedShowsAttention", !!linked);

    // 6. Open the mission, type without saving; the agent updates it meanwhile.
    const file = path.join(root, "missions", mission.id, "mission.md");
    const doc = await vscode.workspace.openTextDocument(file);
    const ed = await vscode.window.showTextDocument(doc);
    await sleep(300);
    await ed.edit((b) => b.insert(new vscode.Position(doc.lineCount - 1, 0), "Johan: thinking about the parser…\n"));
    await tool("work_progress", { mission: mission.id, text: "Reproduced the bug", provider: "codex", session_id: sess?.id });
    await tool("work_set_state", { mission: mission.id, state: "FOLLOWING", note: "PR opened" });
    await tool("work_add_subtask", { mission: mission.id, text: "Add regression test" });
    const t = doc.getText();
    step("agentEditsLiveBuffer", t.includes("Johan: thinking") && t.includes("Reproduced the bug") && t.includes("state: FOLLOWING") && t.includes("- Add regression test") && doc.isDirty,
      { diskHasHumanText: fs.readFileSync(file, "utf8").includes("Johan: thinking") });
    // Ctrl+C Ctrl+C on the subtask line toggles it (org-style).
    const subLine = doc.getText().split("\n").findIndex((l) => l.includes("Add regression test"));
    ed.selection = new vscode.Selection(new vscode.Position(subLine, 0), new vscode.Position(subLine, 0));
    await commands.toggleCheckbox();
    await doc.save();
    const disk = fs.readFileSync(file, "utf8");
    step("saveHasEverything", ["Johan: thinking", "Reproduced the bug", "state: FOLLOWING", "- DONE Add regression test"].every((s) => disk.includes(s)));

    // 7. 'a' on the session line in the outline acknowledges it; attention clears.
    await commands.openOutline();
    await cursorOn((r) => r.kind === "session");
    await commands.ack();
    const cleared = await until(() => getSnap().attention.length === 0);
    step("ackClearsAttention", !!cleared);

    // 7b. TAB opens the mission (subtasks show); Ctrl+C Ctrl+C unticks; C-c u goes back to the mission; TAB closes it.
    const curLine = () => vscode.window.activeTextEditor.selection.active.line;
    await commands.refresh(); // g: show whatever arrived while the outline was on screen
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.head);
    await commands.cycleFold();
    // Subtasks stay folded on their own line; TAB on it opens them.
    const subsLine = await until(() => /^ {4}▸ Subtasks \d+\/\d+$/m.test(outline.document.getText()));
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.group === SUBTASKS);
    await commands.cycleFold();
    const shown = !!subsLine && await until(() => /DONE +Add regression test/.test(outline.document.getText()));
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.subText === "Add regression test");
    await commands.toggleCheckbox();
    const unticked = await until(() => getSnap().missions.find((m) => m.id === mission.id).subtasks.done === 0);
    await sleep(100);
    commands.headingParent();
    const onHead = getRefs()[curLine()]?.head && getRefs()[curLine()]?.id === mission.id;
    await commands.cycleFold();
    const folded = await until(() => !outline.document.getText().includes("Add regression test"));
    step("tabFoldsSubtasks", !!shown && !!unticked && onHead && !!folded, { shown: !!shown, unticked: !!unticked, onHead, folded: !!folded });

    // 7c. A session linked to a subtask shows under it: "· 1 session", TAB on the subtask reveals it.
    await call("work/linkSession", { mission: mission.id, provider: sess.provider, id: sess.id, subtask: "regression" });
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.head);
    await commands.cycleFold();
    await until(() => getRefs().some((r) => r && r.id === mission.id && r.group === SUBTASKS));
    if (!outline.document.getText().includes("Add regression test")) {
      await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.group === SUBTASKS);
      await commands.cycleFold();
    }
    const hint = await until(() => outline.document.getText().includes("Add regression test  · 1 session"));
    await cursorOn((r) => r.subText === "Add regression test");
    await commands.cycleFold();
    const under = await until(() => getRefs().findIndex((r) => r && r.parentSub === "Add regression test" && r.id === sess.id) >= 0);
    await cursorOn((r) => r.parentSub === "Add regression test");
    commands.headingParent();
    const toSub = getRefs()[curLine()]?.subText === "Add regression test";
    commands.headingNext();
    const nextIsHeading = !!(getRefs()[curLine()]?.head || getRefs()[curLine()]?.kind === "toggle");
    step("subtaskSessionsAndNav", !!hint && !!under && toSub && nextIsHeading, { hint: !!hint, under: !!under, toSub, nextIsHeading });
    // Alt+1/2/3/4: fold everything to a level (2 keeps Subtasks folded, 3 opens them).
    await vscode.commands.executeCommand("agenticWork.foldToLevel", { level: 3 });
    const l3 = await until(() => outline.document.getText().includes("Add regression test"));
    await vscode.commands.executeCommand("agenticWork.foldToLevel", { level: 1 });
    const l1 = await until(() => !/^ {4}(Sessions|[▸▾] Subtasks)/m.test(outline.document.getText()));
    await vscode.commands.executeCommand("agenticWork.foldToLevel", { level: 2 });
    const l2 = await until(() => /^ {4}▸ Subtasks/m.test(outline.document.getText()) && !outline.document.getText().includes("Add regression test"));
    await vscode.commands.executeCommand("agenticWork.foldToLevel", { level: 4 });
    const l4 = await until(() => /^ {4}▾ Subtasks/m.test(outline.document.getText()));
    step("foldToLevel", !!l3 && !!l1 && !!l2 && !!l4, { l3: !!l3, l1: !!l1, l2: !!l2, l4: !!l4 });
    await vscode.commands.executeCommand("agenticWork.foldToLevel", { level: 3 });
    await until(() => outline.document.getText().includes("Add regression test"));

    // Shift+Up on an open subtask moves it above its open neighbour, and the cursor goes with it.
    await tool("work_add_subtask", { mission: mission.id, text: "Write docs" });
    await until(() => /^ +Write docs$/m.test(outline.document.getText()));
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.subText === "Write docs");
    await commands.moveUp();
    const firstOpen = () => (getSnap().missions.find((m) => m.id === mission.id).subtaskList || []).find((t) => !t.done)?.text;
    const subMoved = await until(() => firstOpen() === "Write docs");
    const subFollowed = await until(() => getRefs()[curLine()]?.subText === "Write docs" && outline.document.lineAt(curLine()).text.includes("Write docs"));
    step("moveSubtask", !!subMoved && !!subFollowed, { subMoved: !!subMoved, subFollowed: !!subFollowed });

    // Cmd+Z undoes that move; Shift+Cmd+Z redoes it.
    await vscode.commands.executeCommand("agenticWork.undo");
    const undoneMove = await until(() => firstOpen() === "Add regression test");
    await vscode.commands.executeCommand("agenticWork.redo");
    const redoneMove = await until(() => firstOpen() === "Write docs");
    step("undoRedo", !!undoneMove && !!redoneMove, { undoneMove: !!undoneMove, redoneMove: !!redoneMove });

    // v8: Alt+→ puts a subtask under the one above (the cursor follows), Alt+← brings it back;
    // Shift+→ gives it a keyword in the keyword column.
    const subOf = (text) => (getSnap().missions.find((m) => m.id === mission.id).subtaskList || []).find((t) => t.text === text);
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.subText === "Add regression test" && !r.subWhy);
    await commands.indentIn();
    const nested = await until(() => subOf("Add regression test")?.depth === 1 && subOf("Add regression test")?.parent === subOf("Write docs")?.index);
    const nestFollowed = await until(() => getRefs()[curLine()]?.subText === "Add regression test" && /^ {8}/.test(outline.document.lineAt(curLine()).text));
    await commands.indentOut();
    const outdented = await until(() => subOf("Add regression test")?.depth === 0);
    await cursorOn((r) => r.kind === "mission" && r.id === mission.id && r.subText === "Write docs");
    await commands.cycleState(1);
    const keyword = await until(() => subOf("Write docs")?.state === "INPROGRESS" && /^ +[▸▾ ] INPROGRESS Write docs/m.test(outline.document.getText()));
    step("nestAndKeyword", !!nested && !!nestFollowed && !!outdented && !!keyword, { nested: !!nested, nestFollowed: !!nestFollowed, outdented: !!outdented, keyword: !!keyword });

    // 7d. Ctrl+C prefix: a quick second key runs without a menu; a pause shows the menu.
    await vscode.window.showTextDocument(outline.document, outline.viewColumn);
    await cursorOn((r) => r.parentSub === "Add regression test");
    commands.prefix();
    await sleep(100);
    await commands.chord("u");
    await sleep(800);
    const noMenu = !getMenu() && getRefs()[curLine()]?.subText === "Add regression test";
    commands.prefix();
    const menu = await until(() => getMenu(), 3000);
    const keys = menu ? menu.items.map((i) => i.key) : [];
    menu?.qp.hide();
    // Filter through its menu.
    await commands.filterMenu();
    getMenu()?.items.find((i) => i.key === "n")?.run();
    getMenu()?.qp.hide();
    const filtered = await until(() => outline.document.lineAt(0).text.includes("filter: needs you"));
    await commands.filterMenu();
    getMenu()?.items.find((i) => i.key === "x")?.run();
    getMenu()?.qp.hide();
    const cleared2 = await until(() => !outline.document.lineAt(0).text.includes("filter"));
    step("ctrlCMenu", noMenu && ["n", "p", "u", "f", "C-c"].every((k) => keys.includes(k)) && keys.includes("s") && !!filtered && !!cleared2, { noMenu, keys, filtered: !!filtered, cleared: !!cleared2 });

    // 7e. A fast second key that beats the prefix context: in the outline it reaches its own
    // binding (s = add subtask) and must run C-c s (sort) instead; in a file it is typed and must
    // run the chord without being inserted.
    await vscode.window.showTextDocument(outline.document, outline.viewColumn);
    commands.prefix();
    await vscode.commands.executeCommand("agenticWork.subtask");
    const unsortedFast = await until(() => !outline.document.lineAt(0).text.includes("sorted: state"), 3000);
    commands.prefix();
    await vscode.commands.executeCommand("agenticWork.subtask");
    const sortedFast = await until(() => outline.document.lineAt(0).text.includes("sorted: state"), 3000);
    const wf = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(wf);
    const beforeType = wf.getText();
    commands.prefix();
    vscode.commands.executeCommand("type", { text: "h" }); // C-c h: history pick (not awaited: it waits for a pick)
    await sleep(500);
    const notTyped = wf.getText() === beforeType;
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    step("fastChord", !!sortedFast && !!unsortedFast && notTyped, { sortedFast: !!sortedFast, unsortedFast: !!unsortedFast, notTyped });

    // 7e. An agent attaches a PR link to a subtask: the line ends in "↗ 1" and hovering it shows the PR.
    await tool("work_add_link", { mission: mission.id, subtask: "regression", url: "https://github.com/o/web-app/pull/3021" });
    await until(() => getSnap().missions.find((m) => m.id === mission.id)?.subtaskList?.some((t) => t.links?.length));
    await commands.refresh();
    const markLine = await until(() => { const i = getRefs().findIndex((r) => r && r.subText === "Add regression test" && r.links?.length); return i >= 0 ? i + 1 : null; });
    let hoverText = "";
    if (markLine) {
      const r = getRefs()[markLine - 1];
      const hovers = await vscode.commands.executeCommand("vscode.executeHoverProvider", outline.document.uri, new vscode.Position(markLine - 1, r.linkCol + 1));
      hoverText = (hovers || []).flatMap((h) => h.contents.map((c) => c.value || String(c))).join(" ");
    }
    step("linkMarkerAndHover", !!markLine && /↗ 1$/.test(outline.document.lineAt(markLine - 1).text) && hoverText.includes("PR 3021") && hoverText.includes("git-pull-request"), { markLine, hoverText: hoverText.slice(0, 200) });

    // A routine gets one folded heading and can be completed using the normal outline chord.
    await call("work/setRecurring", { id: "stock", kind: "manual", title: "Review stock", firstDue: "2026-01-05", every: 7 });
    await commands.openOutline();
    await commands.refresh();
    const recurringFolded = await until(() => /▸ RECURRING \(1 due\)/.test(outline.document.getText()));
    await cursorOn((r) => r.kind === "toggle" && r.which === "recurring");
    await commands.cycleFold();
    await cursorOn((r) => r.kind === "recurring" && r.id === "stock");
    await commands.toggleCheckbox();
    const recurringComplete = await until(() => /NEXT +You +Review stock/.test(outline.document.getText()));
    await cursorOn((r) => r.kind === "recurring" && r.id === "stock");
    await commands.cycleFold();
    const recurringHistory = await until(() => getRefs().some((r) => r?.kind === "recurring-run" && r.routineId === "stock"));
    step("recurringOutline", recurringFolded && recurringComplete && recurringHistory);

    // 8. Board opens with the mission in the FOLLOWING column.
    board.open(getSnap());
    const cards = board.cards(getSnap());
    step("board", cards.some((c) => c.ref.id === mission.id && c.column === "FOLLOWING"));

    // 9. Change log has actors for both humans and agents.
    const log = fs.readFileSync(path.join(root, ".changes.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    step("changeLog", log.some((e) => e.actor === "human") && log.some((e) => e.actor.startsWith("codex")), log.map((e) => `${e.actor}:${e.kind}:${e.via}`));
    result.finalMission = disk;
    result.ok = Object.values(result.steps).every((s) => s.ok);
  } catch (e) {
    result.error = String(e.stack || e);
    try { result.outline = vscode.window.visibleTextEditors.find((x) => x.document.uri.toString() === OUTLINE_URI.toString())?.document.getText(); } catch {}
  }
  mcp.stdin.end();
  fs.writeFileSync(process.env.AGENTIC_WORK_SELFTEST, JSON.stringify(result, null, 2));
  try { await call("work/shutdown", {}); } catch {}
  await vscode.commands.executeCommand("workbench.action.quit");
}

module.exports = { run };
