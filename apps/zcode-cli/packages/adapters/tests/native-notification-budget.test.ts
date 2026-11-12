import { describe, expect, it, vi } from "vitest";
import { NativeNotificationBudget, type PendingNativeNotification, type RpcMessage } from "../src/native-codex/connection.js";

const deltaMethods = ["item/agentMessage/delta", "item/commandExecution/outputDelta", "item/fileChange/outputDelta"];
const delta = (text: string, method = deltaMethods[0]!): RpcMessage => ({ method, params: { threadId: "thread", turnId: "turn", itemId: "item", delta: text } });
const jsonBytes = (message: RpcMessage) => Buffer.byteLength(JSON.stringify(message), "utf8");

describe("native notification pending delta batches", () => {
  it.each(deltaMethods)("combines an unstarted contiguous %s tail without changing the caller's wire objects", method => {
    const budget = new NativeNotificationBudget();
    const overflow = vi.fn();
    const wire = delta("first", method);
    Object.freeze(wire.params); Object.freeze(wire);
    const entry = budget.reserve(wire, overflow)!;
    const following = delta("\nsecond😀", method);
    Object.freeze(following.params); Object.freeze(following);
    expect(budget.reserve(following, overflow)).toBeUndefined();
    expect(entry.message).toEqual(delta("first\nsecond😀", method));
    expect(entry.bytes).toBe(jsonBytes(entry.message));
    expect(wire.params.delta).toBe("first"); expect(following.params.delta).toBe("\nsecond😀");
    expect(overflow).not.toHaveBeenCalled();
  });

  it("keeps the active entry immutable while a following tail may still combine", () => {
    const budget = new NativeNotificationBudget(); const overflow = vi.fn();
    const active = budget.reserve(delta("active"), overflow)!;
    budget.start(active);
    const next = budget.reserve(delta("next"), overflow)!;
    expect(next).toBeDefined();
    expect(budget.reserve(delta(" tail"), overflow)).toBeUndefined();
    expect(active.message.params.delta).toBe("active");
    expect(next.message.params.delta).toBe("next tail");
    budget.release(active); budget.release(next);
    expect(overflow).not.toHaveBeenCalled();
  });

  it("does not seal a later unstarted tail merely because an earlier entry begins", () => {
    const budget = new NativeNotificationBudget(); const overflow = vi.fn();
    const earlier = budget.reserve(delta("first"), overflow)!;
    const later = budget.reserve({ ...delta("next"), params: { ...delta("next").params, itemId: "other" } }, overflow)!;
    budget.start(earlier);
    expect(budget.reserve({ ...delta(" tail"), params: { ...delta(" tail").params, itemId: "other" } }, overflow)).toBeUndefined();
    expect(later.message.params.delta).toBe("next tail");
  });

  it("seals the tail at an intervening serialized operation", () => {
    const budget = new NativeNotificationBudget(); const overflow = vi.fn();
    const first = budget.reserve(delta("before"), overflow)!;
    budget.seal();
    const second = budget.reserve(delta("after"), overflow)!;
    expect(second).toBeDefined(); expect(first.message.params.delta).toBe("before");
  });

  it.each([
    { threadId: "other-thread" }, { turnId: "other-turn" }, { itemId: "other-item" },
    { delta: 1 }, { extra: "must not be erased" }, { turnId: undefined },
  ])("does not combine a payload with different identity or shape: %j", change => {
    const budget = new NativeNotificationBudget(); const overflow = vi.fn();
    const first = budget.reserve(delta("before"), overflow)!;
    const second = budget.reserve({ ...delta("after"), params: { ...delta("after").params, ...change } }, overflow);
    expect(second).toBeDefined(); expect(first.message.params.delta).toBe("before");
  });

  it("does not combine different methods, lifecycle facts or reverse requests", () => {
    const budget = new NativeNotificationBudget(); const overflow = vi.fn();
    const entries = [budget.reserve(delta("text"), overflow)];
    entries.push(budget.reserve(delta("command", deltaMethods[1]), overflow));
    entries.push(budget.reserve({ method: "item/started", params: delta("ignored").params }, overflow));
    entries.push(budget.reserve(delta("text"), overflow));
    entries.push(budget.reserve({ ...delta("request"), id: 7 }, overflow));
    entries.push(budget.reserve(delta("text"), overflow));
    expect(entries.every(Boolean)).toBe(true);
    expect(entries.map(entry => entry!.message.params.delta)).toEqual(["text", "command", "ignored", "text", "request", "text"]);
  });

  it("caps combined batches at 16 KiB and keeps exact UTF-8 JSON charges across surrogate joins", () => {
    const budget = new NativeNotificationBudget(); const overflow = vi.fn();
    const entry = budget.reserve(delta("\ud83d"), overflow)!;
    expect(budget.reserve(delta("\ude00\n\"\\你"), overflow)).toBeUndefined();
    expect(entry.message.params.delta).toBe("😀\n\"\\你");
    expect(entry.bytes).toBe(jsonBytes(entry.message));
    const content = String(entry.message.params.delta);
    const padding = 16 * 1024 - entry.bytes;
    expect(budget.reserve(delta("x".repeat(padding)), overflow)).toBeUndefined();
    expect(entry.bytes).toBe(16 * 1024);
    expect(entry.message.params.delta).toBe(content + "x".repeat(padding));
    const next = budget.reserve(delta("next"), overflow)!;
    expect(next).toBeDefined(); expect(entry.bytes).toBe(16 * 1024);
    budget.release(entry); budget.release(next);
    expect(overflow).not.toHaveBeenCalled();
  });

  it("releases the current combined byte charge and keeps real count and byte overflow", () => {
    const budget = new NativeNotificationBudget(); const overflow = vi.fn();
    const batch = budget.reserve(delta("a"), overflow)!;
    budget.reserve(delta("b".repeat(8000)), overflow);
    budget.release(batch);
    const retained: PendingNativeNotification[] = [];
    for (let index = 0; index < 1024; index++) retained.push(budget.reserve({ ...delta("x"), params: { ...delta("x").params, itemId: String(index) } }, overflow)!);
    expect(retained.every(Boolean)).toBe(true);
    budget.reserve(delta("overflow"), overflow);
    expect(overflow).toHaveBeenCalledWith(expect.objectContaining({ code: "NATIVE_CODEX_EVENT_BACKLOG_LIMIT", backlog: expect.objectContaining({ reason: "count", pendingCount: 1024, pendingBytes: retained.reduce((sum, entry) => sum + entry.bytes, 0) }) }));
    for (const entry of retained) budget.release(entry);
    overflow.mockClear();
    const large = "x".repeat(2 * 1024 * 1024);
    for (let index = 0; index < 16; index++) budget.reserve(delta(large), overflow);
    expect(overflow).toHaveBeenCalledTimes(1);
    expect(overflow).toHaveBeenCalledWith(expect.objectContaining({ backlog: expect.objectContaining({ reason: "bytes", pendingCount: 15 }) }));
  });
});
