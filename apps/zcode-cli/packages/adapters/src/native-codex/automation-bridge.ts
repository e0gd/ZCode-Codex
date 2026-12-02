import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { NativeAutomationTools } from "@zcode/contracts";
import { record } from "./connection.js";

const host = "127.0.0.1";
const path = "/mcp";
const maxBytes = 128 * 1024;
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];

export async function startNativeAutomationBridge(tools: NativeAutomationTools, signal: AbortSignal) {
  const name = `zcode_automation_${randomBytes(12).toString("hex")}`;
  const authorization = `Bearer ${randomBytes(32).toString("hex")}`;
  const expected = Buffer.from(authorization);
  let port = 0;
  let closed = false;
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 10_000 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) res.writeHead(500).end();
    });
  });
  server.maxConnections = 16;
  server.maxRequestsPerSocket = 1;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // 只接受本轮 Codex 的无状态回环连接，拒绝浏览器来源及重绑定域名。
    res.setHeader("Connection", "close");
    if (req.headers.host !== `${host}:${port}` || req.headers.origin !== undefined) {
      res.writeHead(403).end();
      return;
    }
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (req.headersDistinct.authorization?.length !== 1 || supplied.length !== expected.length ||
        !timingSafeEqual(expected, supplied)) {
      res.writeHead(401).end();
      return;
    }
    if (req.url !== path) { res.writeHead(404).end(); return; }
    if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }).end(); return; }
    if (req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      res.writeHead(415).end();
      return;
    }

    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > maxBytes) { res.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    function respond(id: unknown, payload: object) {
      if (!res.destroyed) res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }));
    }
    let message: Record<string, unknown>;
    try {
      message = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes))));
    } catch {
      respond(null, { error: { code: -32700, message: "Invalid JSON." } });
      return;
    }
    const { id, method } = message;
    const validId = typeof id === "string" || (typeof id === "number" && Number.isSafeInteger(id));
    if (message.jsonrpc !== "2.0" || typeof method !== "string" || (id !== undefined && !validId)) {
      respond(null, { error: { code: -32600, message: "Invalid MCP request." } });
      return;
    }
    if (id === undefined) { res.writeHead(202).end(); return; }
    const params = record(message.params);
    const reply = (result: object) => respond(id, { result });
    switch (method) {
      case "initialize":
        reply({
          protocolVersion: versions.find(version => version === params.protocolVersion) ?? versions[0],
          capabilities: { tools: {} },
          serverInfo: { name, version: "1.0.0" },
        });
        return;
      case "ping":
        reply({});
        return;
      case "tools/list":
        reply({ tools: tools.definitions });
        return;
      case "tools/call": {
        const tool = tools.definitions.find(definition => definition.name === params.name);
        if (!tool) {
          respond(id, { error: { code: -32602, message: "Unknown scheduled task tool." } });
          return;
        }
        let result = { success: false, text: "This turn is no longer active." };
        if (!closed && !signal.aborted) {
          try { result = await tools.call(tool.name, params.arguments ?? {}); }
          catch { result = { success: false, text: "ZCode could not confirm the scheduled task result." }; }
        }
        reply({ content: [{ type: "text", text: result.text }], ...(result.success ? {} : { isError: true }) });
        return;
      }
      default:
        respond(id, { error: { code: -32601, message: "Unknown MCP method." } });
    }
  }

  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as { port: number }).port;
  return {
    name,
    config: {
      url: `http://${host}:${port}${path}`,
      http_headers: { Authorization: authorization },
      enabled_tools: tools.definitions.map(tool => tool.name),
      // ZCode's existing tool executor owns workspace policy and confirmation.
      default_tools_approval_mode: "approve",
      tool_timeout_sec: 180,
    },
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
