// JSON-RPC 2.0 with LSP framing (Content-Length headers) over any duplex stream.
// Used by the service, the VS Code extension, the MCP bridge and tests.
import { EventEmitter } from "node:events";

export class Connection extends EventEmitter {
  constructor(readable, writable = readable) {
    super();
    this.r = readable;
    this.w = writable;
    this.buf = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.requestHandlers = new Map();
    this.notificationHandlers = new Map();
    this.closed = false;
    this.r.on("data", (d) => this.onData(d));
    this.r.on("close", () => this.close());
    this.r.on("end", () => this.close());
    this.r.on("error", () => this.close());
  }

  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const sep = this.buf.indexOf("\r\n\r\n");
      if (sep < 0) return;
      const header = this.buf.subarray(0, sep).toString("ascii");
      const len = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1]);
      if (!Number.isFinite(len)) { this.buf = this.buf.subarray(sep + 4); continue; }
      if (this.buf.length < sep + 4 + len) return;
      const body = this.buf.subarray(sep + 4, sep + 4 + len).toString("utf8");
      this.buf = this.buf.subarray(sep + 4 + len);
      let msg;
      try { msg = JSON.parse(body); } catch { continue; }
      this.dispatch(msg);
    }
  }

  async dispatch(msg) {
    if (msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code, data: msg.error.data })) : p.resolve(msg.result);
      return;
    }
    if (msg.id === undefined) {
      const h = this.notificationHandlers.get(msg.method) || this.notificationHandlers.get("*");
      try { await h?.(msg.params, msg.method); } catch (e) { this.emit("error", e); }
      return;
    }
    const h = this.requestHandlers.get(msg.method) || this.requestHandlers.get("*");
    if (!h) return this.send({ id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
    try {
      this.send({ id: msg.id, result: (await h(msg.params, msg.method)) ?? null });
    } catch (e) {
      this.send({ id: msg.id, error: { code: e.code || -32000, message: e.message } });
    }
  }

  send(msg) {
    if (this.closed) return;
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...msg }), "utf8");
    this.w.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]));
  }

  request(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error("connection closed"));
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.send({ id, method, params });
    });
  }

  notify(method, params) { this.send({ method, params }); }
  onRequest(method, h) { this.requestHandlers.set(method, h); return this; }
  onNotification(method, h) { this.notificationHandlers.set(method, h); return this; }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.w.destroy?.(); } catch {}
    for (const p of this.pending.values()) p.reject(new Error("connection closed"));
    this.pending.clear();
    this.emit("close");
  }
}
