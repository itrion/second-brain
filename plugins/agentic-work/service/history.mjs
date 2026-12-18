// Version history for work files, so any change can be undone.
//
// Every change to a mission.md, note or inbox.md becomes a version { id, ts, actor, kind, file,
// before, after }, whoever made it: a service operation (outline key, aw, MCP), a save from an
// editor, or a program that wrote the file directly. Versions live in <root>/.history/<file>.jsonl
// next to the data. Undo reverses one version with a three-way merge (git merge-file), so later
// changes to other lines of the same file survive.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const KEEP = 200; // versions kept per file

export class History {
  constructor(root) {
    this.root = root;
    this.dir = path.join(root, ".history");
    this.last = new Map(); // file -> text after its latest known version
  }
  logOf(file) { return path.join(this.dir, `${path.relative(this.root, file)}.jsonl`); }

  /** First sight of a file's text: the base later changes are compared with. */
  seed(file, text) { if (!this.last.has(file)) this.last.set(file, text); }

  /** Record a change whose before / after text is known. */
  record(file, before, after, meta) {
    this.last.set(file, after);
    if (before === after) return null;
    const v = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ts: new Date().toISOString(), file: path.relative(this.root, file), ...meta, before, after };
    const log = this.logOf(file);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.appendFileSync(log, JSON.stringify(v) + "\n");
    this.prune(log);
    return v;
  }

  /** A file changed outside the service (an editor save, another program): diff against the last known text. */
  observe(file, after, meta) {
    if (!this.last.has(file)) { this.last.set(file, after); return null; }
    return this.record(file, this.last.get(file), after, meta);
  }

  prune(log) {
    try {
      const lines = fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
      if (lines.length > KEEP * 1.25) fs.writeFileSync(log, lines.slice(-KEEP).join("\n") + "\n");
    } catch {}
  }

  /** All versions, oldest first; `file` narrows to one file (absolute path). */
  all(file) {
    const logs = file ? [this.logOf(file)] : walk(this.dir).filter((f) => f.endsWith(".jsonl"));
    const out = [];
    for (const log of logs) {
      let text = "";
      try { text = fs.readFileSync(log, "utf8"); } catch { continue; }
      for (const line of text.split("\n")) if (line) try { out.push(JSON.parse(line)); } catch {}
    }
    return out.sort((a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id));
  }
  get(id) { return this.all().find((v) => v.id === id) || null; }
}

function walk(dir) {
  let out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    out = out.concat(e.isDirectory() ? walk(p) : [p]);
  }
  return out;
}

/**
 * Reverse a change on today's text: three-way merge of `current` with base `after` and other
 * `before`. Returns { text } or { conflict: true } when the same lines changed again since.
 */
export function reverse(current, before, after) {
  if (current === after) return { text: before };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aw-undo-"));
  const f = (n, t) => { const p = path.join(dir, n); fs.writeFileSync(p, t); return p; };
  const cur = f("current", current), base = f("base", after), other = f("other", before);
  try {
    return { text: execFileSync("git", ["merge-file", "-p", "-q", cur, base, other], { encoding: "utf8" }) };
  } catch (e) {
    if (typeof e.status === "number" && e.status > 0) return { conflict: true };
    throw new Error(`undo merge failed: ${e.message}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The smallest single edit that turns `a` into `b` (keeps cursors in open editors steady). */
export function minimalEdit(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return { start: s, end: a.length - e, newText: b.slice(s, b.length - e) };
}
