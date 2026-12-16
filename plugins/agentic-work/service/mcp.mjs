#!/usr/bin/env node
// MCP server (stdio) that lets any agent (Claude, Codex, Copilot) read and update work
// items. Every call goes through the work service, so edits respect open editor buffers
// and land in the change log with the agent as actor.
// Usage: node mcp.mjs --root <workRoot>
import readline from "node:readline";
import { connect } from "./client.mjs";
import { makeTools } from "./tools.mjs";

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const ROOT = arg("--root", process.env.AGENTIC_WORK_ROOT);
if (!ROOT) { console.error("agentic-work mcp: --root or AGENTIC_WORK_ROOT is required"); process.exit(2); }

let clientName = "agent";
let service;
const svc = async () => {
  if (!service || service.conn.closed) service = await connect(ROOT, { role: "agent", actor: clientName, nodePath: process.execPath });
  return service.conn;
};
const TOOLS = makeTools(svc, () => clientName);

const out = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params = {} } = msg;
  if (id === undefined) return; // notifications (initialized, cancelled) need no reply
  try {
    if (method === "initialize") {
      clientName = (params.clientInfo?.name || "agent").replace(/[^\w.-]+/g, "-");
      return out({ id, result: { protocolVersion: params.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "agentic-work", version: "0.1.0" }, instructions: "Work items for Johan's agentic work system. Use work_list to find your mission, link your session once, then record progress, state changes and notes as you go." } });
    }
    if (method === "ping") return out({ id, result: {} });
    if (method === "tools/list") return out({ id, result: { tools: TOOLS.map(({ run, ...t }) => t) } });
    if (method === "tools/call") {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return out({ id, error: { code: -32602, message: `unknown tool ${params.name}` } });
      try {
        const r = await tool.run(params.arguments || {});
        return out({ id, result: { content: [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r, null, 2) }] } });
      } catch (e) {
        return out({ id, result: { isError: true, content: [{ type: "text", text: e.message }] } });
      }
    }
    out({ id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (e) {
    out({ id, error: { code: -32603, message: e.message } });
  }
});
process.stdin.on("end", () => { try { service?.conn.close(); } catch {} process.exit(0); });
