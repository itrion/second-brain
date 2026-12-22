// Stdio bridge: lets an editor that speaks LSP-framed JSON-RPC over a child process's
// stdin/stdout (Emacs jsonrpc.el) talk to the work service. It starts the service if needed,
// initializes on the editor's behalf and relays requests and notifications both ways.
// Usage: node bridge.mjs --root <workRoot> [--actor human] [--role viewer]
import path from "node:path";
import { Connection } from "./rpc.mjs";
import { connect } from "./client.mjs";

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const root = path.resolve(arg("--root"));
const { conn: svc, init } = await connect(root, { role: arg("--role", "viewer"), actor: arg("--actor", "human") });
const ed = new Connection(process.stdin, process.stdout);

ed.onRequest("work/hello", () => init.serverInfo);
ed.onRequest("*", (params, method) => svc.request(method, params, 120000));
ed.onNotification("*", (params, method) => svc.notify(method, params));
svc.onNotification("*", (params, method) => ed.notify(method, params));
svc.onRequest("*", (params, method) => ed.request(method, params));

const bye = () => process.exit(0);
ed.on("close", bye);
svc.on("close", bye);
process.stdin.on("end", bye);
