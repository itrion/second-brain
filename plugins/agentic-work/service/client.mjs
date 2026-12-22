// Connect to the work service for a root, starting it if needed. Shared by the VS Code
// extension, the MCP bridge, the Emacs/stdio bridge and tests.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Connection } from "./rpc.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SERVER = path.join(HERE, "server.mjs");

const DEFAULT_HOME = () => process.env.AGENTIC_WORK_HOME || process.env.HOME;

export function servicePaths(root, home = DEFAULT_HOME()) {
  const hash = crypto.createHash("sha1").update(path.resolve(root)).digest("hex").slice(0, 8);
  const dir = path.join(home, ".local/state/agentic-work", hash);
  return { dir, socket: path.join(dir, "service.sock"), log: path.join(dir, "service.log") };
}

/** Changes whenever any service source file changes, so clients can restart a stale service. */
export function buildId() {
  const files = fs.readdirSync(HERE).filter((f) => f.endsWith(".mjs")).sort();
  const h = crypto.createHash("sha1");
  for (const f of files) h.update(f).update(String(fs.statSync(path.join(HERE, f)).mtimeMs));
  return h.digest("hex").slice(0, 10);
}

const tryConnect = (socket) => new Promise((resolve) => {
  const s = net.connect(socket);
  s.once("connect", () => resolve(s));
  s.once("error", () => resolve(null));
});

function startServer(root, { home, nodePath, env }) {
  const { dir, log } = servicePaths(root, home);
  fs.mkdirSync(dir, { recursive: true });
  const fd = fs.openSync(log, "a");
  const runAsNode = !nodePath || /Electron|Code Helper|Visual Studio Code/.test(nodePath);
  const child = spawn(nodePath || process.execPath, [SERVER, "--root", root, "--home", home], {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, ...env, ...(runAsNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
  });
  child.unref();
  fs.closeSync(fd);
}

/**
 * Connect and initialize. role: "editor" | "agent" | "viewer".
 * Returns { conn, init } where init.capabilities / init.serverInfo come from the service.
 */
export async function connect(root, { role = "viewer", actor = role, home = DEFAULT_HOME(), nodePath, spawnIfMissing = true, env } = {}) {
  root = path.resolve(root);
  const { socket } = servicePaths(root, home);
  const want = buildId();
  for (let round = 0; round < 2; round++) {
    let sock = await tryConnect(socket);
    if (!sock && spawnIfMissing) {
      startServer(root, { home, nodePath, env });
      for (let i = 0; i < 200 && !sock; i++) { await new Promise((r) => setTimeout(r, 100)); sock = await tryConnect(socket); }
    }
    if (!sock) throw new Error(`work service not reachable at ${socket}`);
    const conn = new Connection(sock);
    const init = await conn.request("initialize", { processId: process.pid, rootUri: `file://${root}`, initializationOptions: { role, actor }, capabilities: { workspace: { applyEdit: role === "editor" } } });
    if (init?.serverInfo?.buildId === want || round === 1) {
      conn.notify("initialized", {});
      return { conn, init };
    }
    // Stale service from older code: ask it to exit, then start a fresh one.
    try { await conn.request("work/shutdown", {}, 3000); } catch {}
    sock.destroy();
    for (let i = 0; i < 30 && (await tryConnect(socket).then((s) => (s?.destroy(), !!s))); i++) await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("unreachable");
}
