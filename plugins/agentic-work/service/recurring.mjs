import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parseYamlSubset, serializeFrontmatter, splitFrontmatter } from "./core.mjs";

const DAY = 86_400_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RUN_STATES = { completed: "completed", failed: "failed", in_progress: "running", running: "running", no_update: "completed", interrupted: "interrupted" };

export function localDate(ms = Date.now()) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
}

export function parseRecurring(text) {
  const { fm, body } = splitFrontmatter(text);
  const data = fm ? parseYamlSubset(fm) : {};
  return { data, body, routines: Array.isArray(data.routines) ? data.routines : [], completions: Array.isArray(data.completions) ? data.completions : [] };
}

export function recurringEdit(text, change) {
  const { data, body } = parseRecurring(text);
  if (!change) return [];
  return [{ start: 0, end: text.length, newText: serializeFrontmatter({ ...data, ...change }) + (body || "\n# Recurring work\n") }];
}

export function routineDefinition(input, mission, subtask, schedule) {
  const { id, kind } = input;
  if (typeof id !== "string" || !ID.test(id)) throw new Error("use a recurring item id made of letters, numbers, dashes or underscores");
  if (input.dedicated && (!mission || subtask)) throw new Error("a dedicated recurring mission needs a mission link without a subtask");
  const title = (input.title || schedule?.name || "").trim();
  if (!title || /[\r\n]/.test(title)) throw new Error("provide a one-line routine title");
  const common = { id, kind, title, ...(mission ? { mission } : {}), ...(subtask ? { subtask } : {}), ...(input.dedicated ? { dedicated: "true" } : {}) };
  if (kind === "scheduled") return common;
  if (kind !== "manual") throw new Error("choose manual or scheduled recurring work");
  const every = Number(input.every);
  if (!validDate(input.firstDue) || !Number.isInteger(every) || every < 1 || every > 3650) {
    throw new Error("provide a first due date (YYYY-MM-DD) and an interval of 1–3650 days");
  }
  return { ...common, firstDue: input.firstDue, every: String(every) };
}

export function manualOccurrence(routine, completions, today) {
  const rows = completions.filter((entry) => entry.routine === routine.id && validDate(entry.due) && validDate(entry.on));
  const last = rows.reduce((latest, entry) => !latest || entry.on >= latest.on ? entry : latest, null);
  const first = Date.parse(routine.firstDue);
  const interval = Number(routine.every) * DAY;
  if (!validDate(routine.firstDue) || !Number.isFinite(interval) || interval < DAY) return null;
  // Keep the original cadence after a late completion and carry at most one open occurrence.
  const date = last ? first + Math.max(0, Math.floor((Date.parse(last.on) - first) / interval) + 1) * interval : first;
  if (!Number.isFinite(new Date(date).getTime())) return null;
  const next = new Date(date).toISOString().slice(0, 10);
  return {
    next, due: next <= today,
    runs: rows.slice(-10).reverse().map((entry) => ({ id: entry.due, at: entry.on, status: "completed", url: entry.url })),
  };
}

function query(db, sql) {
  try {
    const json = execFileSync("sqlite3", ["-readonly", "-json", db, sql], {
      encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return json ? JSON.parse(json) : [];
  } catch {
    return null;
  }
}

// Codex owns this database. Never select prompts or write scheduler state. Older installations
// without these tables can still use manual recurring items.
export class CodexSchedules {
  constructor(home) {
    const codexHome = home === process.env.HOME && process.env.CODEX_HOME
      ? process.env.CODEX_HOME : path.join(home, ".codex");
    this.db = path.join(codexHome, "sqlite", "codex.db");
  }

  read(now = Date.now()) {
    if (now < this.refreshAt) return this.snapshot;
    this.refreshAt = now + 10_000;
    const available = fs.existsSync(this.db);
    const schedules = available && query(this.db, `
      SELECT id, name, kind, status, target_thread_id AS thread,
             next_run_nominal_at AS nominal, next_run_at AS next
      FROM automations`);
    const cronRuns = schedules && query(this.db, `
      SELECT automation_id AS automation, thread_id AS thread, status, created_at AS at
      FROM (SELECT *, row_number() OVER (PARTITION BY automation_id ORDER BY created_at DESC) AS rank
            FROM automation_runs) WHERE rank <= 10`);
    const heartbeatRuns = schedules && query(this.db, `
      SELECT thread_id AS thread, turn_id AS turn, definition_key AS definition
      FROM local_heartbeat_runs`);
    this.snapshot = { schedules: schedules || [], cronRuns: cronRuns || [], heartbeatRuns: heartbeatRuns || [] };
    return this.snapshot;
  }
}

export function scheduledOccurrence(item, index, sessionIndex) {
  const schedule = index.schedules.find((s) => s.id === item.id);
  if (!schedule) return { status: "unavailable", runs: [] };
  const { thread } = schedule;
  let runs = [];
  if (schedule.kind === "heartbeat") {
    const siblings = index.schedules.filter((s) => s.kind === "heartbeat" && s.thread === thread);
    const refs = index.heartbeatRuns.filter((run) => run.thread === thread);
    // The local run table identifies a definition and a turn, but has no automation id.
    // Only attach history when we can identify its owner unambiguously.
    if (siblings.length === 1 && new Set(refs.map((run) => run.definition)).size === 1) {
      const session = sessionIndex.sessions.get(`codex:${thread}`);
      runs = [...new Set(refs.map((ref) => ref.turn))].flatMap((turn) => {
        const run = session?.heartbeatTurns?.get(turn);
        return run ? [{ ...run, id: turn, thread }] : [];
      });
    }
  } else {
    runs = index.cronRuns.filter((run) => run.automation === item.id)
      .map((run) => ({ id: run.thread, thread: run.thread, at: run.at, status: RUN_STATES[run.status.toLowerCase()] || "unknown" }));
  }
  runs.sort((a, b) => b.at - a.at);
  const last = runs[0];
  const paused = schedule.status !== "ACTIVE";
  return {
    thread, runs: runs.slice(0, 10), next: paused ? null : schedule.nominal || schedule.next,
    status: paused ? "paused" : last?.status || "scheduled",
    review: !paused && last?.id !== item.reviewed && ["failed", "interrupted"].includes(last?.status) ? last : null,
  };
}
