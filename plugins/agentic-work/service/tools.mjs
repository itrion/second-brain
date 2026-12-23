// Agent-facing work tools, shared by the MCP server (mcp.mjs) and the `aw` CLI (cli.mjs),
// so both paths make exactly the same service calls with the same attribution.
import { STATES } from "./core.mjs";
import { NAMING_POLICY } from "./naming.mjs";

const S = (props, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const str = (description) => ({ type: "string", description });
const SESSION = {
  provider: { type: "string", enum: ["claude", "codex", "copilot"], description: "Your provider, for attribution." },
  session_id: str("Your own session/thread id, if you know it. Used to attribute the change to this session."),
};
const MISSION = str("Mission id (folder name), from work_list.");
// Every tool that writes a title carries the naming policy, so an agent sees it at the moment it names work.
export const TITLE_TOOLS = ["work_create_mission", "work_add_subtask", "work_rename_subtask", "work_capture"];
const titled = (description) => `${description}\n\nTitle rules:\n${NAMING_POLICY}`;

// svc(): Promise<Connection>; client(): default actor name when no session is known.
export function makeTools(svc, client = () => "agent") {
  const actorFor = (a) => (a.session_id ? `${a.provider || client()}:${String(a.session_id).slice(0, 8)}` : client());
  const update = async (a, op) => (await svc()).request("work/update", { target: { kind: "mission", id: a.mission }, op, actor: actorFor(a) });
  return [
    { name: "work_list", description: "List active work items: missions (with state and linked sessions; listed in Johan's order, top = most important) and inbox items. Call this first to find the mission you are working on.", inputSchema: S({ include_done: { type: "boolean" } }), run: async (a) => {
      const snap = await (await svc()).request("work/snapshot", {});
      const keep = (s) => a.include_done || !["DONE", "WONT"].includes(s);
      return {
        missions: snap.missions.filter((m) => keep(m.state)).sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity)).map((m) => ({ id: m.id, title: m.title, state: m.state, jira: m.jira, tags: m.tags, subtasks: m.subtasks, sessions: m.sessions.length })),
        inbox: snap.inbox.filter((i) => keep(i.state)).map((i) => ({ title: i.title, state: i.state })),
      };
    } },
    { name: "work_get", description: "Read a mission's full Markdown (frontmatter, notes, subtasks, progress).", inputSchema: S({ mission: MISSION }, ["mission"]), run: async (a) => (await (await svc()).request("work/getMission", { mission: a.mission })).text },
    { name: "work_find_for_session", description: "Find the mission(s) linked to, or suggested for, a session (by Jira key, branch or folder).", inputSchema: S({ session_id: str("Session/thread id.") }, ["session_id"]), run: async (a) => {
      const conn = await svc();
      const r = await conn.request("work/resolveSession", { id: a.session_id });
      const want = r ? r.id : a.session_id;
      const snap = await conn.request("work/snapshot", {});
      const s = snap.sessions.find((x) => x.id === want || x.id.startsWith(want));
      if (!s) return { linked: [], suggested: [], note: "session not found in the local index yet" };
      return { linked: s.missions, suggested: s.suggested, status: s.status };
    } },
    { name: "work_link_session", description: "Link your session to a mission so its progress and attention show up there. If the session works on one specific subtask, pass `subtask` (part of its text); calling again with another subtask moves it.", inputSchema: S({ mission: MISSION, subtask: str("Optional: the subtask this session works on (part of its text)."), ...SESSION }, ["mission", "session_id"]), run: async (a) => (await svc()).request("work/linkSession", { mission: a.mission, provider: a.provider, id: a.session_id, ...(a.subtask !== undefined ? { subtask: a.subtask } : {}), actor: actorFor(a) }) },
    { name: "work_unlink_session", description: "Remove a session from a mission (for a session linked by mistake).", inputSchema: S({ mission: MISSION, session_id: str("The linked session's id.") }, ["mission", "session_id"]), run: async (a) => (await svc()).request("work/unlinkSession", { mission: a.mission, id: a.session_id, actor: actorFor(a) }) },
    { name: "work_progress", description: "Append a one-line progress entry to a mission (what you did, a blocker, or the next action). Keep it short; put details in a note.", inputSchema: S({ mission: MISSION, text: str("One line."), ...SESSION }, ["mission", "text"]), run: (a) => update(a, { type: "appendProgress", text: a.text }) },
    { name: "work_set_state", description: `Change a mission's business state when the work itself progresses (e.g. PR opened -> FOLLOWING). Never use it to signal that you are waiting on the user; that is tracked automatically. States: ${STATES.join(", ")}.`, inputSchema: S({ mission: MISSION, state: { type: "string", enum: STATES }, note: str("Why. Required for BLOCKED, FOLLOWING and WONT (e.g. 'PR #123 opened, waiting on review')."), ...SESSION }, ["mission", "state"]), run: (a) => update(a, { type: "setState", state: a.state, note: a.note }) },
    { name: "work_add_subtask", description: titled("Add a subtask to a mission (an org-style heading; nest and set keywords in the outline). If it is about a PR, Jira issue or other page, pass its URL so the outline can link it."), inputSchema: S({ mission: MISSION, text: str("Subtask title: a concrete action and outcome in plain English (see the title rules)."), url: str("Optional link for this subtask (PR, Jira, Teams message, doc)."), ...SESSION }, ["mission", "text"]), run: (a) => update(a, { type: "addSubtask", text: a.text, ...(a.url ? { url: a.url } : {}) }) },
    { name: "work_rename_subtask", description: titled("Rename a subtask to make it clearer. Its state, links, child subtasks, linked sessions and history stay as they are, and the change is recorded in the mission's progress."), inputSchema: S({ mission: MISSION, text: str("The current subtask text (or a unique part of it)."), to: str("The new title."), ...SESSION }, ["mission", "text", "to"]), run: (a) => update(a, { type: "renameSubtask", text: a.text, to: a.to }) },
    { name: "work_add_link", description: "Attach a link (PR, Jira issue, Teams message, doc, or [label](note.md) for a file in the mission folder) to a mission, or to one of its subtasks. The outline shows it on that line.", inputSchema: S({ mission: MISSION, url: str("http(s) URL, or [label](file.md)."), subtask: str("Optional: the subtask it belongs to (part of its text)."), ...SESSION }, ["mission", "url"]), run: async (a) => (await svc()).request("work/addLink", { mission: a.mission, url: a.url, subtask: a.subtask, actor: actorFor(a) }) },
    { name: "work_set_subtask_state", description: `Set a subtask's keyword: ${["INPROGRESS", "FOLLOWING", "BLOCKED", "DONE", "WONT"].join(", ")}, or omit state for open. BLOCKED, FOLLOWING and WONT need a note saying why.`, inputSchema: S({ mission: MISSION, text: str("Part of the subtask text."), state: { type: "string", enum: ["INPROGRESS", "FOLLOWING", "BLOCKED", "DONE", "WONT"] }, note: str("Why (required for BLOCKED, FOLLOWING, WONT)."), ...SESSION }, ["mission", "text"]), run: (a) => update(a, { type: "setSubtaskState", text: a.text, state: a.state || null, note: a.note }) },
    { name: "work_check_subtask", description: "Mark a mission subtask DONE (or open again with done=false), matched by text.", inputSchema: S({ mission: MISSION, text: str("Part of the subtask text."), done: { type: "boolean", default: true }, ...SESSION }, ["mission", "text"]), run: (a) => update(a, { type: "checkSubtask", text: a.text, done: a.done !== false }) },
    { name: "work_write_note", description: "Write a Markdown note or evidence file inside the mission folder (investigation notes, review report, RCA draft). Overwrites a note with the same name.", inputSchema: S({ mission: MISSION, name: str("File name, e.g. review-pr-3003.md."), content: str("Markdown content."), ...SESSION }, ["mission", "name", "content"]), run: async (a) => (await svc()).request("work/writeNote", { mission: a.mission, name: a.name, content: a.content, actor: actorFor(a) }) },
    { name: "work_create_mission", description: titled("Create a new mission. Use it whenever no existing mission clearly matches the task (check work_find_for_session / work_list first, so you don't duplicate one). Returns the new mission id; link your session to it afterwards."), inputSchema: S({ title: str("Mission title in plain English, without the issue key (see the title rules)."), jira: str("Jira key, if known (e.g. ABC-123456). Put it here, not in the title."), state: { type: "string", enum: STATES }, ...SESSION }, ["title"]), run: async (a) => (await svc()).request("work/createMission", { title: a.title, jira: a.jira || (a.title.match(/\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/) || [null])[0], state: a.state || "INBOX", actor: actorFor(a) }) },
    { name: "work_undo", description: "Undo your own latest change to the work items (each call goes one change further back), or redo your latest undo. Pass `version` (from work_history) to undo one specific change, whoever made it. Later changes to other lines are kept.", inputSchema: S({ redo: { type: "boolean", default: false }, version: str("A version id from work_history."), ...SESSION }), run: async (a) => (await svc()).request("work/undo", { redo: !!a.redo, version: a.version, actor: actorFor(a) }) },
    { name: "work_history", description: "List recent changes to the work items (newest first): who, what kind, which file, and the lines added or removed. Optionally for one mission.", inputSchema: S({ mission: MISSION, limit: { type: "number", default: 30 } }), run: async (a) => (await svc()).request("work/history", { mission: a.mission, limit: a.limit || 30 }) },
    { name: "work_capture", description: titled("Capture a new small item in the inbox (something you noticed that is out of scope)."), inputSchema: S({ title: str("One line, written as a title (see the title rules)."), ...SESSION }, ["title"]), run: async (a) => (await svc()).request("work/capture", { title: a.title, actor: actorFor(a) }) },
  ];
}
