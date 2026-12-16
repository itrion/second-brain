// Archive / unarchive a Codex thread in Codex itself, through a short-lived `codex app-server`
// (stdio, newline-delimited JSON-RPC). Uses the Codex bundled with the ChatGPT app when present,
// because the `codex` on PATH may be an older build.
import fs from "node:fs";
import readline from "node:readline";
import { spawn } from "node:child_process";

const BUNDLED = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
export const codexBinary = () => process.env.AGENTIC_WORK_CODEX || (fs.existsSync(BUNDLED) ? BUNDLED : "codex");

export function codexThreadArchive(threadId, { archive = true, timeoutMs = 20000, bin = codexBinary() } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const p = spawn(bin, ["app-server"], { stdio: ["pipe", "pipe", "ignore"] });
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { p.stdin.end(); p.kill(); } catch {} resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, error: "timed out" }), timeoutMs);
    p.on("error", (e) => finish({ ok: false, error: e.message }));
    p.on("exit", (code) => finish({ ok: false, error: `codex app-server exited (${code})` }));
    const send = (m) => p.stdin.write(JSON.stringify(m) + "\n");
    readline.createInterface({ input: p.stdout }).on("line", (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.id === 1) {
        if (m.error) return finish({ ok: false, error: m.error.message });
        send({ method: "initialized" });
        send({ id: 2, method: archive ? "thread/archive" : "thread/unarchive", params: { threadId } });
      } else if (m.id === 2) {
        finish(m.error ? { ok: false, error: m.error.message } : { ok: true });
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "agentic-work", version: "0.1.0" } } });
  });
}
