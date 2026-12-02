import { afterEach, describe, expect, it, vi } from "vitest";
import { startNativeAutomationBridge } from "../src/native-codex/automation-bridge.js";

describe("native Codex automation bridge", () => {
  let bridge: Awaited<ReturnType<typeof startNativeAutomationBridge>> | undefined;
  afterEach(async () => { await bridge?.close(); });

  it("advertises the delegated tools and rejects unauthenticated calls", async () => {
    const call = vi.fn(async () => ({ success: true, text: "scheduled" }));
    const signal = new AbortController().signal;
    bridge = await startNativeAutomationBridge({
      definitions: [{ name: "CronCreate", description: "Create a schedule", inputSchema: { type: "object" } }],
      call,
    }, signal);
    const request = (method: string, params: object, authenticated = true) =>
      fetch(bridge!.config.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(authenticated ? bridge!.config.http_headers : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });

    const unauthenticated = await request("tools/call", { name: "CronCreate", arguments: {} }, false);
    expect(unauthenticated.status).toBe(401);
    expect(call).not.toHaveBeenCalled();
    const list = await request("tools/list", {});
    expect((await list.json()).result.tools.map((tool: { name: string }) => tool.name)).toEqual(["CronCreate"]);
    const rejected = await request("tools/call", { name: "CronDelete", arguments: {} });
    expect((await rejected.json()).error.code).toBe(-32602);
    expect(call).not.toHaveBeenCalled();
    const result = await request("tools/call", { name: "CronCreate", arguments: { delayMinutes: 10 } });
    expect((await result.json()).result.content).toEqual([{ type: "text", text: "scheduled" }]);
    expect(call).toHaveBeenCalledExactlyOnceWith("CronCreate", { delayMinutes: 10 });
  });

  it("does not admit calls after the turn has been canceled", async () => {
    const controller = new AbortController();
    const call = vi.fn();
    bridge = await startNativeAutomationBridge({
      definitions: [{ name: "CronList", description: "List schedules", inputSchema: { type: "object" } }],
      call,
    }, controller.signal);
    controller.abort();
    const result = await fetch(bridge.config.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bridge.config.http_headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "CronList" } }),
    });
    expect((await result.json()).result.isError).toBe(true);
    expect(call).not.toHaveBeenCalled();
  });
});
