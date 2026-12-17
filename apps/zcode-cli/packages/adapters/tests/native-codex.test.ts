import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeTurnApproval, NativeTurnEvent, NativeTurnExecutor } from "@zcode/contracts";
import { createRootTraceContext, nativeCodexProviderErrorCode, nativeCodexProviderErrorMessage, observeLocalTurnPreparation, runWithLocalNativeTurn, type LocalTurnPreparationFact } from "@zcode/contracts";

const mock = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mock.spawn, execFile: mock.execFile }));
import { NativeCodexExecutor, createNativeCodexExecutor, createNativeCodexExecutorFromEnv, discoverNativeCodexBinary, getNativeCodexPersistentModels, resolveNativeCodexModelConfig } from "../src/native-codex/index.js";
import { ResponsesContinuationGuard, matchesResponsesRelayHost, CodexConnection, NativeChildObserver, nativeNotificationForDelivery, nativeToolInput, nativeToolName, nativeToolOutput } from "../src/native-codex/connection.js";

type Message = { id?: string | number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
function expectConfigOptionValues(args: readonly string[]) {
  for (const [position, argument] of args.entries()) {
    if (argument === "-c") expect(args[position + 1]).toMatch(/^[\w.-]+=.+$/u);
  }
}
it("matches only the configured Responses relay hostname", () => {
  const host = "gateway.example.test";
  expect(matchesResponsesRelayHost("https://gateway.example.test/v1", host)).toBe(true);
  expect(matchesResponsesRelayHost("https://GATEWAY.EXAMPLE.TEST.:443/v1", " GATEWAY.EXAMPLE.TEST. ")).toBe(true);
  expect(matchesResponsesRelayHost("https://other.example.test/gateway.example.test", host)).toBe(false);
  expect(matchesResponsesRelayHost("https://gateway.example.test.other.test/v1", host)).toBe(false);
  expect(matchesResponsesRelayHost("https://gateway.example.test/v1", undefined)).toBe(false);
  expect(matchesResponsesRelayHost(undefined, host)).toBe(false);
});
it.each([
  { previous: "last", tokens: 220100, rejects: undefined },
  { previous: "last", tokens: 173, rejects: "continuation_input_collapsed" },
  { previous: "unrelated", tokens: 173, rejects: "reference_mismatch" },
])("checks continuation references and withholds context-loss output", ({ previous, tokens, rejects }) => {
  const guard = new ResponsesContinuationGuard();
  const last = Buffer.from("last");
  const delta = Buffer.from("delta");
  const completed = Buffer.from("completed");
  guard.request({ type: "response.create" });
  expect(guard.response({ type: "response.completed", response: { id: "last", usage: { input_tokens: 220000 } } }, last).frames).toEqual([[last, false]]);
  const request = guard.request({ type: "response.create", previous_response_id: previous });
  if (rejects === "reference_mismatch") { expect(request.reject).toBe(rejects); return; }
  expect(request.reject).toBeUndefined();
  expect(guard.response({ type: "response.output_text.delta" }, delta).frames).toEqual([]);
  const result = guard.response({ type: "response.completed", response: { id: "next", usage: { input_tokens: tokens } } }, completed);
  expect(result.reject).toBe(rejects);
  expect(result.frames).toEqual(rejects ? [] : [[delta, false], [completed, false]]);
});
const roots: string[] = [];
afterEach(async () => { mock.spawn.mockReset(); mock.execFile.mockReset(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

function server(custom?: (message: Message, emit: (message: Message) => void) => boolean) {
  const calls: Message[] = [];
  let threadProvider: unknown;
  let threadCwd: unknown;
  const children: Array<EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: ReturnType<typeof vi.fn> }> = [];
  mock.spawn.mockImplementation((_binary, args, options) => {
    threadCwd ??= options.cwd;
    threadProvider ??= JSON.parse(args.find((arg: string) => arg.startsWith("model_provider=")).slice("model_provider=".length));
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    children.push(child);
    const emit = (message: Message) => child.stdout.write(`${JSON.stringify(message)}\n`);
    child.stdin.on("data", chunk => {
      for (const line of chunk.toString().trim().split("\n")) {
        const m = JSON.parse(line) as Message;
        calls.push(m);
        if (custom?.(m, emit)) continue;
        if (m.method === "initialize") emit({ id: m.id, result: {} });
        if (m.method === "thread/start") { threadProvider = m.params?.modelProvider; threadCwd = m.params?.cwd; }
        if (m.method === "thread/read") emit({ id: m.id, result: { thread: { id: "thread-1", modelProvider: threadProvider, cwd: threadCwd } } });
        if (m.method === "thread/resume" && threadProvider !== undefined && m.params?.modelProvider !== threadProvider) {
          emit({ id: m.id, error: { code: -32600, message: "Thread provider mismatch" } }); continue;
        }
        if (m.method === "thread/start" || m.method === "thread/resume") emit({ id: m.id, result: { thread: { id: "thread-1" } } });
        if (m.method === "turn/start") {
          // Deliberately notify before start response; the adapter must preserve order.
          emit({ method: "item/agentMessage/delta", params: { threadId: "thread-1", turnId: "turn-1", itemId: "msg", delta: "你" } });
          emit({ id: m.id, result: { turn: { id: "turn-1" } } });
          emit({ method: "item/completed", params: { threadId: "thread-1", turnId: "turn-1", item: { type: "agentMessage", id: "msg", text: "你好" } } });
          emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
        }
        if (m.method === "turn/interrupt") emit({ id: m.id, result: {} });
      }
    });
    return child;
  });
  return { calls, children };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "native-codex-")); roots.push(root);
  const workspacePath = join(root, "project"); const codexHome = join(root, "home");
  await mkdir(workspacePath); await mkdir(codexHome);
  const options = { workspacePath: await realpath(workspacePath), codexHome: await realpath(codexHome), binaryPath: join(root, "codex.exe"), env: { TEST_CREDENTIAL: "must-not-log" } };
  return { root, options, executor: new NativeCodexExecutor(options) };
}
function input(overrides: Partial<Parameters<NativeCodexExecutor["execute"]>[0]> = {}) {
  return { sessionId: "session-1", inputId: "input-1", text: "hello", signal: new AbortController().signal,
    permission: { mode: "build" as const, planEnabled: false },
    onEvent: vi.fn(async (_event: NativeTurnEvent) => {}), requestApproval: vi.fn(async () => "deny" as const),
    requestUserInput: vi.fn(async () => ({} as Record<string, string>)), ...overrides };
}
const activeParams = { threadId: "thread-1", turnId: "turn-1" };
const waitingEvent: NativeTurnEvent = { type: "executionStatus", status: "waiting" };

describe("native manual compact through app-server", () => {
  it.each(["success", "missing-item", "interrupted", "rejected"] as const)("uses the bound thread with an empty ACK (%s)", async outcome => {
    const { executor } = await fixture();
    const params = { threadId: "thread-1", turnId: "compact-1" };
    const compactItem = { type: "contextCompaction", id: "compact-item" };
    const remote = server((m, send) => {
      if (m.method !== "thread/compact/start") return false;
      if (outcome === "rejected") {
        send({ id: m.id, error: { code: -32601, message: "fixture" } });
        return true;
      }
      send({ method: "turn/started", params: { threadId: "foreign", turn: { id: "foreign-turn" } } });
      send({ method: "turn/started", params: { threadId: params.threadId, turn: { id: params.turnId } } });
      send({ method: "item/started", params: { ...params, item: compactItem } });
      send({ method: "thread/compacted", params });
      send({ method: "item/completed", params: { ...params, turnId: "stale", item: compactItem } });
      send({ method: "item/completed", params: { ...params, item: { ...compactItem, id: "wrong-item" } } });
      if (outcome === "success") send({ method: "item/completed", params: { ...params, item: compactItem } });
      send({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: outcome === "interrupted" ? "interrupted" : "completed" } } });
      send({ id: m.id, result: {} });
      return true;
    });
    await executor.execute(input());
    const request = input({ operation: "compact", inputId: "maintenance-input", text: "must not be sent" });
    const run = executor.execute(request);
    if (outcome === "success") {
      await expect(run).resolves.toEqual({ text: "", ...params, toolCallCount: 0 });
      expect(request.onEvent.mock.calls.flat()).toEqual([
        { type: "contextCompactionStarted", ...params, itemId: compactItem.id },
        { type: "contextCompactionCompleted", ...params, itemId: compactItem.id },
      ]);
    } else if (outcome === "interrupted") {
      await expect(run).rejects.toMatchObject({ name: "AbortError" });
    } else {
      await expect(run).rejects.toThrow(outcome === "missing-item" ? "did not confirm" : "thread/compact/start failed");
    }
    await expect(executor.execute(request)).rejects.toThrow("will not be replayed");
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
    expect(remote.calls.filter(m => m.method === "thread/start")).toHaveLength(1);
    expect(remote.calls.filter(m => m.method === "thread/compact/start").map(m => m.params)).toEqual([{ threadId: params.threadId }]);
  });

  it("interrupts the bound compact exactly once when Stop races its ACK", async () => {
    const { executor } = await fixture();
    const params = { threadId: "thread-1", turnId: "compact-1" };
    const controller = new AbortController();
    const remote = server((m, send) => {
      if (m.method !== "thread/compact/start") return false;
      send({ method: "turn/started", params: { threadId: params.threadId, turn: { id: params.turnId } } });
      controller.abort();
      send({ id: m.id, result: {} });
      return true;
    });
    await executor.execute(input());
    await expect(executor.execute(input({ operation: "compact", inputId: "stop-maintenance", text: "", signal: controller.signal }))).rejects.toMatchObject({ name: "AbortError" });
    expect(remote.calls.filter(m => m.method === "turn/interrupt").map(m => m.params)).toEqual([params]);
  });

  it("never creates a thread for an unbound compact", async () => {
    const { executor } = await fixture();
    const remote = server();
    await expect(executor.execute(input({ operation: "compact", text: "" }))).rejects.toThrow("requires an existing bound thread");
    expect(remote.calls.some(m => m.method === "thread/start" || m.method === "turn/start" || m.method === "thread/compact/start")).toBe(false);
  });
});

describe("native plans through app-server", () => {
  it.each(["approve", "revise", "decline"] as const)("uses the completed proposal and applies %s without replaying the original input", async decision => {
    const { executor } = await fixture();
    let starts = 0;
    const remote = server((message, send) => {
      if (message.method !== "turn/start") return false;
      const params = { ...activeParams, turnId: `turn-${++starts}` };
      send({ id: message.id, result: { turn: { id: params.turnId } } });
      if (starts === 1) {
        send({ method: "turn/plan/updated", params: { ...params, explanation: null, plan: [{ step: "Read inputs", status: "inProgress" }] } });
        send({ method: "item/plan/delta", params: { ...params, itemId: "proposal", delta: "not the final plan" } });
        const proposal = { ...params, item: { type: "plan", id: "proposal", text: "# Final plan" } };
        send({ method: "item/completed", params: { ...proposal, turnId: "stale" } });
        send({ method: "item/completed", params: proposal });
        send({ method: "item/completed", params: proposal });
      }
      send({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "completed" } } });
      return true;
    });
    const requestPlanApproval = vi.fn<NonNullable<Parameters<NativeTurnExecutor["execute"]>[0]["requestPlanApproval"]>>(async () =>
      decision === "approve" ? { decision, output: { approved: true, plan: "# Final plan" }, permission: { mode: "guarded", planEnabled: false } }
        : decision === "revise" ? { decision, feedback: "Cover cancellation" } : { decision });
    const turn = input({ permission: { mode: "guarded", planEnabled: true }, requestPlanApproval });
    const result = await executor.execute(turn);
    expect(result.text).toBe("");
    expect(requestPlanApproval).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), plan: "# Final plan" }, { signal: expect.any(AbortSignal) });
    const calls = remote.calls.filter(call => call.method === "turn/start");
    expect(calls[0]?.params).toMatchObject({ sandboxPolicy: { type: "readOnly" }, approvalPolicy: "never", collaborationMode: { mode: "plan", settings: { model: "gpt-6.1-sol", reasoning_effort: null, developer_instructions: null } } });
    expect(calls).toHaveLength(decision === "decline" ? 1 : 2);
    if (decision === "approve") {
      expect(calls[1]?.params).toMatchObject({ threadId: activeParams.threadId, collaborationMode: { mode: "default" }, sandboxPolicy: { type: "workspaceWrite" }, approvalPolicy: "untrusted", input: [{ text: expect.stringContaining("# Final plan") }] });
    } else if (decision === "revise") {
      expect(calls[1]?.params).toMatchObject({ threadId: activeParams.threadId, collaborationMode: { mode: "plan" }, sandboxPolicy: { type: "readOnly" }, input: [{ text: "Cover cancellation" }] });
    }
    const events = vi.mocked(turn.onEvent).mock.calls.map(([event]) => event);
    expect(events).toContainEqual(expect.objectContaining({ type: "toolStarted", name: "TodoWrite", input: { todos: [{ content: "Read inputs", status: "in_progress", priority: "medium" }] } }));
    expect(events.filter(event => event.type === "toolStarted" && event.name === "ExitPlanMode")).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ type: "toolCompleted", name: "ExitPlanMode", failed: decision !== "approve" }));
  });
});

async function bundledEfforts(binary: string, slug: string, efforts: string[]) {
  await writeFile(binary, "fixture executable");
  mock.execFile.mockImplementation((_file, _args, _options, cb) =>
    cb(null, JSON.stringify({ models: [{ slug, supported_reasoning_levels: efforts.map(effort => ({ effort })) }] }), ""));
}

describe("native Persistent capability", () => {
  it("uses the actual executable's offline catalog, rechecking after replacement", async () => {
    const { options } = await fixture();
    const env = { ZCODE_CODEX_BINARY: options.binaryPath, ZCODE_CODEX_HOME: options.codexHome };
    expect(await getNativeCodexPersistentModels(env)).toEqual([]);
    await bundledEfforts(options.binaryPath, "future-model", ["high", "persistent"]);
    await chmod(options.binaryPath, 0o700);
    expect(await getNativeCodexPersistentModels(env)).toEqual(["future-model"]);
    expect(mock.spawn).not.toHaveBeenCalled();
    expect(mock.execFile.mock.calls[0]?.[1]).toEqual(["debug", "models", "--bundled"]);
    await writeFile(options.binaryPath, "older binary with a different identity");
    mock.execFile.mockImplementation((_file, _args, _options, cb) =>
      cb(null, '{"models":[{"slug":"future-model","supported_reasoning_levels":[{"effort":"max"}]}]}', ""));
    expect(await getNativeCodexPersistentModels(env)).toEqual([]);
    expect(mock.execFile).toHaveBeenCalledTimes(2);
  });

  it("fails closed when an old CLI lacks the catalog command without poisoning later probes", async () => {
    const { options } = await fixture();
    await writeFile(options.binaryPath, "fixture executable");
    await chmod(options.binaryPath, 0o700);
    const env = { ZCODE_CODEX_BINARY: options.binaryPath, ZCODE_CODEX_HOME: options.codexHome };
    mock.execFile.mockImplementationOnce((_file, _args, _options, cb) => cb(new Error("old CLI"), "", ""));
    mock.execFile.mockImplementationOnce((_file, _args, _options, cb) => cb(null, '{"models":[{"slug":"future","supported_reasoning_levels":[{"effort":"persistent"}]}]}', ""));
    expect(await getNativeCodexPersistentModels(env)).toEqual([]);
    expect(await getNativeCodexPersistentModels(env)).toEqual(["future"]);
  });

  it.each([undefined, 272_000])("preserves Persistent on a supported API turn with window %s", async contextWindow => {
    const { options } = await fixture();
    const rpc = server();
    const modelId = "future-model";
    await bundledEfforts(options.binaryPath, modelId, ["persistent"]);
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => ({
      modelId, contextWindow, reasoningEffort: "persistent", apiKey: "test", baseUrl: "https://example.test/v1",
    }) });
    await executor.execute(input({ modelSelection: { providerId: "api", modelId, options: { reasoningLevel: "persistent" } } }));
    expect(mock.execFile).toHaveBeenCalledTimes(1);
    expect(rpc.calls.find(call => call.method === "turn/start")?.params).toMatchObject({
      effort: "persistent", collaborationMode: { settings: { reasoning_effort: "persistent" } },
    });
  });

  it.each([
    ["model", ["max"]], ["model-preview", ["persistent"]], ["vendor/model", ["persistent"]],
  ] as const)("rejects unsupported CLI or inexact model %s before dispatch", async (modelId, levels) => {
    const { options } = await fixture();
    await bundledEfforts(options.binaryPath, "model", [...levels]);
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => ({
      modelId, reasoningEffort: "persistent", apiKey: "test", baseUrl: "https://example.test/v1",
    }) });
    await expect(executor.execute(input({ modelSelection: { providerId: "api", modelId, options: { reasoningLevel: "persistent" } } })))
      .rejects.toMatchObject({ code: "NATIVE_CODEX_PERSISTENT_UNAVAILABLE" });
    expect(mock.spawn).not.toHaveBeenCalled();
  });
});

describe("native selected-model context", () => {
  // 此处只提供翻译器使用的已授权 Registry 字段；Provider 完整性由 Registry 自己验证。
  function registryFacts(contextWindow: number, subscription = false, disabled = false) {
    const providerId = subscription ? "chatgpt-subscription" : "provider-a";
    const selection = { providerId, modelId: "gpt-context", options: { reasoningLevel: disabled ? "disabled" : "high" } };
    const provider = { providerId, config: { api: { type: "openai-responses", baseUrl: "https://context.example.test/v1" }, access: subscription ? { type: "codex-chatgpt" } : { type: "api-key", apiKey: "dummy-context-key" } } } as Parameters<typeof resolveNativeCodexModelConfig>[1];
    const model = { modelId: selection.modelId, config: { properties: { contextWindow }, optionSpecs: { reasoningLevel: { values: [selection.options.reasoningLevel], map: disabled ? "{}" : '{"reasoning":{"effort":reasoningLevel}}' } } } } as Parameters<typeof resolveNativeCodexModelConfig>[2];
    return { selection, provider, model };
  }

  it("only accepts Persistent when explicitly selected and faithfully mapped", () => {
    const { selection, provider, model } = registryFacts(500000);
    const pick = { ...selection, options: { reasoningLevel: "persistent" } };
    const resolve = (map: string, selected = pick) => resolveNativeCodexModelConfig(selected, provider,
      { ...model, config: { ...model.config, optionSpecs: { ...model.config.optionSpecs,
        reasoningLevel: { values: ["high", "persistent"], map } } } });
    expect(() => resolveNativeCodexModelConfig(pick, provider, model)).toThrow("not supported");
    expect(resolve('{"reasoning":{"effort":reasoningLevel}}').reasoningEffort).toBe("persistent");
    expect(() => resolve('{"reasoning":{"effort":"high"}}')).toThrow("Persistent");
    expect(() => resolve('{"reasoning":{"effort":"persistent"}}', selection)).toThrow("Persistent");
  });

  it.each([false, true])("translates the configured API window, including disabled reasoning (%s)", disabled => {
    const { selection, provider, model } = registryFacts(1_000_000, false, disabled);
    expect(resolveNativeCodexModelConfig(selection, provider, model)).toMatchObject({ modelId: selection.modelId, contextWindow: 1_000_000 });
    const changed = { ...model, config: { ...model.config, properties: { ...model.config.properties, contextWindow: 400_000 } } };
    expect(resolveNativeCodexModelConfig(selection, provider, changed)).toMatchObject({ contextWindow: 400_000 });
  });

  it("does not turn the protected subscription catalog's placeholder into a context limit", () => {
    const { selection, provider, model } = registryFacts(1, true);
    expect(resolveNativeCodexModelConfig(selection, provider, model)).toEqual({ authMode: "chatgpt", modelId: selection.modelId, reasoningEffort: "high" });
  });

  it("refreshes startup and resumed context per turn, including same-model edits and clearing the override", async () => {
    const remote = server(); const { options } = await fixture();
    await writeFile(options.binaryPath, "fixture executable identity");
    const known = { slug: "gpt-context", context_window: 272_000, max_context_window: 272_000, effective_context_window_percent: 95, model_messages: { instructions_template: "native prompt" }, auto_compact_token_limit: 123_000 };
    const unrelated = { slug: "unrelated", context_window: 128_000, max_context_window: 128_000 };
    mock.execFile.mockImplementation((_binary, _args, _options, cb) => cb(null, JSON.stringify({ models: [known, unrelated] }), ""));
    const spawn = mock.spawn.getMockImplementation()!;
    const catalogs: Array<{ path: string; value: { models: Array<Record<string, unknown>> } } | undefined> = [];
    mock.spawn.mockImplementation((binary, args: string[], options) => {
      const arg = args.find(value => value.startsWith("model_catalog_json="));
      const path = arg ? JSON.parse(arg.slice("model_catalog_json=".length)) as string : undefined;
      catalogs.push(path ? { path, value: JSON.parse(readFileSync(path, "utf8")) } : undefined);
      return spawn(binary, args, options);
    });
    let contextWindow: number | undefined = 1_000_000;
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async selection => ({ modelId: selection.modelId, baseUrl: "https://context.example.test/v1", apiKey: "dummy-context-key", reasoningEffort: "high", ...(contextWindow === undefined ? {} : { contextWindow }) }) });
    const selections = [
      { providerId: "provider-a", modelId: "gpt-context", options: { reasoningLevel: "high" } },
      { providerId: "provider-a", modelId: "gpt-context", options: { reasoningLevel: "high" } },
      { providerId: "provider-b", modelId: "another-model", options: { reasoningLevel: "high" } },
      { providerId: "provider-b", modelId: "another-model", options: { reasoningLevel: "high" } },
    ];
    const windows = [1_000_000, 400_000, 250_000, undefined];
    for (const [index, selection] of selections.entries()) {
      contextWindow = windows[index];
      await executor.execute(input({ inputId: `context-${index}`, modelSelection: selection }));
    }
    const threads = remote.calls.filter(m => m.method === "thread/start" || m.method === "thread/resume");
    expect(threads.map(m => (m.params?.config as Record<string, unknown>).model_context_window)).toEqual(windows);
    expect(threads.map(m => m.params?.model)).toEqual(selections.map(s => s.modelId));
    expect(remote.calls.filter(m => m.method === "thread/start")).toHaveLength(1);
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(windows.length);
    for (const [index, [, args]] of mock.spawn.mock.calls.entries()) {
      expect(args.filter((arg: string) => arg.startsWith("model_context_window="))).toEqual(windows[index] === undefined ? [] : [`model_context_window=${windows[index]}`]);
      expect(args.some((arg: string) => arg.startsWith("model_auto_compact_token_limit="))).toBe(false);
    }
    expect(threads.at(-1)?.params?.config).not.toHaveProperty("model_context_window");
    expect(mock.execFile).toHaveBeenCalledTimes(1);
    expect(mock.execFile.mock.calls[0]?.[1]).toEqual(["debug", "models", "--bundled"]);
    expect(catalogs.map((entry, index) => entry?.value.models.find(model => model.slug === selections[index]?.modelId)?.max_context_window)).toEqual(windows);
    expect(catalogs[0]?.value.models).toEqual([{ ...known, context_window: 1_000_000, max_context_window: 1_000_000 }, unrelated]);
    expect(catalogs[2]?.value.models.find(model => model.slug === "another-model")).toMatchObject({ context_window: 250_000, max_context_window: 250_000, effective_context_window_percent: 95, experimental_supported_tools: [] });
    expect(catalogs[2]?.value.models.find(model => model.slug === known.slug)).toEqual(known);
    expect(threads.map(m => (m.params?.config as Record<string, unknown>).model_catalog_json)).toEqual(catalogs.map(entry => entry?.path));
    for (const entry of catalogs) if (entry) await expect(readFile(entry.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports an invalid offline catalog before starting an official turn", async () => {
    server(); const { options } = await fixture();
    await writeFile(options.binaryPath, "incompatible fixture");
    mock.execFile.mockImplementation((_binary, _args, _options, cb) => cb(null, '{"models":[]}', ""));
    const { selection } = registryFacts(1_000_000);
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => ({ modelId: selection.modelId, baseUrl: "https://context.example.test/v1", apiKey: "dummy", contextWindow: 1_000_000 }) });
    await expect(executor.execute(input({ modelSelection: selection }))).rejects.toMatchObject({ code: "NATIVE_CODEX_MODEL_CATALOG_UNAVAILABLE" });
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid context %s before dispatch", async contextWindow => {
    server(); const { options } = await fixture();
    const facts = registryFacts(contextWindow);
    expect(() => resolveNativeCodexModelConfig(facts.selection, facts.provider, facts.model)).toThrow("context window");
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => ({ modelId: "gpt-context", baseUrl: "https://context.example.test/v1", apiKey: "dummy-context-key", contextWindow }) });
    await expect(executor.execute(input({ modelSelection: facts.selection }))).rejects.toThrow("context window");
    expect(mock.spawn).not.toHaveBeenCalled();
  });
});

describe("native context usage observations", () => {
  const counters = { totalTokens: 100_000, inputTokens: 99_000, cachedInputTokens: 80_000, outputTokens: 1_000, reasoningOutputTokens: 0 };
  const snapshot = { last: counters, total: { ...counters, totalTokens: 2_000_000, inputTokens: 1_980_000, cachedInputTokens: 1_600_000, outputTokens: 20_000 }, modelContextWindow: 828_400 };

  it("admits current-parent usage before the start response, ignoring foreign/child/stale snapshots", async () => {
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      for (const ids of [{ threadId: "foreign", turnId: "turn-1" }, { threadId: "child", turnId: "turn-1" }, { ...activeParams, turnId: "old-turn" }]) {
        emit({ method: "thread/tokenUsage/updated", params: { ...ids, tokenUsage: { privateBody: "must-not-project" } } });
      }
      emit({ method: "thread/tokenUsage/updated", params: { ...activeParams, tokenUsage: { ...snapshot, privateBody: "must-not-project" } } });
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "thread/tokenUsage/updated", params: { ...activeParams, tokenUsage: { ...snapshot, last: { ...counters, totalTokens: 10_000 }, modelContextWindow: null } } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await executor.execute(request);
    const events = request.onEvent.mock.calls.map(([event]) => event).filter(event => event.type === "tokenUsageUpdated");
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ type: "tokenUsageUpdated", tokenUsage: { last: { ...counters, cacheWriteInputTokens: 0 }, total: { ...snapshot.total, cacheWriteInputTokens: 0 }, modelContextWindow: 828_400 } });
    expect(events[1]).toMatchObject({ tokenUsage: { last: { totalTokens: 10_000 }, modelContextWindow: null } });
    expect(JSON.stringify(events)).not.toContain("must-not-project");
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
  });

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])("rejects invalid current-parent counters %s without replaying input", async invalid => {
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "thread/tokenUsage/updated", params: { ...activeParams, tokenUsage: { ...snapshot, last: { ...counters, totalTokens: invalid } } } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).rejects.toThrow("invalid token usage");
    expect(request.onEvent.mock.calls.some(([event]) => event.type === "tokenUsageUpdated")).toBe(false);
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
  });
});

describe("native waiting visibility", () => {
  it("records local RPC ACKs and first real parent output, not stale text or synthetic plan updates", async () => {
    server((message, emit) => {
      if (message.method !== "turn/start") return false;
      emit({ method: "item/agentMessage/delta", params: { ...activeParams, turnId: "old", itemId: "old", delta: "private stale" } });
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "turn/plan/updated", params: { ...activeParams, plan: [{ step: "private step", status: "pending" }] } });
      emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "answer", delta: " " } });
      emit({ method: "error", params: { ...activeParams, willRetry: true, error: { message: "private error" } } });
      emit({ method: "item/started", params: { ...activeParams, item: { type: "commandExecution", id: "call-1", command: "private command" } } });
      emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "answer", text: " private answer" } } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return true;
    });
    const { executor } = await fixture();
    const args = input();
    const facts: LocalTurnPreparationFact[] = [];
    const off = observeLocalTurnPreparation(args.inputId, (fact) => facts.push(fact), true);
    try {
      await expect(runWithLocalNativeTurn({ queryId: args.inputId, sessionId: args.sessionId, turnId: "core-turn" }, args.signal, () => executor.execute(args))).resolves.toMatchObject({ text: " private answer" });
      expect(facts.filter((fact) => fact.stage === "native_first_output")).toEqual([
        expect.objectContaining({ kind: "tool", toolCallId: "call-1", turnId: "core-turn" }),
        expect.objectContaining({ kind: "text", turnId: "core-turn" }),
      ]);
      for (const stage of ["native_process_lock", "native_initialize", "native_thread_start", "native_turn_dispatch", "native_retry_signal", "native_parent_end"])
        expect(facts).toContainEqual(expect.objectContaining({ stage, outcome: "completed", end: expect.any(Number) }));
      expect(JSON.stringify(facts)).not.toContain("private");
    } finally { off(); }
  });
  it("does not dispatch input cancelled while the waiting observation is being persisted", async () => {
    const remote = server();
    const { executor } = await fixture();
    const observed = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const controller = new AbortController();
    const running = executor.execute(input({ signal: controller.signal, onEvent: async event => {
      if (event.type === "executionStatus") { observed.resolve(); await released.promise; }
    } }));
    const rejected = expect(running).rejects.toMatchObject({ name: "AbortError" });
    await observed.promise;
    controller.abort(); released.resolve();
    await rejected;
    expect(remote.calls.some(message => message.method === "turn/start")).toBe(false);
  });

  it("reports waiting then an official retry before any text, without replaying or fake attempt counts", async () => {
    let deliver!: (message: Message) => void;
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      deliver = emit;
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "error", params: { ...activeParams, willRetry: true, error: { codexErrorInfo: { responseStreamDisconnected: {} }, message: "private-error" } } });
      return true;
    });
    const { executor } = await fixture();
    const args = input();
    const turn = executor.execute(args);
    await vi.waitFor(() => expect(args.onEvent).toHaveBeenCalledWith({ type: "executionStatus", status: "retrying" }));
    expect(args.onEvent.mock.calls.map(([event]) => event)).toEqual([{ type: "executionStatus", status: "waiting" }, { type: "executionStatus", status: "retrying" }]);
    deliver({ method: "error", params: { ...activeParams, threadId: "foreign", willRetry: true, error: {} } });
    deliver({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "answer", text: "done" } } });
    deliver({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
    await expect(turn).resolves.toMatchObject({ text: "done" });
    expect(args.onEvent.mock.calls.filter(([event]) => event.type === "executionStatus")).toHaveLength(2);
    expect(JSON.stringify(args.onEvent.mock.calls)).not.toContain("private-error");
    expect(remote.calls.filter(message => message.method === "turn/start")).toHaveLength(1);
  });
});

describe("native command input memory", () => {
  it("keeps large command output out of projected input without changing the official item or result", () => {
    const output = "command output\n".repeat(80_000);
    const item = { type: "commandExecution", id: "command-1", command: "fixture", cwd: "/project",
      status: "completed", commandActions: [{ type: "unknown", command: "fixture" }], aggregatedOutput: output };
    const projected = nativeToolInput(item);
    expect(projected).not.toHaveProperty("aggregatedOutput");
    expect(projected).toMatchObject({ command: "fixture", cwd: "/project", commandActions: item.commandActions });
    expect(item.aggregatedOutput).toBe(output);
    expect(nativeToolOutput(item, "session-1")).toBe(output);
  });

  it("omits output from running and completed child inputs and preserves the terminal result", async () => {
    const events: NativeTurnEvent[] = [];
    const observer = new NativeChildObserver(async event => { events.push(event); }, "session-1");
    await observer.collaboration({ type: "subAgentActivity", kind: "started", id: "spawn", agentThreadId: "child-1" });
    const item = { type: "commandExecution", id: "command-1", command: "fixture", aggregatedOutput: "running output" };
    await observer.notification({ method: "item/started", params: { threadId: "child-1", turnId: "child-turn", item } });
    await observer.notification({ method: "item/completed", params: { threadId: "child-1", turnId: "child-turn", item: { ...item, status: "completed", aggregatedOutput: "complete output" } } });
    const updates = events.filter(event => event.type === "subagentUpdated").flatMap(event => event.items).filter(item => item.type === "tool");
    expect(updates).toHaveLength(2);
    for (const item of updates) expect(item.input).not.toHaveProperty("aggregatedOutput");
    expect(updates.at(-1)).toMatchObject({ output: "complete output", completed: true });
  });
});

describe("native notification backlog", () => {
  it("keeps only a child's turn identity from unused item bodies when turn/started preceded its spawn", async () => {
    const observer = new NativeChildObserver(async () => {}, "parent");
    await observer.notification({ method: "turn/started", params: { threadId: "child", turn: { id: "child-turn" } } });
    await observer.collaboration({ type: "subAgentActivity", kind: "started", id: "spawn", agentThreadId: "child" });
    const delivery = nativeNotificationForDelivery({ method: "item/started", params: {
      threadId: "child", turnId: "child-turn", item: { id: "reason", type: "reasoning", text: "private-reasoning", encryptedContent: "private-cipher" },
    } }, "parent");
    expect(delivery).toEqual({ method: "item/started", params: { threadId: "child", turnId: "child-turn", item: { id: "reason", type: "reasoning" } } });
    await observer.notification(delivery!);
    expect(observer.children.get("child")).toMatchObject({ turnId: "child-turn", status: "running" });
    expect(observer.children.get("child")?.items.size).toBe(0);
    expect(JSON.stringify(delivery)).not.toContain("private-");
  });

  it("stops parsing the current stdout chunk when the consumer closes the connection", () => {
    const remote = server();
    let connection!: CodexConnection;
    const onMessage = vi.fn(() => connection.close());
    connection = new CodexConnection({ binaryPath: "fixture", args: ['model_provider="fixture"'], cwd: tmpdir(), env: {}, onMessage, onFailure: vi.fn() });
    remote.children[0]!.stdout.write(Array.from({ length: 8 }, () => JSON.stringify({ method: "ignored", params: {} })).join("\n") + "\n");
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(remote.children[0]!.kill).toHaveBeenCalledTimes(1);
  });

  it("releases the budget as notifications settle instead of limiting total turn events", async () => {
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      void (async () => {
        for (let batch = 0; batch < 4; batch++) {
          await new Promise<void>(resolve => setImmediate(resolve));
          for (let index = 0; index < 300; index++) emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "reply", delta: "x" } });
        }
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      })();
      return true;
    });
    const { executor } = await fixture();
    await expect(executor.execute(input())).resolves.toMatchObject({ threadId: "thread-1", text: "x".repeat(1200) });
    expect(remote.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  });

  it.each(["count", "bytes"])("fails closed when the pre-start %s budget is exceeded", async (kind) => {
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      const count = kind === "count" ? 1025 : 17;
      const delta = kind === "bytes" ? "x".repeat(2 * 1024 * 1024) : "x";
      for (let index = 0; index < count; index++) emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: `reply-${index}`, delta } });
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return true;
    });
    const { executor } = await fixture();
    await expect(executor.execute(input())).rejects.toMatchObject({ code: "NATIVE_CODEX_EVENT_BACKLOG_LIMIT", backlog: {
      reason: kind, pendingCount: kind === "count" ? 1024 : 15, pendingBytes: expect.any(Number), incomingBytes: expect.any(Number),
    } });
    expect(remote.children[0]!.kill).toHaveBeenCalled();
    expect(remote.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  });

  it("bounds notifications queued behind a blocked live consumer", async () => {
    let flood!: () => void;
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      flood = () => { for (let index = 0; index < 1025; index++) emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: `message-${index}`, delta: "x" } }); };
      setImmediate(() => emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "message", delta: "hello" } }));
      return true;
    });
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const { executor } = await fixture();
    const running = executor.execute(input({ onEvent: async event => { if (event.type === "textStarted") { flood(); await blocked; } } }));
    await expect(running).rejects.toMatchObject({ code: "NATIVE_CODEX_EVENT_BACKLOG_LIMIT" });
    release();
    expect(remote.children[0]!.kill).toHaveBeenCalled();
  });

  it.each([false, true])("does not budget unused official reasoning, telemetry or parent output (blocked: %s)", async blocked => {
    let release!: () => void;
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const noise = (emit: (message: Message) => void) => {
      for (let index = 0; index < 1600; index++) emit({ method: "item/reasoning/summaryTextDelta", params: { ...activeParams, itemId: "reason", delta: "private-reasoning" } });
      const delta = "unused-output".repeat(100_000);
      for (let index = 0; index < 30; index++) emit({ method: "item/commandExecution/outputDelta", params: { ...activeParams, itemId: "parent-command", delta } });
      for (const method of ["item/started", "item/completed"]) emit({ method, params: { ...activeParams, item: { type: "reasoning", id: "reason", text: "private-reasoning" } } });
      emit({ method: "codex/event/raw_response_item", params: { data: "private-reasoning" } });
      emit({ method: "thread/tokenUsage/updated", params: {} });
    };
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      if (!blocked) noise(emit);
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      finish = () => {
        if (blocked) noise(emit);
        emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "reply", text: "visible" } } });
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
        release();
      };
      setImmediate(() => {
        emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "reply", delta: "visible" } });
        if (!blocked) finish();
      });
      return true;
    });
    const events: NativeTurnEvent[] = [];
    const { executor } = await fixture();
    await expect(executor.execute(input({ onEvent: async event => {
      events.push(event);
      if (blocked && event.type === "textStarted") { finish(); await gate; }
    } }))).resolves.toMatchObject({ text: "visible" });
    expect(events.map(event => event.type)).toEqual(["executionStatus", "textStarted", "textDelta", "textCompleted"]);
    expect(events[0]).toEqual(waitingEvent);
    expect(JSON.stringify(events)).not.toContain("private-reasoning");
    expect(remote.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  });
});

describe("native pending delta delivery", () => {
  const childParams = { threadId: "child-1", turnId: "child-turn" };
  const spawn = { type: "subAgentActivity", kind: "started", id: "spawn", agentThreadId: "child-1", prompt: "Inspect" };
  const childStart = (emit: (message: Message) => void) => {
    emit({ method: "item/completed", params: { ...activeParams, item: spawn } });
    emit({ method: "turn/started", params: { threadId: "child-1", turn: { id: "child-turn" } } });
  };
  const finish = (emit: (message: Message) => void) => {
    emit({ method: "turn/completed", params: { threadId: "child-1", turn: { id: "child-turn", status: "completed" } } });
    emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
  };

  it.each([
    ["commandExecution", false], ["commandExecution", true], ["fileChange", false], ["fileChange", true],
  ] as const)("preserves a child %s burst, running totals/tail and complete final output (blocked: %s)", async (kind, blocked) => {
    const deltas = Array.from({ length: 4000 }, (_, index) => index % 2 ? "\ude00你\"\\payload\n" : "\ud83d");
    const output = deltas.join("");
    const item = { id: "child-tool", type: kind, command: "fixture", changes: [] };
    let flood!: () => void;
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      flood = () => {
        childStart(emit);
        emit({ method: "item/started", params: { ...childParams, item } });
        for (const delta of deltas) emit({ method: `item/${kind}/outputDelta`, params: { ...childParams, itemId: item.id, delta } });
        emit({ method: "item/completed", params: { ...childParams, item: { ...item, status: "completed", aggregatedOutput: output, exitCode: 0 } } });
        finish(emit);
      };
      if (!blocked) flood();
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      if (blocked) setImmediate(() => emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "hold", delta: "hold" } }));
      return true;
    });
    const events: NativeTurnEvent[] = [];
    const { executor } = await fixture();
    await expect(executor.execute(input({ onEvent: async event => {
      events.push(event);
      if (blocked && event.type === "textStarted") { flood(); await new Promise<void>(resolve => setImmediate(resolve)); }
    } }))).resolves.toMatchObject({ threadId: "thread-1" });
    const tools = events.filter(event => event.type === "subagentUpdated").flatMap(event => event.items)
      .filter(item => item.type === "tool" && item.id === "child-tool");
    const running = tools.filter(item => !item.completed);
    expect(running.length).toBeGreaterThan(1);
    expect(running.length).toBeLessThan(10);
    expect(running.every(item => item.output.length <= 4096)).toBe(true);
    expect(running.at(-1)).toMatchObject({ output: output.slice(-4096), outputBytes: Buffer.byteLength(output), outputLines: output.split("\n").length });
    expect(tools.at(-1)).toMatchObject({ output, completed: true, failed: false });
    if (kind === "commandExecution") for (const tool of tools) expect(tool.input).not.toHaveProperty("aggregatedOutput");
    expect(remote.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  });

  it("keeps a filtered notification between two otherwise combinable deltas", async () => {
    server((message, emit) => {
      if (message.method !== "turn/start") return false;
      emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "reply", delta: "before" } });
      emit({ method: "item/reasoning/summaryTextDelta", params: { ...activeParams, itemId: "reason", delta: "unused" } });
      emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "reply", delta: "after" } });
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).resolves.toMatchObject({ text: "beforeafter" });
    expect(vi.mocked(request.onEvent).mock.calls.map(([event]) => event).filter(event => event.type === "textDelta").map(event => event.delta)).toEqual(["before", "after"]);
  });

  it("keeps a child reverse request between consecutive output deltas without granting permission", async () => {
    const order: string[] = [];
    const remote = server((message, emit) => {
      if (message.id === "child-request") { order.push("request-rejected"); return true; }
      if (message.method !== "turn/start") return false;
      childStart(emit);
      emit({ method: "item/started", params: { ...childParams, item: { id: "tool", type: "commandExecution", command: "fixture" } } });
      emit({ method: "item/commandExecution/outputDelta", params: { ...childParams, itemId: "tool", delta: "before" } });
      emit({ id: "child-request", method: "item/commandExecution/requestApproval", params: { ...childParams, itemId: "tool" } });
      emit({ method: "item/commandExecution/outputDelta", params: { ...childParams, itemId: "tool", delta: "after" } });
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      finish(emit);
      return true;
    });
    const { executor } = await fixture();
    const request = input({ onEvent: async event => {
      if (event.type !== "subagentUpdated" || event.status !== "running") return;
      const tool = event.items.find(item => item.type === "tool" && item.id === "tool");
      if (tool?.type === "tool" && tool.output) order.push(tool.output);
    } });
    await executor.execute(request);
    expect(order).toEqual(["before", "request-rejected", "beforeafter"]);
    expect(remote.calls.find(call => call.id === "child-request")?.result).toEqual({ decision: "decline" });
    expect(request.requestApproval).not.toHaveBeenCalled();
  });

  it("keeps an answered question operation between pending text deltas", async () => {
    let send!: (message: Message) => void;
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      send = emit;
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      emit({ id: "question-rpc", method: "item/tool/requestUserInput", params: { ...activeParams, itemId: "question", questions: [{ id: "choose", header: "Host", question: "Choose?", options: null }] } });
      return true;
    });
    const answer = Promise.withResolvers<Record<string, string>>();
    const gate = Promise.withResolvers<void>(); const blocked = Promise.withResolvers<void>();
    const order: string[] = [];
    const { executor } = await fixture();
    const request = input({ requestUserInput: vi.fn(() => answer.promise), onEvent: async event => {
      if (event.type === "textStarted") { blocked.resolve(); await gate.promise; }
      if (event.type === "textDelta") order.push(event.delta);
      if (event.type === "toolCompleted") order.push("answer");
    } });
    const pending = executor.execute(request);
    await vi.waitFor(() => expect(request.requestUserInput).toHaveBeenCalledOnce());
    send({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "text", delta: "hold" } });
    await blocked.promise;
    send({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "text", delta: "before" } });
    answer.resolve({ "Choose?": "One" });
    await new Promise<void>(resolve => setImmediate(resolve));
    send({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "text", delta: "after" } });
    send({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
    gate.resolve();
    await pending;
    expect(order).toEqual(["hold", "before", "answer", "after"]);
    expect(remote.calls.find(call => call.id === "question-rpc")?.result).toEqual({ answers: { choose: { answers: ["One"] } } });
    expect(remote.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
  });

  it("seals pending deltas when the periodic child observation joins the sequence", async () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const gate = Promise.withResolvers<void>(); const blocked = Promise.withResolvers<void>();
    const order: string[] = [];
    let send!: (message: Message) => void;
    server((message, emit) => {
      if (message.method === "thread/read" && message.params?.threadId === "child-1") order.push("observe");
      if (message.method !== "turn/start") return false;
      send = emit;
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      childStart(emit);
      emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "text", delta: "hold" } });
      return true;
    });
    const { executor } = await fixture();
    const pending = executor.execute(input({ onEvent: async event => {
      if (event.type === "textStarted") { blocked.resolve(); await gate.promise; }
      if (event.type === "textDelta") order.push(event.delta);
    } }));
    try {
      await blocked.promise;
      send({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "text", delta: "before" } });
      const tick = interval.mock.calls.find(([, delay]) => delay === 250)?.[0];
      if (typeof tick !== "function") throw new Error("Missing native observation interval");
      tick();
      send({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "text", delta: "after" } });
      finish(send); gate.resolve();
      await pending;
      expect(order.slice(0, 4)).toEqual(["hold", "before", "observe", "after"]);
    } finally { gate.resolve(); interval.mockRestore(); }
  });

  it("interrupts after a combined output burst without replaying the input", async () => {
    const controller = new AbortController();
    const remote = server((message, emit) => {
      if (message.method !== "turn/start") return false;
      childStart(emit);
      emit({ method: "item/started", params: { ...childParams, item: { id: "tool", type: "commandExecution", command: "fixture" } } });
      for (let index = 0; index < 4000; index++) emit({ method: "item/commandExecution/outputDelta", params: { ...childParams, itemId: "tool", delta: "line\n" } });
      emit({ id: message.id, result: { turn: { id: "turn-1" } } });
      return true;
    });
    const { executor } = await fixture();
    await expect(executor.execute(input({ signal: controller.signal, onEvent: async event => {
      if (event.type === "subagentUpdated" && event.items.some(item => item.type === "tool" && item.output)) controller.abort();
    } }))).rejects.toMatchObject({ name: "AbortError" });
    expect(remote.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
    expect(remote.calls.filter(call => call.method === "turn/interrupt").map(call => call.params?.threadId).sort()).toEqual(["child-1", "thread-1"]);
    expect(remote.children[0]!.kill).toHaveBeenCalled();
  });
});

describe("native resource preference refresh", () => {
  it("reads each turn and drops sync/custom configuration when returning to defaults on the same thread", async () => {
    const { options } = await fixture();
    const customFile = join(options.codexHome, "custom.toml");
    await writeFile(customFile, '[mcp_servers.custom]\ncommand="node"\nargs=["custom.js"]\n');
    const skillDirectory = join(options.codexHome, "fixture-skill"); await mkdir(skillDirectory);
    const skill = join(skillDirectory, "SKILL.md"); await writeFile(skill, "---\nname: fixture\ndescription: Fixture\n---\nFixture");
    const rpc = server((message, emit) => {
      if (message.method === "config/read") { emit({ id: message.id, result: { config: { mcp_servers: { native: { command: "native" } } } } }); return true; }
      if (message.method === "skills/extraRoots/set") { emit({ id: message.id, result: {} }); return true; }
      if (message.method === "skills/list") { emit({ id: message.id, result: { data: [{ skills: [{ path: skill, scope: "user" }, { path: join(options.codexHome, "disabled", "SKILL.md"), scope: "repo" }], errors: [] }] } }); return true; }
      return false;
    });
    const snapshots = [
      { preferences: { codexSyncMcp: true, codexSyncSkills: true, codexUseNativeMcp: false }, mcpServers: { synced: { type: "stdio" as const, command: "node", env: { TOKEN: "fixture-secret" } } }, skillPaths: [skill], pluginReferenceWarning: "Package demo has unavailable MCP: missing. You may invoke available skills." },
      { preferences: { codexMcpConfigPath: customFile, codexSkillRoots: [skillDirectory] }, pluginReferenceWarning: "" },
      { preferences: {} },
    ];
    const resolveResources = vi.fn(async () => snapshots.shift()!);
    const executor = new NativeCodexExecutor({ ...options, resolveResources });
    for (let turn = 0; turn < 3; turn++) await executor.execute(input({ inputId: `resource-${turn}`, ...(turn === 0 ? { canonicalInput: "/real-user" } : {}) }));
    expect(resolveResources).toHaveBeenCalledTimes(3);
    expect(resolveResources).toHaveBeenNthCalledWith(1, "/real-user");
    expect(resolveResources).toHaveBeenNthCalledWith(2, "hello");
    const turns = rpc.calls.filter(call => call.method === "turn/start");
    expect(JSON.stringify(turns[0]?.params?.additionalContext)).toContain("unavailable MCP: missing");
    expect(JSON.stringify(turns[1]?.params?.additionalContext)).not.toContain("unavailable MCP: missing");
    expect(JSON.stringify(turns[1]?.params?.additionalContext)).toContain("No package MCP warnings");
    const starts = rpc.calls.filter(call => call.method === "thread/start" || call.method === "thread/resume");
    expect(starts.map(call => call.method)).toEqual(["thread/start", "thread/resume", "thread/resume"]);
    expect(starts[0]!.params?.config).toMatchObject({ mcp_servers: { native: { enabled: false } }, "skills.config": [{ path: skill, enabled: true }, expect.objectContaining({ enabled: false })] });
    expect(Object.values((starts[0]!.params?.config as { mcp_servers: object }).mcp_servers)).toContainEqual(expect.objectContaining({ env: { TOKEN: "fixture-secret" } }));
    expect(starts[1]!.params?.config).not.toHaveProperty("skills.config");
    expect((starts[1]!.params?.config as { mcp_servers: object }).mcp_servers).not.toHaveProperty("native");
    expect(starts[2]!.params).not.toHaveProperty("config");
    expect(mock.spawn.mock.calls.flatMap(call => call[1]).join(" ")).not.toContain("fixture-secret");
    expect(rpc.calls.filter(call => call.method === "skills/extraRoots/set")).toHaveLength(2);
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(3);
  });
});

describe("native title sampling", () => {
  const titleInput = () => ({ sessionId: "session-1", ...activeParams, prompt: "Return only a concise JSON title", traceContext: createRootTraceContext(), signal: new AbortController().signal });

  it.each(["api", "subscription"])("samples the exact completed %s source without starting another turn", async auth => {
    const selection = { providerId: auth === "api" ? "provider-a" : "chatgpt-subscription", modelId: "gpt-title", options: { reasoningLevel: "high" } };
    const rpc = server((message, emit) => {
      if (message.method === "account/read") { emit({ id: message.id, result: { account: { type: "chatgpt" } } }); return true; }
      if (message.method === "model/list") { emit({ id: message.id, result: { data: [{ id: "gpt-title", model: "gpt-title", displayName: "Title", supportedReasoningEfforts: [{ reasoningEffort: "high", description: "High" }, { reasoningEffort: "low", description: "Low" }], defaultReasoningEffort: "high", inputModalities: ["text"] }], nextCursor: null } }); return true; }
      if (message.method === "thread/sample") { emit({ id: message.id, result: { sourceTurnId: "turn-1", responseId: "response-title", text: '{"title":"Concise title"}' } }); return true; }
      return false;
    });
    const { options } = await fixture();
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => auth === "api" ? { modelId: "gpt-title", apiKey: "selected-key", baseUrl: "https://selected.example.test/v1", reasoningEffort: "high" } : { authMode: "chatgpt", modelId: "gpt-title", reasoningEffort: "high" } });
    const result = await executor.execute(input({ modelSelection: selection }));
    expect(result.turnId).toBe("turn-1");
    expect(await executor.generateTitle({ ...titleInput(), modelSelection: selection })).toEqual({ text: '{"title":"Concise title"}' });
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
    expect(rpc.calls.find(call => call.method === "thread/sample")?.params).toEqual({ threadId: "thread-1", expectedTurnId: "turn-1", prompt: titleInput().prompt, disableMcp: true, ...(auth === "subscription" ? { effort: "low" } : {}) });
    expect(rpc.children).toHaveLength(2);
    expect(rpc.children.every(child => child.kill.mock.calls.length === 1)).toBe(true);
    const sampleSpawn = mock.spawn.mock.calls[1]!;
    if (auth === "subscription") { expect(sampleSpawn[2].env).not.toHaveProperty("CODEX_ZCODE_API_KEY"); expect(sampleSpawn[1]).toContain('forced_login_method="chatgpt"'); }
    else {
      expect(sampleSpawn[2].env.CODEX_ZCODE_API_KEY).toBe("selected-key");
      expectConfigOptionValues(sampleSpawn[1]);
      expect(sampleSpawn[1]).toContain("model_providers.zcode_api.supports_websockets=true");
      expect(sampleSpawn[1]).toContain("model_providers.zcode_selected.supports_websockets=true");
    }
  });

  it.each(["stale", "null", "rpc-error", "abort"])("keeps %s sampling isolated from the main turn", async outcome => {
    let controller: AbortController;
    const rpc = server((message, emit) => {
      if (message.method !== "thread/sample") return false;
      if (outcome === "abort") controller.abort();
      else if (outcome === "rpc-error") emit({ id: message.id, error: { code: -32602, message: "private diagnostic" } });
      else emit({ id: message.id, result: { sourceTurnId: outcome === "stale" ? "other-turn" : "turn-1", text: outcome === "null" ? null : "title" } });
      return true;
    });
    const { executor } = await fixture(); await executor.execute(input());
    controller = new AbortController();
    const sampled = executor.generateTitle({ ...titleInput(), signal: controller.signal });
    if (outcome === "null") expect(await sampled).toEqual({ text: null });
    else await expect(sampled).rejects.toThrow();
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "thread/sample")).toHaveLength(1);
    expect(rpc.children.at(-1)?.kill).toHaveBeenCalledTimes(1);
  });

  it("rejects an unbound thread before connecting or sampling", async () => {
    const rpc = server(); const { executor } = await fixture(); await executor.execute(input());
    await expect(executor.generateTitle({ ...titleInput(), threadId: "other-thread" })).rejects.toThrow("mapping");
    expect(rpc.children).toHaveLength(1);
    expect(rpc.calls.some(call => call.method === "thread/sample")).toBe(false);
  });

  it("gives a new foreground turn priority over its pending title and releases the shared lock", async () => {
    const sampling = Promise.withResolvers<void>();
    const rpc = server(message => { if (message.method === "thread/sample") { sampling.resolve(); return true; } return false; });
    const { executor } = await fixture(); await executor.execute(input());
    const title = executor.generateTitle(titleInput());
    const rejected = expect(title).rejects.toThrow();
    await sampling.promise;
    await expect(executor.generateTitle(titleInput())).rejects.toThrow("already");
    await expect(executor.execute(input({ inputId: "foreground-next" }))).resolves.toMatchObject({ turnId: "turn-1" });
    await rejected;
    expect(rpc.calls.filter(call => call.method === "thread/sample")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(2);
    expect(rpc.children.every(child => child.kill.mock.calls.length === 1)).toBe(true);
  });

  it("cannot resume a title source locked by another executor", async () => {
    const foreground = Promise.withResolvers<void>(); let hold = false;
    const rpc = server((message, emit) => { if (hold && message.method === "turn/start") { emit({ id: message.id, result: { turn: { id: "active-turn" } } }); foreground.resolve(); return true; } return false; });
    const { executor, options } = await fixture(); await executor.execute(input());
    hold = true;
    const controller = new AbortController();
    const active = executor.execute(input({ inputId: "other-active", signal: controller.signal }));
    const rejected = expect(active).rejects.toThrow();
    await foreground.promise;
    const connections = rpc.children.length;
    await expect(new NativeCodexExecutor(options).generateTitle(titleInput())).rejects.toThrow("active");
    expect(rpc.children).toHaveLength(connections);
    expect(rpc.calls.some(call => call.method === "thread/sample")).toBe(false);
    controller.abort(); await rejected;
  });
});

describe("native ChatGPT subscription execution", () => {
  const model = { id: "subscription-model", model: "gpt-subscription", displayName: "Subscription", supportedReasoningEfforts: [{ reasoningEffort: "high", description: "High" }], defaultReasoningEffort: "high", inputModalities: ["text", "image"] };
  const selection = { providerId: "chatgpt-subscription", modelId: model.model, options: { reasoningLevel: "high" } };
  const resolved = { authMode: "chatgpt" as const, modelId: model.model, reasoningEffort: "high" as const };
  const accountServer = (signedIn = true, catalog: unknown[] = [model]) => server((message, emit) => {
    if (message.method === "account/read") { emit({ id: message.id, result: { account: signedIn ? { type: "chatgpt", email: "test@example.test", planType: "plus" } : null } }); return true; }
    if (message.method === "model/list") { emit({ id: message.id, result: { data: catalog, nextCursor: null } }); return true; }
    return false;
  });

  it("uses managed official auth without inherited API credentials or endpoint overrides", async () => {
    const rpc = accountServer(); const { options } = await fixture();
    const executor = new NativeCodexExecutor({ ...options, baseUrl: "https://stale-api.example.test", env: { OPENAI_API_KEY: "old-key", CODEX_ZCODE_API_KEY: "old-provider", OpenAI_Base_URL: "https://old.example.test" }, resolveModel: async () => resolved });
    await executor.execute(input({ modelSelection: selection }));
    const [binary, args, spawnOptions] = mock.spawn.mock.calls[0]!;
    expect(binary).toBe(options.binaryPath);
    expect(args).toContain('model_provider="openai"');
    expect(args).toContain('forced_login_method="chatgpt"');
    expect(args.join(" ")).not.toMatch(/stale-api|old\.example|env_key|requires_openai_auth=false/);
    expect(spawnOptions.env).not.toHaveProperty("OPENAI_API_KEY"); expect(spawnOptions.env).not.toHaveProperty("CODEX_ZCODE_API_KEY"); expect(spawnOptions.env).not.toHaveProperty("OpenAI_Base_URL");
    expect(rpc.calls.findIndex(call => call.method === "model/list")).toBeLessThan(rpc.calls.findIndex(call => call.method === "thread/start"));
    expect(rpc.calls.find(call => call.method === "thread/start")?.params).toMatchObject({ modelProvider: "openai", model: model.model });
    expect(rpc.calls.find(call => call.method === "turn/start")?.params).toMatchObject({ model: model.model, effort: "high" });
  });

  it("rejects signed-out and unavailable subscription models before thread creation or turn dispatch", async () => {
    let rpc = accountServer(false); let current = await fixture();
    let executor = new NativeCodexExecutor({ ...current.options, resolveModel: async () => resolved });
    await expect(executor.execute(input({ modelSelection: selection }))).rejects.toThrow("Sign in to ChatGPT subscription");
    expect(rpc.calls.some(call => call.method === "thread/start" || call.method === "turn/start")).toBe(false);
    mock.spawn.mockReset(); rpc = accountServer(true, []); current = await fixture();
    executor = new NativeCodexExecutor({ ...current.options, resolveModel: async () => resolved });
    await expect(executor.execute(input({ modelSelection: selection }))).rejects.toThrow("unavailable for the current ChatGPT subscription");
    expect(rpc.calls.some(call => call.method === "thread/start" || call.method === "turn/start")).toBe(false);
  });

  it("revalidates supported efforts and image capabilities before dispatch", async () => {
    const rpc = accountServer(true, [{ ...model, supportedReasoningEfforts: [{ reasoningEffort: "low", description: "Low" }], defaultReasoningEffort: "low" }]);
    const { options } = await fixture(); const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => resolved });
    await expect(executor.execute(input({ modelSelection: selection }))).rejects.toThrow("unavailable for the current ChatGPT subscription");
    expect(rpc.calls.some(call => call.method === "turn/start")).toBe(false);
  });
  it("does not trust a cached subscription level when the installed CLI lacks Persistent", async () => {
    const { options } = await fixture();
    await bundledEfforts(options.binaryPath, model.model, ["high"]);
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => ({ ...resolved, reasoningEffort: "persistent" }) });
    await expect(executor.execute(input({ modelSelection: { ...selection, options: { reasoningLevel: "persistent" } } })))
      .rejects.toMatchObject({ code: "NATIVE_CODEX_PERSISTENT_UNAVAILABLE" });
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it.each([true, false])("requires both CLI and live account support for Persistent (account=%s)", async enabled => {
    const { options } = await fixture();
    await bundledEfforts(options.binaryPath, model.model, ["persistent"]);
    const rpc = accountServer(true, enabled ? [{ ...model, supportedReasoningEfforts: [
      ...model.supportedReasoningEfforts, { reasoningEffort: "persistent", description: "Persistent" },
    ] }] : [model]);
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => ({ ...resolved, reasoningEffort: "persistent" }) });
    const run = executor.execute(input({ modelSelection: { ...selection, options: { reasoningLevel: "persistent" } } }));
    if (enabled) {
      await run;
      expect(rpc.calls.find(call => call.method === "turn/start")?.params).toMatchObject({ effort: "persistent" });
    } else {
      await expect(run).rejects.toThrow("unavailable for the current ChatGPT subscription");
      expect(rpc.calls.some(call => call.method === "turn/start")).toBe(false);
    }
  });

  it.each(["max", "ultra", "future-effort"])("preserves the official catalog's %s reasoning effort", async effort => {
    const rpc = accountServer(true, [{ ...model, supportedReasoningEfforts: [{ reasoningEffort: effort, description: "Official effort" }], defaultReasoningEffort: effort }]);
    const { options } = await fixture(); const executor = new NativeCodexExecutor({ ...options, resolveModel: async () => ({ ...resolved, reasoningEffort: effort }) });
    await executor.execute(input({ modelSelection: { ...selection, options: { reasoningLevel: effort } } }));
    expect(rpc.calls.find(call => call.method === "turn/start")?.params).toMatchObject({ effort });
  });

  it("resumes the same subscription thread when changing only model", async () => {
    const second = { ...model, id: "second", model: "gpt-subscription-second" };
    const rpc = accountServer(true, [model, second]); const { options } = await fixture();
    const executor = new NativeCodexExecutor({ ...options, resolveModel: async selected => ({ ...resolved, modelId: selected.modelId }) });
    await executor.execute(input({ modelSelection: selection }));
    await executor.execute(input({ inputId: "second", modelSelection: { ...selection, modelId: second.model } }));
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    expect(rpc.calls.find(call => call.method === "thread/resume")?.params).toMatchObject({ threadId: "thread-1", modelProvider: "openai", model: second.model });
    expect(rpc.calls.filter(call => call.method === "turn/start").at(-1)?.params).toMatchObject({ model: second.model });
  });

  it.each(["api-to-subscription", "subscription-to-api"])("preserves thread/history and rejects %s before dispatch", async direction => {
    const rpc = accountServer(); const { options } = await fixture();
    const subscriptionExecutor = new NativeCodexExecutor({ ...options, resolveModel: async () => resolved });
    const apiExecutor = new NativeCodexExecutor(options);
    const first = direction === "api-to-subscription" ? apiExecutor : subscriptionExecutor;
    const second = direction === "api-to-subscription" ? subscriptionExecutor : apiExecutor;
    await first.execute(input(direction === "subscription-to-api" ? { modelSelection: selection } : {}));
    await expect(second.execute(input({ inputId: "switch", ...(direction === "api-to-subscription" ? { modelSelection: selection } : {}) }))).rejects.toThrow("Create a new task to switch");
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "thread/resume")).toHaveLength(0);
  });
});

describe("native child observation", () => {
  const activity = (id: string, agentThreadId: string, kind = "started") => ({ type: "subAgentActivity", id, kind, agentThreadId, agentPath: `/root/${agentThreadId}`, model: "gpt-6.1-sol", reasoningEffort: "high" });

  it("maps new collaboration launch activities to existing Agent cards and durable launch ACKs", () => {
    const item = activity("spawn-new", "child-new");
    expect(nativeToolName(item)).toBe("Agent");
    expect(nativeToolInput(item)).toMatchObject({ executionBackend: "codex", description: "/root/child-new", subagent_type: "Codex", run_in_background: true });
    expect(JSON.parse(nativeToolOutput(item, "session"))).toMatchObject({ status: "async_launched", agentId: "child-new", childSessionId: "sess_codex_session_child-new", agentType: "Codex", description: "/root/child-new" });
  });

  it("observes parallel and nested new activities without reopening completed children on duplicates", async () => {
    const emit = vi.fn(async () => {}); const observer = new NativeChildObserver(emit, "session");
    expect(await observer.collaboration(activity("spawn-a", "a"))).toBe(true);
    expect(await observer.collaboration(activity("spawn-b", "b"))).toBe(true);
    expect(await observer.collaboration(activity("spawn-c", "c"), "a")).toBe(true);
    expect(observer.relations()).toContainEqual({ agentId: "c", parentAgentId: "a", parentToolCallId: "spawn-c", prompt: "/root/c", agentType: "Codex" });
    await observer.notification({ method: "turn/started", params: { threadId: "a", turn: { id: "child-turn" } } });
    await observer.notification({ method: "turn/completed", params: { threadId: "a", turn: { id: "child-turn", status: "completed" } } });
    const count = emit.mock.calls.length;
    expect(await observer.collaboration(activity("spawn-a", "a"))).toBe(false);
    expect(emit.mock.calls).toHaveLength(count);
    expect(observer.children.get("a")?.status).toBe("success");
    const restored = new NativeChildObserver(emit, "session"); restored.restore(observer.relations());
    expect(restored.relations()).toEqual(observer.relations()); expect(restored.running).toBe(false);
  });

  it("rejects retired nested activity items through the same child turn admission", async () => {
    const observer = new NativeChildObserver(async () => {}, "session");
    await observer.collaboration(activity("spawn", "child"));
    await observer.notification({ method: "turn/started", params: { threadId: "child", turn: { id: "old" } } });
    await observer.notification({ method: "turn/completed", params: { threadId: "child", turn: { id: "old", status: "completed" } } });
    await observer.notification({ method: "turn/started", params: { threadId: "child", turn: { id: "new" } } });
    const retired = { method: "item/completed", params: { threadId: "child", turnId: "old", item: activity("stale-launch", "phantom") } };
    await observer.notification(retired);
    expect(observer.acceptsCurrentItem(retired)).toBe(false);
    expect(observer.acceptsCurrentItem({ ...retired, params: { ...retired.params, turnId: "new" } })).toBe(true);
  });

  it("keeps nonlaunch activity hints from inventing relations, tools or terminal outcomes", async () => {
    const emit = vi.fn(async (_event: NativeTurnEvent) => {}); const observer = new NativeChildObserver(emit, "session");
    for (const kind of ["interacted", "interrupted", "completed", "unknown"]) {
      expect(await observer.collaboration(activity(`hint-${kind}`, "unknown", kind))).toBe(false);
    }
    expect(observer.relations()).toEqual([]); expect(emit).not.toHaveBeenCalled();
    await expect(observer.collaboration({ ...activity("invalid", "child"), agentThreadId: "" })).rejects.toThrow("invalid identifier");
    await observer.collaboration(activity("spawn", "child"));
    await observer.collaboration(activity("done-hint", "child", "completed"));
    expect(observer.children.get("child")?.status).toBe("running");
    await observer.notification({ method: "turn/started", params: { threadId: "child", turn: { id: "child-turn" } } });
    await observer.notification({ method: "turn/completed", params: { threadId: "child", turn: { id: "child-turn", status: "failed" } } });
    expect(observer.children.get("child")?.status).toBe("failed");
  });

  it("maps nested launch activities to Agent parts while excluding nonlaunch activity parts", async () => {
    const emit = vi.fn(async (_event: NativeTurnEvent) => {}); const observer = new NativeChildObserver(emit, "session");
    await observer.collaboration(activity("spawn-a", "a"));
    await observer.notification({ method: "item/completed", params: { threadId: "a", turnId: "child-turn", item: activity("spawn-nested", "b") } });
    await observer.notification({ method: "item/completed", params: { threadId: "a", turnId: "child-turn", item: activity("end-nested", "b", "completed") } });
    const latest = emit.mock.calls.at(-1)?.[0] as NativeTurnEvent | undefined;
    expect(latest).toMatchObject({ type: "subagentUpdated", agentId: "a", items: [expect.objectContaining({ type: "tool", name: "Agent", input: expect.objectContaining({ description: "/root/b" }), completed: true })] });
    if (latest?.type !== "subagentUpdated" || latest.items[0]?.type !== "tool") throw new Error("Missing nested launch tool");
    expect(JSON.parse(latest.items[0].output)).toMatchObject({ status: "async_launched", agentId: "b", childSessionId: "sess_codex_session_b" });
  });

  it("keeps new collaboration children alive after parent completion until the child authoritative outcome", async () => {
    let finishChild: () => void = () => {};
    const rpc = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "item/completed", params: { threadId: "foreign-thread", turnId: "turn-1", item: activity("foreign-spawn", "foreign-child") } });
      emit({ method: "item/completed", params: { ...activeParams, item: activity("stale-spawn", "stale-child") , turnId: "stale-turn" } });
      emit({ method: "item/started", params: { ...activeParams, item: activity("spawn-item", "child-1") } });
      emit({ method: "item/completed", params: { ...activeParams, item: activity("spawn-item", "child-1") } });
      emit({ method: "turn/started", params: { threadId: "child-1", turn: { id: "child-turn" } } });
      emit({ method: "item/agentMessage/delta", params: { threadId: "child-1", turnId: "child-turn", itemId: "child-text", delta: "live child" } });
      emit({ method: "turn/completed", params: { threadId: "child-1", turn: { id: "child-turn", status: "completed" } } });
      emit({ method: "turn/started", params: { threadId: "child-1", turn: { id: "followup-turn" } } });
      emit({ method: "item/agentMessage/delta", params: { threadId: "child-1", turnId: "followup-turn", itemId: "followup-text", delta: "live child" } });
      emit({ method: "item/completed", params: { threadId: "child-1", turnId: "child-turn", item: activity("stale-nested", "phantom-child") } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      for (const kind of ["interacted", "interrupted", "completed", "unknown"]) {
        emit({ method: "item/completed", params: { ...activeParams, item: activity(`hint-${kind}`, "child-1", kind) } });
      }
      finishChild = () => {
        emit({ method: "item/completed", params: { threadId: "child-1", turnId: "followup-turn", item: { type: "agentMessage", id: "followup-text", text: "live child done" } } });
        emit({ method: "turn/completed", params: { threadId: "child-1", turn: { id: "followup-turn", status: "failed" } } });
      };
      return true;
    });
    const { executor, options } = await fixture(); const request = input(); let settled = false;
    const pending = executor.execute(request).then(result => { settled = true; return result; });
    await vi.waitFor(() => expect(request.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "subagentUpdated", agentId: "child-1" })));
    expect(settled).toBe(false); expect(rpc.children[0]!.kill).not.toHaveBeenCalled();
    finishChild(); await pending;
    const events = vi.mocked(request.onEvent).mock.calls.map(([event]) => event);
    expect(events.filter(event => event.type === "toolStarted")).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ type: "toolStarted", id: "spawn-item", name: "Agent" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "toolCompleted", id: "spawn-item", name: "Agent", output: expect.stringContaining('"status":"async_launched"') }));
    expect(events).toContainEqual(expect.objectContaining({ type: "subagentUpdated", agentId: "child-1", status: "failed" }));
    expect(JSON.stringify(events)).toContain("live child done"); expect(JSON.stringify(events)).not.toMatch(/foreign-child|stale-child|phantom-child/);
    const states = await readdir(join(options.codexHome, "zcode-native"), { recursive: true });
    const relationsPath = states.find(value => value.endsWith("subagents.json"));
    expect(relationsPath).toBeDefined();
    const persisted = JSON.parse(await readFile(join(options.codexHome, "zcode-native", relationsPath!), "utf8"));
    expect(persisted.children).toEqual([{ agentId: "child-1", parentToolCallId: "spawn-item", prompt: "/root/child-1", agentType: "Codex" }]);
  });

  it("preserves parallel/nested identities, reuses a child, and rejects retired child turns", async () => {
    const emit = vi.fn(async () => {}); const observer = new NativeChildObserver(emit, "session");
    const spawn = (id: string, target: string) => ({ type: "collabAgentToolCall", id, tool: "spawnAgent", status: "completed", receiverThreadIds: [target], prompt: target });
    await observer.collaboration(spawn("spawn-a", "a"));
    await observer.collaboration(spawn("spawn-b", "b"));
    await observer.collaboration(spawn("spawn-c", "c"), "a");
    expect(observer.relations()).toContainEqual(expect.objectContaining({ agentId: "c", parentAgentId: "a", parentToolCallId: "spawn-c" }));
    await observer.notification({ method: "item/agentMessage/delta", params: { threadId: "a", turnId: "old", itemId: "text", delta: "old" } });
    await observer.notification({ method: "turn/completed", params: { threadId: "a", turn: { id: "old", status: "completed" } } });
    await observer.collaboration({ type: "collabAgentToolCall", id: "followup", tool: "sendInput", receiverThreadIds: ["a"], agentsStates: { a: { status: "running" } } });
    await observer.notification({ method: "item/agentMessage/delta", params: { threadId: "a", turnId: "new", itemId: "text", delta: "new" } });
    const count = emit.mock.calls.length;
    await observer.notification({ method: "item/agentMessage/delta", params: { threadId: "a", turnId: "old", itemId: "text", delta: "stale" } });
    await observer.notification({ method: "turn/completed", params: { threadId: "a", turn: { id: "old", status: "completed" } } });
    expect(emit.mock.calls).toHaveLength(count); expect(observer.children.get("a")?.parentToolCallId).toBe("spawn-a");
    expect(observer.children.get("a")?.status).toBe("running");
    await observer.collaboration({ type: "collabAgentToolCall", tool: "closeAgent", receiverThreadIds: ["a", "b", "c"], agentsStates: { a: { status: "shutdown" }, b: { status: "shutdown" }, c: { status: "shutdown" } } });
    expect(observer.running).toBe(false);
    const restored = new NativeChildObserver(emit, "session"); restored.restore(observer.relations());
    expect(restored.running).toBe(false); expect(restored.relations()).toEqual(observer.relations());
  });

  it("does not invent a child for a failed spawn", async () => {
    const emit = vi.fn(async () => {}); const observer = new NativeChildObserver(emit, "session");
    await observer.collaboration({ type: "collabAgentToolCall", tool: "spawnAgent", id: "failed", status: "failed", receiverThreadIds: [], agentsStates: {} });
    expect(observer.relations()).toEqual([]); expect(emit).not.toHaveBeenCalled();
  });

  it("keeps the process alive after parent completion and forwards only related child output", async () => {
    let finishChild: () => void = () => {};
    const rpc = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      const spawn = { type: "collabAgentToolCall", id: "spawn-item", tool: "spawnAgent", senderThreadId: "thread-1", status: "completed", receiverThreadIds: ["child-1"], prompt: "Inspect the child", agentsStates: { "child-1": { status: "running", message: null } } };
      emit({ method: "item/completed", params: { ...activeParams, item: spawn } });
      emit({ method: "item/agentMessage/delta", params: { threadId: "foreign-child", turnId: "child-turn", itemId: "foreign", delta: "foreign" } });
      emit({ method: "item/agentMessage/delta", params: { threadId: "child-1", turnId: "child-turn", itemId: "child-text", delta: "live child" } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      finishChild = () => {
        emit({ method: "item/completed", params: { threadId: "child-1", turnId: "child-turn", item: { type: "agentMessage", id: "child-text", text: "live child done" } } });
        emit({ method: "turn/completed", params: { threadId: "child-1", turn: { id: "child-turn", status: "completed" } } });
      };
      return true;
    });
    const { executor } = await fixture(); const request = input(); let settled = false;
    const pending = executor.execute(request).then(result => { settled = true; return result; });
    await vi.waitFor(() => expect(request.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "subagentUpdated", agentId: "child-1" })));
    expect(settled).toBe(false); expect(rpc.children[0]!.kill).not.toHaveBeenCalled();
    finishChild(); await pending;
    const events = vi.mocked(request.onEvent).mock.calls.map(([event]) => event);
    expect(events).toContainEqual(expect.objectContaining({ type: "toolStarted", name: "Agent", input: expect.objectContaining({ run_in_background: true }) }));
    expect(events).toContainEqual(expect.objectContaining({ type: "subagentUpdated", agentId: "child-1", status: "success" }));
    expect(JSON.stringify(events)).toContain("live child done"); expect(JSON.stringify(events)).not.toContain("foreign");
  });
});

describe("native automatic subagent preference", () => {
  it("defaults to explicit delegation and preserves configured developer instructions", async () => {
    const rpc = server(); const { executor } = await fixture();
    await executor.execute(input());
    expect(mock.spawn.mock.calls[0][1]).toContain("features.multi_agent=true");
    const settings = rpc.calls.find(call => call.method === "thread/start")!.params!;
    expect(settings).not.toHaveProperty("developerInstructions");
    const turn = rpc.calls.find(call => call.method === "turn/start")!.params!;
    expect(turn.additionalContext).toMatchObject({"zcode-codex-subagents": {kind:"application",value:expect.stringContaining("Do not spawn subagents unless")}});
    expect(settings).not.toHaveProperty("multiAgentMode");
  });
  it("refreshes on the same thread and applies on/off without changing user input or permissions", async () => {
    const rpc = server(); const { options } = await fixture(); let enabled = true;
    const resolveTurnPreferences = vi.fn(async () => ({ codexAutoSubagentsEnabled: enabled }));
    const executor = new NativeCodexExecutor({ ...options, resolveTurnPreferences });
    await executor.execute(input()); enabled = false;
    await executor.execute(input({ inputId: "second" }));
    expect(resolveTurnPreferences).toHaveBeenCalledTimes(2);
    const turns = rpc.calls.filter(call => call.method === "turn/start");
    expect(JSON.stringify(turns[0]!.params!.additionalContext)).toContain("Proactively delegate");
    expect(JSON.stringify(turns[0]!.params!.additionalContext)).toContain("start them concurrently");
    expect(JSON.stringify(turns[1]!.params!.additionalContext)).toContain("Do not spawn subagents unless");
    expect(JSON.stringify(turns[1]!.params!.additionalContext)).not.toContain("start them concurrently");
    expect(rpc.calls.filter(call => call.method === "turn/start").map(call => call.params!.input)).toEqual([
      [{type:"text",text:"hello",text_elements:[]}], [{type:"text",text:"hello",text_elements:[]}],
    ]);
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
  });
  it("fails before dispatch when Host preference lookup fails", async () => {
    server(); const { options } = await fixture();
    const executor = new NativeCodexExecutor({ ...options, resolveTurnPreferences: async () => { throw Error("Host unavailable"); } });
    await expect(executor.execute(input())).rejects.toThrow("Host unavailable");
    expect(mock.spawn).not.toHaveBeenCalled();
  });
});

describe("native supplemental Codex prompt", () => {
  it("refreshes custom multiline instructions and clears them on the exact same thread", async () => {
    const rpc = server(); const { options } = await fixture();
    let codexPrompt = "";
    const resolveTurnPreferences = vi.fn(async () => ({ codexPrompt, codexAutoSubagentsEnabled: true }));
    const executor = new NativeCodexExecutor({ ...options, resolveTurnPreferences });
    for (const [index, prompt] of ["", "  用中文回答。\nPreserve 😀 indentation.  ", "Changed instructions", " \n\t"].entries()) {
      codexPrompt = prompt;
      await executor.execute(input({ inputId: `prompt-${index}` }));
    }
    expect(resolveTurnPreferences).toHaveBeenCalledTimes(4);
    const turns = rpc.calls.filter(call => call.method === "turn/start");
    expect(turns.map(call => call.params!.threadId)).toEqual(Array(4).fill("thread-1"));
    const contexts = turns.map(call => call.params!.additionalContext as Record<string, { kind: string; value: string }>);
    expect(contexts[0]!["zcode-codex-prompt"]!.value).toContain("No custom Codex prompt");
    expect(contexts[1]!["zcode-codex-prompt"]).toEqual({ kind: "application", value: "  用中文回答。\nPreserve 😀 indentation.  " });
    expect(contexts[2]!["zcode-codex-prompt"]!.value).toBe("Changed instructions");
    expect(contexts[3]!["zcode-codex-prompt"]!.value).toContain("withdrawn");
    for (const context of contexts) expect(context["zcode-codex-subagents"]!.value).toContain("Proactively delegate");
    expect(turns.map(call => call.params!.input)).toEqual(Array(4).fill([{ type: "text", text: "hello", text_elements: [] }]));
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "thread/resume")).toHaveLength(3);
    for (const call of rpc.calls.filter(call => ["thread/start", "thread/resume"].includes(String(call.method)))) {
      expect(call.params).not.toHaveProperty("baseInstructions"); expect(call.params).not.toHaveProperty("developerInstructions");
    }
  });

  it("freezes a copied preference before resource resolution and keeps package warnings independent", async () => {
    const rpc = server(); const { options } = await fixture();
    const preferences = { codexPrompt: "Admitted prompt", codexAutoSubagentsEnabled: true };
    const executor = new NativeCodexExecutor({ ...options,
      resolveTurnPreferences: async () => preferences,
      resolveResources: async () => {
        preferences.codexPrompt = "Later edit"; preferences.codexAutoSubagentsEnabled = false;
        return { preferences: {}, pluginReferenceWarning: "Fixture package warning" };
      },
    });
    await executor.execute(input());
    const context = rpc.calls.find(call => call.method === "turn/start")!.params!.additionalContext;
    expect(context).toMatchObject({
      "zcode-codex-prompt": { value: "Admitted prompt" },
      "zcode-codex-subagents": { value: expect.stringContaining("Proactively delegate") },
      "zcode-plugin-mcp-availability": { value: "Fixture package warning" },
    });
  });

  it.each(["x".repeat(16001), "invalid\0prompt", 42, null])("rejects invalid prompt settings before spawning (%#)", async codexPrompt => {
    server(); const { options } = await fixture();
    const executor = new NativeCodexExecutor({ ...options, resolveTurnPreferences: async () => ({ codexPrompt: codexPrompt as string }) });
    await expect(executor.execute(input())).rejects.toMatchObject({ code: "NATIVE_CODEX_PROMPT_INVALID" });
    expect(mock.spawn).not.toHaveBeenCalled();
  });
});

describe("native question buttons", () => {
  const questions = [
    { id: "hosting", header: "Hosting", question: "Where to host?", isOther: true, isSecret: false, options: [{ label: "Existing site", description: "Keep the current URL" }, { label: "New server", description: "Deploy separately" }] },
    { id: "address", header: "Address", question: "Server address?", isOther: true, isSecret: false, options: null },
  ];
  it("waits for explicit input and returns option/custom answers under native question IDs", async () => {
    const rpc = server((m, emit) => {
      if (m.method === "turn/start") {
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        emit({ id: "question-rpc", method: "item/tool/requestUserInput", params: { ...activeParams, itemId: "question-item", questions, isBlocking: true } });
        return true;
      }
      if (m.id === "question-rpc") emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return false;
    });
    const { executor } = await fixture();
    const answer = Promise.withResolvers<Record<string, string>>();
    const request = input({ requestUserInput: vi.fn(() => answer.promise) });
    const pending = executor.execute(request);
    await vi.waitFor(() => expect(request.requestUserInput).toHaveBeenCalledOnce());
    expect(rpc.calls.some(call => call.id === "question-rpc")).toBe(false);
    expect(request.requestApproval).not.toHaveBeenCalled();
    answer.resolve({ "Where to host?": "Existing site", "Server address?": "my.example.test" });
    await pending;
    expect(rpc.calls.find(call => call.id === "question-rpc")?.result).toEqual({ answers: { hosting: { answers: ["Existing site"] }, address: { answers: ["my.example.test"] } } });
    expect(vi.mocked(request.onEvent).mock.calls.map(([event]) => event.type)).toEqual(["executionStatus", "toolStarted", "toolCompleted"]);
  });

  it("renders completed async message questions once and continues on the same thread after a completed turn", async () => {
    let turns = 0;
    const rpc = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      const turnId = `turn-${++turns}`;
      emit({ id: m.id, result: { turn: { id: turnId } } });
      const item = { type: "agentMessage", id: `message-${turns}`, text: turns === 1 ? "Choose a host" : "Answer received", questions: turns === 1 ? [{ title: "Where to host?", options: ["Existing site", "New server"] }] : null };
      emit({ method: "item/completed", params: { threadId: "thread-1", turnId, item } });
      if (turns === 1) emit({ method: "item/completed", params: { threadId: "thread-1", turnId, item } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: turnId, status: "completed" } } });
      return true;
    });
    const { executor } = await fixture();
    const answer = Promise.withResolvers<Record<string, string>>();
    const request = input({ requestUserInput: vi.fn(() => answer.promise) });
    const running = executor.execute(request);
    await vi.waitFor(() => expect(request.requestUserInput).toHaveBeenCalledOnce());
    answer.resolve({ "Where to host?": "Existing site" });
    const result = await running;
    expect(request.requestUserInput).toHaveBeenCalledOnce();
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    const continuation = rpc.calls.filter(call => call.method === "turn/start")[1];
    expect(continuation?.params?.threadId).toBe("thread-1");
    expect(JSON.stringify(continuation?.params?.input)).toContain("Existing site");
    expect(result.text).toBe("Choose a hostAnswer received");
  });

  it("keeps notifications live while awaiting an async answer and steers before the native turn completes", async () => {
    const answer = Promise.withResolvers<Record<string, string>>();
    const rpc = server((m, emit) => {
      if (m.method === "turn/start") {
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "question", text: "Choose", questions: [{ title: "Where to host?", options: ["Existing site", "New server"] }] } } });
        emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "work", delta: "Still working" } });
        return true;
      }
      if (m.method === "turn/steer") {
        emit({ id: m.id, result: { turnId: "turn-1" } });
        emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "work", text: "Still working" } } });
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
        return true;
      }
      return false;
    });
    const { executor } = await fixture();
    const controller = new AbortController();
    const request = input({ signal: controller.signal, requestUserInput: vi.fn(() => answer.promise) });
    const pending = executor.execute(request);
    void pending.catch(() => {});
    try {
      await vi.waitFor(() => expect(request.onEvent).toHaveBeenCalledWith({ type: "textDelta", itemId: "work", delta: "Still working" }));
      expect(rpc.calls.some(call => call.method === "turn/steer")).toBe(false);
      answer.resolve({ "Where to host?": "Existing site" });
      await expect(pending).resolves.toMatchObject({ text: "ChooseStill working", turnId: "turn-1" });
      expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
      expect(rpc.calls.find(call => call.method === "turn/steer")?.params).toEqual({ threadId: "thread-1", expectedTurnId: "turn-1", input: [{ type: "text", text: 'User answered the preceding questions:\n[{"Where to host?":"Existing site"}]', text_elements: [] }] });
    } finally {
      answer.resolve({}); controller.abort(); await pending.catch(() => {});
    }
  });

  it("continues once when exact turn completion wins a structured steer rejection", async () => {
    let turns = 0;
    const rpc = server((m, emit) => {
      if (m.method === "turn/start") {
        const turnId = `turn-${++turns}`;
        emit({ id: m.id, result: { turn: { id: turnId } } });
        if (turns === 1) emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "question", text: "Choose", questions: [{ title: "Where to host?" }] } } });
        else emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: turnId, status: "completed" } } });
        return true;
      }
      if (m.method === "turn/steer") {
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
        emit({ id: m.id, error: { code: -32600, message: "Private provider detail" } });
        return true;
      }
      return false;
    });
    const { executor } = await fixture();
    const result = await executor.execute(input({ requestUserInput: vi.fn(async () => ({ "Where to host?": "Existing site" })) }));
    expect(result.turnId).toBe("turn-2");
    expect(rpc.calls.filter(call => call.method === "turn/steer")).toHaveLength(1);
    const starts = rpc.calls.filter(call => call.method === "turn/start");
    expect(starts).toHaveLength(2);
    expect(JSON.stringify(starts[1]!.params!.input)).toContain("Existing site");
    expect(JSON.stringify(starts[1]!.params!.input)).not.toContain("hello");
  });

  it.each(["unsupported", "wrong-ack", "disconnect"])("does not replay an answer after %s steering", async outcome => {
    const rpc = server((m, emit) => {
      if (m.method === "turn/start") {
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "question", text: "Choose", questions: [{ title: "Where to host?" }] } } });
        return true;
      }
      if (m.method === "turn/steer") {
        if (outcome === "unsupported") emit({ id: m.id, error: { code: -32601, message: "Private provider detail" } });
        else if (outcome === "wrong-ack") emit({ id: m.id, result: { turnId: "unrelated-turn" } });
        else rpc.children[0]!.emit("exit", 1);
        return true;
      }
      return false;
    });
    const { executor } = await fixture();
    await expect(executor.execute(input({ requestUserInput: vi.fn(async () => ({ "Where to host?": "Existing site" })) }))).rejects.toBeDefined();
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "turn/steer")).toHaveLength(1);
  });

  it("delivers separately answered cards once when the original turn ends during steering", async () => {
    let turns = 0;
    const rpc = server((m, emit) => {
      if (m.method === "turn/start") {
        const turnId = `turn-${++turns}`;
        emit({ id: m.id, result: { turn: { id: turnId } } });
        if (turns === 1) for (const id of ["one", "two"]) emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id, text: id, questions: [{ title: id }] } } });
        return true;
      }
      if (m.method === "turn/steer") {
        const turnId = String(m.params!.expectedTurnId);
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: turnId, status: "completed" } } });
        if (turnId === "turn-1") emit({ id: m.id, error: { code: -32600, message: "Turn ended" } });
        else emit({ id: m.id, result: { turnId } });
        return true;
      }
      return false;
    });
    const { executor } = await fixture();
    const result = await executor.execute(input({ requestUserInput: vi.fn(async request => ({ [request.questions[0]!.question]: "Explicit answer" })) }));
    expect(result.turnId).toBe("turn-2");
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(2);
    const steers = rpc.calls.filter(call => call.method === "turn/steer");
    expect(steers.map(call => call.params!.expectedTurnId)).toEqual(["turn-1", "turn-2"]);
    expect(JSON.stringify(steers[1]!.params!.input)).toContain("two");
  });

  it("holds completion until every async question settles and sends no input for a declined question", async () => {
    const answers = [Promise.withResolvers<Record<string, string>>(), Promise.withResolvers<Record<string, string>>()];
    let asked = 0;
    const rpc = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      for (const id of ["one", "two"]) emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id, text: id, questions: [{ title: id }] } } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return true;
    });
    const { executor } = await fixture();
    let finished = false;
    const request = input({ requestUserInput: vi.fn(() => answers[asked++]!.promise) });
    const pending = executor.execute(request).then(result => { finished = true; return result; });
    await vi.waitFor(() => expect(request.requestUserInput).toHaveBeenCalledTimes(2));
    answers[1]!.resolve({});
    await vi.waitFor(() => expect(request.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "toolCompleted", id: "native-question:two" })));
    expect(finished).toBe(false);
    answers[0]!.resolve({});
    await pending;
    expect(finished).toBe(true);
    expect(rpc.calls.filter(call => call.method === "turn/start")).toHaveLength(1);
    expect(rpc.calls.some(call => call.method === "turn/steer")).toBe(false);
  });

  it.each(["cancel", "disconnect"])("settles every pending async question on %s", async outcome => {
    const rpc = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      for (const id of ["one", "two"]) emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id, text: id, questions: [{ title: id }] } } });
      return true;
    });
    const { executor } = await fixture(); const controller = new AbortController();
    const request = input({ signal: controller.signal, requestUserInput: vi.fn(async (_request, options) => new Promise<Record<string, string>>((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    })) });
    const pending = executor.execute(request);
    await vi.waitFor(() => expect(request.requestUserInput).toHaveBeenCalledTimes(2));
    if (outcome === "cancel") controller.abort(); else rpc.children[0]!.emit("exit", 1);
    await expect(pending).rejects.toBeDefined();
    expect(rpc.calls.some(call => call.method === "turn/steer")).toBe(false);
  });

  it.each(["cancel", "disconnect"])("settles a pending question on %s without fabricating an answer", async outcome => {
    const rpc = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ id: "question-rpc", method: "item/tool/requestUserInput", params: { ...activeParams, itemId: "question-item", questions } });
      return true;
    });
    const { executor } = await fixture(); const controller = new AbortController();
    const request = input({ signal: controller.signal, requestUserInput: vi.fn(async (_request, options) => {
      return new Promise<Record<string, string>>((_resolve, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    }) });
    const pending = executor.execute(request);
    await vi.waitFor(() => expect(request.requestUserInput).toHaveBeenCalledOnce());
    if (outcome === "cancel") controller.abort(); else rpc.children[0]!.emit("exit", 1);
    await expect(pending).rejects.toBeDefined();
    expect(rpc.calls.some(call => call.id === "question-rpc")).toBe(false);
  });
});

describe("native image inputs", () => {
  const image = { type: "image" as const, mediaType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=" };

  it("sends images and attachment text in order on both new and resumed threads", async () => {
    const rpc = server(); const { executor } = await fixture();
    for (const text of ["describe these", ""]) {
      await executor.execute(input({ text, inputId: `image-${text || "only"}`, attachments: [image, { type: "text", text: "image notes" }, image] }));
    }
    const turns = rpc.calls.filter(call => call.method === "turn/start");
    expect(turns.map(call => call.params?.input)).toEqual(["describe these", ""].map(text => [
      ...(text ? [{ type: "text", text, text_elements: [] }] : []),
      { type: "image", url: image.dataUrl },
      { type: "text", text: "image notes", text_elements: [] },
      { type: "image", url: image.dataUrl },
    ]));
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "thread/resume")).toHaveLength(1);
  });

  it.each([
    { type: "image" as const, mediaType: "image/png", dataUrl: "https://example.test/private.png" },
    { type: "image" as const, mediaType: "image/jpeg", dataUrl: image.dataUrl },
    { type: "file" as const, mediaType: "application/pdf", dataUrl: "data:application/pdf;base64,JVBERg==" },
  ])("rejects invalid or unsupported media before touching a native thread: $type $mediaType", async attachment => {
    server(); const { executor } = await fixture();
    await expect(executor.execute(input({ attachments: [attachment] }))).rejects.toThrow(/Native Codex.*(image|attachment)/);
    expect(mock.spawn).not.toHaveBeenCalled();
  });
});

describe("native video file inputs", () => {
  const bytes = Buffer.from("000000186674797069736f6d0000020069736f6d69736f32", "hex");
  const video = { type: "video" as const, mediaType: "video/mp4", dataUrl: `data:video/mp4;base64,${bytes.toString("base64")}` };

  it("gives native tools the exact original bytes for local and Web uploads on new and resumed turns", async () => {
    const rpc = server(); const { executor, options } = await fixture();
    const image = { type: "image" as const, mediaType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=" };
    const paths: string[] = [];
    for (const source of [undefined, { uri: "artifact://web-upload/ignored.mp4", name: "../../ignored.mp4", mimeType: "video/mp4" }]) {
      await executor.execute(input({ inputId: `video-${paths.length}`, attachments: [{ ...video, source }, { type: "text", text: "after video" }, image] }));
      const turn = rpc.calls.filter(call => call.method === "turn/start").at(-1)!;
      const items = turn.params!.input as Array<{ type: string; text: string }>;
      expect(items.map(item => item.type)).toEqual(["text", "text", "text", "image"]);
      expect(items[3]).toMatchObject({ type: "image", url: image.dataUrl });
      expect(items[0]!.text).toBe("hello");
      expect(items[2]!.text).toBe("after video");
      expect(items[1]!.text).toContain("not inline video");
      expect(items[1]!.text).not.toContain("base64");
      expect(items[1]!.text).not.toContain("artifact://");
      const path = JSON.parse(items[1]!.text.split("\n").find(line => line.startsWith("Path: "))!.slice("Path: ".length)) as string;
      expect(path.startsWith(join(options.codexHome, "zcode-native"))).toBe(true);
      expect(path.endsWith(".mp4")).toBe(true);
      expect(await readFile(path)).toEqual(bytes);
      paths.push(path);
    }
    for (const path of paths) expect(await readFile(path)).toEqual(bytes);
    expect(rpc.calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    expect(rpc.calls.filter(call => call.method === "thread/resume")).toHaveLength(1);
  });

  it.each([
    { ...video, dataUrl: "data:video/mp4;base64," },
    { ...video, dataUrl: "https://example.test/private.mp4" },
    { ...video, dataUrl: "data:video/webm;base64,AAAA" },
    { ...video, dataUrl: "data:video/mp4;base64,A!==" },
    { ...video, dataUrl: "data:video/mp4;base64,AAA" },
    { ...video, mediaType: "video/unknown" },
    { ...video, mediaType: "constructor", dataUrl: "data:constructor;base64,AAAA" },
    { ...video, dataUrl: `data:video/mp4;base64,${"A".repeat(30 * 1024 * 1024 / 3 * 4 + 4)}` },
  ])("rejects invalid video before native spawn without exposing its body", async attachment => {
    server(); const { executor } = await fixture();
    await expect(executor.execute(input({ attachments: [attachment] }))).rejects.toMatchObject({ code: "NATIVE_CODEX_VIDEO_INVALID" });
    expect(mock.spawn).not.toHaveBeenCalled();
  });
});

describe("project Codex discovery", () => {
  async function binary(path: string) {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "test executable");
    await chmod(path, 0o700);
    return await realpath(path);
  }

  it("uses an explicit native binary and fails for invalid overrides without PATH fallback", async () => {
    const { root } = await fixture();
    const installed = await binary(join(root, "installed", process.platform === "win32" ? "codex.exe" : "codex"));
    expect(await discoverNativeCodexBinary({ env: {}, binaryPath: installed })).toBe(installed);
    await expect(discoverNativeCodexBinary({ env: { PATH: join(root, "installed") }, binaryPath: join(root, "missing") })).rejects.toThrow("ZCODE_CODEX_BINARY");
    await expect(discoverNativeCodexBinary({ env: {}, binaryPath: await binary(join(root, "codex.cmd")) })).rejects.toThrow("native executable");
  });

  it("finds PATH binaries without requiring a workspace environment opt-in", async () => {
    const { root } = await fixture();
    const installed = await binary(join(root, "on-path", process.platform === "win32" ? "codex.exe" : "codex"));
    expect(await discoverNativeCodexBinary({ env: { PATH: join(root, "on-path") } })).toBe(installed);
    await expect(discoverNativeCodexBinary({ env: { PATH: "" } })).rejects.toThrow("Install the official Codex CLI");
  });

  it.each(["codex", "codex-win32-x64"])("resolves Windows npm %s vendor layouts without running cmd wrappers", async name => {
    const { root } = await fixture();
    const prefix = join(root, "npm prefix");
    await binary(join(prefix, "codex.cmd"));
    const installed = await binary(join(prefix, "node_modules", "@openai", name, "vendor", "x86_64-pc-windows-msvc", "codex", "codex.exe"));
    expect(await discoverNativeCodexBinary({ env: { Path: prefix }, platform: "win32", arch: "x64" })).toBe(installed);
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it("finds the Windows Codex app vendor executable", async () => {
    const { root } = await fixture();
    const installed = await binary(join(root, "Programs", "Codex", "package", "vendor", "aarch64-pc-windows-msvc", "bin", "codex.exe"));
    expect(await discoverNativeCodexBinary({ env: { LOCALAPPDATA: root }, platform: "win32", arch: "arm64" })).toBe(installed);
  });

  it.each([
    ["linux", "x64", "x86_64-unknown-linux-musl"],
    ["darwin", "arm64", "aarch64-apple-darwin"],
  ] as const)("finds official npm native packages on %s/%s", async (platform, arch, target) => {
    const { root } = await fixture();
    const prefix = join(root, "prefix");
    const installed = await binary(join(prefix, "lib", "node_modules", "@openai", `codex-${platform}-${arch}`, "vendor", target, "bin", "codex"));
    expect(await discoverNativeCodexBinary({ env: { PATH: join(prefix, "bin") }, platform, arch })).toBe(installed);
  });

  it("rejects home overrides inside the project and relative binary overrides", async () => {
    const { root, options } = await fixture();
    const installed = await binary(join(root, process.platform === "win32" ? "codex.exe" : "codex"));
    await expect(createNativeCodexExecutor({ workspacePath: options.workspacePath, env: { ZCODE_CODEX_BINARY: installed, ZCODE_CODEX_HOME: join(options.workspacePath, "data") } })).rejects.toThrow("outside the project");
    expect(await readdir(options.workspacePath)).toEqual([]);
    await expect(discoverNativeCodexBinary({ env: {}, binaryPath: "codex" })).rejects.toThrow("absolute native executable");
  });

  it("uses a separate Host data home and ignores the user's default CODEX_HOME", async () => {
    const remote = server();
    const { root, options } = await fixture();
    const installed = await binary(join(root, "codex.exe"));
    const userHome = join(root, "user-codex");
    await mkdir(userHome);
    await writeFile(join(userHome, "config.toml"), "untouched = true\n");
    const env = { ZCODE_CODEX_BINARY: installed, ZCODE_DATA_BASE_DIR: join(root, "host-data"), CODEX_HOME: userHome };
    const executor = await createNativeCodexExecutor({ workspacePath: options.workspacePath, env });
    await executor.execute(input());
    expect(remote.calls.some(call => call.method === "turn/start")).toBe(true);
    expect(mock.spawn.mock.calls[0][2].env.CODEX_HOME).toBe(await realpath(join(root, "host-data", ".zcode", "codex-home")));
    expect(await readFile(join(userHome, "config.toml"), "utf8")).toBe("untouched = true\n");
    expect(await readdir(userHome)).toEqual(["config.toml"]);
    const override = join(root, "explicit-home");
    const second = await createNativeCodexExecutor({ workspacePath: options.workspacePath, env: { ...env, ZCODE_CODEX_HOME: override } });
    await second.execute(input({ sessionId: "second" }));
    expect(mock.spawn.mock.calls[1][2].env.CODEX_HOME).toBe(await realpath(override));
  });
});

describe("native Codex transport", () => {
  describe("safe response stream failures", () => {
    const safeMessage = "Official Codex could not complete the response stream. Check the API provider and network before sending again.";
    const terminalMethods = ["error", "turn/completed"] as const;
    const variants = ["responseStreamConnectionFailed", "responseStreamDisconnected", "responseTooManyFailedAttempts"] as const;
    const terminal = (emit: (message: Message) => void, method: typeof terminalMethods[number], error: unknown) => {
      emit(method === "error"
        ? { method, params: { ...activeParams, willRetry: false, error } }
        : { method, params: { threadId: "thread-1", turn: { id: "turn-1", status: "failed", error } } });
    };

    describe("exact encrypted-context diagnostics", () => {
      const providerCode = "encrypted_context_invalid";
      const safeProviderMessage = "The API provider rejected the encrypted continuation context. Inspect the original Codex thread before continuing. (Provider: encrypted_context_invalid)";
      const providerBody = (extra: Record<string, unknown> = {}) => JSON.stringify({ error: {
        code: providerCode, type: "invalid_request_error", message: "Bearer private-provider-key", param: "private-item", ...extra,
      } });

      it("validates only the exact shared provider code and uses a fixed display message", () => {
        expect(nativeCodexProviderErrorCode(providerCode)).toBe(providerCode);
        expect(nativeCodexProviderErrorMessage(providerCode)).toBe(safeProviderMessage);
        for (const value of [undefined, null, {}, [providerCode], "other", "invalid_encrypted_content", `${providerCode} `, `prefix-${providerCode}`]) {
          expect(nativeCodexProviderErrorCode(value)).toBeUndefined();
        }
      });

      it.each(terminalMethods.flatMap(method => ["other", "badRequest"].flatMap(kind => [false, true].map(retry => ({ method, kind, retry })))))
      ("retains an exact provider code before stream inheritance via $method ($kind, retry: $retry)", async ({ method, kind, retry }) => {
        const remote = server((m, emit) => {
          if (m.method !== "turn/start") return false;
          emit({ id: m.id, result: { turn: { id: "turn-1" } } });
          if (retry) emit({ method: "error", params: { ...activeParams, willRetry: true,
            error: { codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } } } } });
          terminal(emit, method, { codexErrorInfo: kind, message: providerBody(), additionalDetails: "private-provider-details" });
          return true;
        });
        const { executor } = await fixture();
        const failure = await executor.execute(input()).catch(error => error);
        expect(failure).toMatchObject({ code: "NATIVE_CODEX_TURN_FAILED", nativeErrorKind: kind, nativeErrorSource: method,
          nativeErrorInherited: false, nativeProviderErrorCode: providerCode, message: safeProviderMessage });
        expect(failure).not.toHaveProperty("httpStatusCode");
        expect(JSON.stringify(failure) + String(failure)).not.toMatch(/private-provider-key|private-item|private-provider-details/);
        expect(mock.spawn).toHaveBeenCalledTimes(1);
        await expect(executor.execute(input())).rejects.toThrow("will not be replayed");
        expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
      });

      it("accepts the complete JSON body at the UTF-8 byte boundary and rejects larger bodies", async () => {
        const empty = providerBody({ message: "" });
        const atLimit = providerBody({ message: "x".repeat(8192 - Buffer.byteLength(empty, "utf8")) });
        expect(Buffer.byteLength(atLimit, "utf8")).toBe(8192);
        const bodies = [atLimit, atLimit + " ", providerBody({ message: "中".repeat(3000) })];
        expect(bodies[2]!.length).toBeLessThan(8192);
        expect(Buffer.byteLength(bodies[2]!, "utf8")).toBeGreaterThan(8192);
        let next = 0;
        server((m, emit) => {
          if (m.method !== "turn/start") return false;
          emit({ id: m.id, result: { turn: { id: "turn-1" } } });
          terminal(emit, "error", { codexErrorInfo: "other", message: bodies[next++] });
          return true;
        });
        const { executor } = await fixture();
        for (let index = 0; index < bodies.length; index++) {
          const failure = await executor.execute(input({ inputId: `provider-size-${index}` })).catch(error => error);
          if (index === 0) expect(failure).toMatchObject({ nativeProviderErrorCode: providerCode, message: safeProviderMessage });
          else expect(failure).not.toHaveProperty("nativeProviderErrorCode");
        }
      });

      it.each(terminalMethods)("rejects prose, malformed bodies, unknown codes and nonmatching envelopes via %s", async method => {
        const valid = providerBody();
        const bodies: unknown[] = [undefined, null, { error: { code: providerCode, type: "invalid_request_error" } },
          `provider error: ${valid}`, `${valid} trailing`, valid.slice(0, -1), JSON.stringify(valid), `[${valid}]`,
          JSON.stringify({ code: providerCode, type: "invalid_request_error" }), JSON.stringify({ error: [JSON.parse(valid).error] }),
          providerBody({ code: "invalid_encrypted_content" }), providerBody({ code: `${providerCode} ` }), providerBody({ code: [providerCode] }),
          providerBody({ type: "invalid_request_error " }), providerBody({ type: undefined }), providerBody({ code: undefined }),
          JSON.stringify({ error: null }), "null"];
        let next = 0;
        server((m, emit) => {
          if (m.method !== "turn/start") return false;
          emit({ id: m.id, result: { turn: { id: "turn-1" } } });
          terminal(emit, method, { codexErrorInfo: "other", message: bodies[next++], additionalDetails: valid });
          return true;
        });
        const { executor } = await fixture();
        for (let index = 0; index < bodies.length; index++) {
          const failure = await executor.execute(input({ inputId: `invalid-provider-${method}-${index}` })).catch(error => error);
          expect(failure).toMatchObject({ nativeErrorKind: "other", nativeErrorInherited: false });
          expect(failure).not.toHaveProperty("nativeProviderErrorCode");
          expect(failure.message).not.toBe(safeProviderMessage);
          expect(JSON.stringify(failure) + String(failure)).not.toMatch(/private-provider-key|private-item/);
        }
      });

      it("does not use provider JSON to replace a different or malformed official category", async () => {
        const kinds: unknown[] = [undefined, null, {}, { other: {} }, "unknown", "contextWindowExceeded", { responseStreamDisconnected: { httpStatusCode: 502 } }];
        let next = 0;
        server((m, emit) => {
          if (m.method !== "turn/start") return false;
          emit({ id: m.id, result: { turn: { id: "turn-1" } } });
          terminal(emit, "error", { codexErrorInfo: kinds[next++], message: providerBody() });
          return true;
        });
        const { executor } = await fixture();
        for (let index = 0; index < kinds.length; index++) {
          const failure = await executor.execute(input({ inputId: `provider-category-${index}` })).catch(error => error);
          expect(failure).not.toHaveProperty("nativeProviderErrorCode");
        }
      });

      it("does not carry provider details to a later turn and keeps an official retry nonterminal", async () => {
        let turn = 0;
        const remote = server((m, emit) => {
          if (m.method !== "turn/start") return false;
          emit({ id: m.id, result: { turn: { id: "turn-1" } } });
          if (++turn === 1) {
            emit({ method: "error", params: { ...activeParams, willRetry: true, error: { codexErrorInfo: "other", message: providerBody() } } });
            emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
          } else terminal(emit, "error", { codexErrorInfo: "other" });
          return true;
        });
        const { executor } = await fixture();
        await expect(executor.execute(input())).resolves.toMatchObject({ threadId: "thread-1" });
        const failure = await executor.execute(input({ inputId: "next-provider-turn" })).catch(error => error);
        expect(failure).toMatchObject({ nativeErrorKind: "other", nativeErrorInherited: false });
        expect(failure).not.toHaveProperty("nativeProviderErrorCode");
        expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(2);
      });
    });

    const stringKinds = ["contextWindowExceeded", "sessionBudgetExceeded", "usageLimitExceeded", "rateLimitExceeded", "flexUnavailable", "serverOverloaded", "modelNotFound", "policyCapacityUnavailable", "cyberPolicy", "misalignmentPolicyViolation", "tooManyDenials", "internalServerError", "unauthorized", "badRequest", "threadRollbackFailed", "sandboxError", "other"];
    it.each(terminalMethods)("retains known official string classifications via %s without provider text", async method => {
      let next = 0;
      const remote = server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        terminal(emit, method, { codexErrorInfo: stringKinds[next++], message: "Bearer secret-provider-key", additionalDetails: "private-response", misalignment: { steer: "private-command" } });
        return true;
      });
      const { executor } = await fixture();
      for (const kind of stringKinds) {
        const failure = await executor.execute(input({ inputId: `known-${method}-${kind}` })).catch(error => error);
        expect(failure).toMatchObject({ code: "NATIVE_CODEX_TURN_FAILED", nativeErrorKind: kind, nativeErrorSource: method, nativeErrorInherited: false });
        expect(failure.message).toContain(`Codex: ${kind}`);
        expect(JSON.stringify(failure) + String(failure)).not.toMatch(/secret-provider-key|private-response|private-command/);
      }
      expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(stringKinds.length);
    });

    it.each(terminalMethods)("retains HTTP connection failure and non-steerable kinds via %s", async method => {
      const categories = [{ httpConnectionFailed: { httpStatusCode: 503, private: "private-detail" } }, { activeTurnNotSteerable: { turnKind: "compact", private: "private-detail" } }];
      let next = 0;
      server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        terminal(emit, method, { codexErrorInfo: categories[next++], message: "secret-provider-key" });
        return true;
      });
      const { executor } = await fixture();
      const http = await executor.execute(input({ inputId: `http-${method}` })).catch(error => error);
      expect(http).toMatchObject({ nativeErrorKind: "httpConnectionFailed", nativeErrorSource: method, httpStatusCode: 503 });
      expect(http.message).toContain("HTTP 503");
      const compact = await executor.execute(input({ inputId: `compact-${method}` })).catch(error => error);
      expect(compact).toMatchObject({ nativeErrorKind: "activeTurnNotSteerable", nativeErrorSource: method });
      expect(compact).not.toHaveProperty("httpStatusCode");
      expect(JSON.stringify([http, compact])).not.toMatch(/secret-provider-key|private-detail|turnKind/);
    });

    it.each(variants.flatMap(variant => terminalMethods.map(method => ({ variant, method }))))("classifies $variant from $method without exposing provider details or replaying", async ({ variant, method }) => {
      const remote = server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        terminal(emit, method, { message: "Bearer secret-key", additionalDetails: "private-provider-details", codexErrorInfo: { [variant]: { httpStatusCode: 502, private: "private-provider-details" } } });
        return true;
      });
      const { executor } = await fixture();
      const failure = await executor.execute(input()).then(() => undefined, error => error as Error);
      expect(failure).toMatchObject({ code: "NATIVE_CODEX_RESPONSE_STREAM_FAILED", httpStatusCode: 502, message: `${safeMessage} (HTTP 502)` });
      expect(failure).toMatchObject({ nativeErrorKind: variant, nativeErrorSource: method, nativeErrorInherited: false });
      expect(String(failure) + JSON.stringify(failure)).not.toMatch(/secret-key|private-provider-details/);
      await expect(executor.execute(input())).rejects.toThrow("will not be replayed");
      expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
    });

    it.each([100, 599, 99, 600, 502.5, "502", null, undefined])("validates HTTP status %s independently of the category", async httpStatusCode => {
      server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        terminal(emit, "error", { message: "secret-key", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode } } });
        return true;
      });
      const { executor } = await fixture();
      const failure = await executor.execute(input()).then(() => undefined, error => error as Error);
      expect(failure).toMatchObject({ code: "NATIVE_CODEX_RESPONSE_STREAM_FAILED" });
      if (httpStatusCode === 100 || httpStatusCode === 599) {
        expect(failure).toMatchObject({ httpStatusCode, message: `${safeMessage} (HTTP ${httpStatusCode})` });
      } else {
        expect(failure).not.toHaveProperty("httpStatusCode");
        expect(failure?.message).toBe(safeMessage);
      }
    });

    it.each(terminalMethods)("keeps malformed or unknown categories generic for %s", async method => {
      const categories: unknown[] = [undefined, null, "responseStreamDisconnected", "private-provider-kind", [], { other: { httpStatusCode: 502 } }, { responseStreamDisconnected: { httpStatusCode: 502 }, other: {} }, { badRequest: {} }, { activeTurnNotSteerable: { turnKind: "private-turn" } }];
      let nextCategory = 0;
      const remote = server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        terminal(emit, method, { message: "secret-key", additionalDetails: "private-provider-details", codexErrorInfo: categories[nextCategory++] });
        return true;
      });
      const { executor } = await fixture();
      for (let index = 0; index < categories.length; index++) {
        const failure = await executor.execute(input({ inputId: `invalid-category-${index}` })).then(() => undefined, error => error as Error);
        expect(failure?.message).toBe(method === "error" ? "Official Codex reported a turn error." : "Official Codex turn failed. Inspect its thread before submitting another input.");
        expect(failure).not.toHaveProperty("httpStatusCode");
        expect(failure).not.toHaveProperty("code", "NATIVE_CODEX_RESPONSE_STREAM_FAILED");
        expect(failure).not.toHaveProperty("nativeErrorKind");
        expect(failure).toHaveProperty("nativeErrorSource", method);
        expect(String(failure) + JSON.stringify(failure)).not.toMatch(/secret-key|private-provider-details/);
      }
      expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(categories.length);
    });

    it.each(terminalMethods.flatMap(method => [null, 502].map(httpStatusCode => ({ method, httpStatusCode }))))("inherits only the latest structured retry for terminal other via $method (HTTP $httpStatusCode)", async ({ method, httpStatusCode }) => {
      const remote = server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        for (const status of [503, httpStatusCode]) emit({ method: "error", params: { ...activeParams, willRetry: true,
          error: { message: "secret retry detail", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } } } } });
        terminal(emit, method, { message: "secret final detail", additionalDetails: "private-provider-details", codexErrorInfo: "other" });
        return true;
      });
      const { executor } = await fixture();
      const failure = await executor.execute(input()).then(() => undefined, error => error as Error);
      expect(failure).toMatchObject({ code: "NATIVE_CODEX_RESPONSE_STREAM_FAILED", message: httpStatusCode === null ? safeMessage : `${safeMessage} (HTTP 502)` });
      expect(failure).toMatchObject({ nativeErrorKind: "responseStreamDisconnected", nativeErrorSource: method, nativeErrorInherited: true });
      if (httpStatusCode === null) expect(failure).not.toHaveProperty("httpStatusCode");
      else expect(failure).toHaveProperty("httpStatusCode", 502);
      expect(String(failure) + JSON.stringify(failure)).not.toMatch(/secret|private-provider-details/);
      expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
    });

    it.each(terminalMethods)("does not inherit retry diagnostics for non-other or missing terminal categories via %s", async method => {
      const categories: unknown[] = ["badRequest", "futureUnknownCategory", undefined, null, {}, { other: {} }];
      let category = 0;
      server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        emit({ method: "error", params: { ...activeParams, willRetry: true, error: { codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } } } } });
        terminal(emit, method, { message: "secret-key", codexErrorInfo: categories[category++] });
        return true;
      });
      const { executor } = await fixture();
      for (let index = 0; index < categories.length; index++) {
        const failure = await executor.execute(input({ inputId: `non-other-${index}` })).then(() => undefined, error => error as Error);
        if (categories[index] === "badRequest") {
          expect(failure?.message).toContain("Codex: badRequest");
          expect(failure).toHaveProperty("nativeErrorKind", "badRequest");
        } else expect(failure?.message).toBe(method === "error" ? "Official Codex reported a turn error." : "Official Codex turn failed. Inspect its thread before submitting another input.");
        expect(failure).toHaveProperty("nativeErrorInherited", false);
        expect(failure).not.toHaveProperty("code", "NATIVE_CODEX_RESPONSE_STREAM_FAILED");
        expect(failure).not.toHaveProperty("httpStatusCode");
      }
    });

    it.each(terminalMethods)("clears a previous stream retry when the latest retry is not structured stream failure via %s", async method => {
      const categories: unknown[] = ["badRequest", "other", undefined, { responseStreamDisconnected: {}, other: {} }];
      let category = 0;
      server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        for (const codexErrorInfo of [{ responseStreamDisconnected: { httpStatusCode: 502 } }, categories[category++]]) {
          emit({ method: "error", params: { ...activeParams, willRetry: true, error: { codexErrorInfo } } });
        }
        terminal(emit, method, { message: "secret-key", codexErrorInfo: "other" });
        return true;
      });
      const { executor } = await fixture();
      for (let index = 0; index < categories.length; index++) {
        const failure = await executor.execute(input({ inputId: `latest-retry-${index}` })).then(() => undefined, error => error as Error);
        expect(failure).not.toHaveProperty("code", "NATIVE_CODEX_RESPONSE_STREAM_FAILED");
        expect(failure).not.toHaveProperty("httpStatusCode");
      }
    });

    it.each([false, true])("does not let stale or foreign retry notifications seed or overwrite active retry diagnostics (seeded: %s)", async seeded => {
      server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        const retry = (params: Record<string, unknown>, codexErrorInfo: unknown) => emit({ method: "error", params: { ...params, willRetry: true, error: { codexErrorInfo } } });
        if (seeded) retry(activeParams, { responseStreamDisconnected: { httpStatusCode: 502 } });
        for (const params of [{ ...activeParams, turnId: "stale-turn" }, { ...activeParams, threadId: "foreign-thread" }]) {
          retry(params, { responseStreamDisconnected: { httpStatusCode: 504 } });
          retry(params, "badRequest");
        }
        terminal(emit, "error", { codexErrorInfo: "other" });
        return true;
      });
      const { executor } = await fixture();
      const failure = await executor.execute(input()).then(() => undefined, error => error as Error);
      if (seeded) expect(failure).toMatchObject({ code: "NATIVE_CODEX_RESPONSE_STREAM_FAILED", httpStatusCode: 502 });
      else {
        expect(failure).toMatchObject({ nativeErrorKind: "other", nativeErrorInherited: false });
        expect(failure).not.toHaveProperty("httpStatusCode");
      }
    });

    it.each([false, true])("clears retry diagnostics before a subsequent turn (async question continuation: %s)", async asyncContinuation => {
      let turns = 0;
      const remote = server((m, emit) => {
        if (m.method !== "turn/start") return false;
        const turnId = `turn-${++turns}`;
        emit({ id: m.id, result: { turn: { id: turnId } } });
        if (turns === 1) {
          emit({ method: "error", params: { ...activeParams, willRetry: true, error: { codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } } } } });
          if (asyncContinuation) emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "question", text: "Choose", questions: [{ title: "Continue?", options: ["Yes", "No"] }] } } });
          emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: turnId, status: "completed" } } });
        } else emit({ method: "error", params: { threadId: "thread-1", turnId, willRetry: false, error: { codexErrorInfo: "other" } } });
        return true;
      });
      const { executor } = await fixture();
      const request = input({ requestUserInput: vi.fn(async () => ({ "Continue?": "Yes" })) });
      if (!asyncContinuation) await executor.execute(request);
      const failure = await executor.execute(asyncContinuation ? request : input({ inputId: "second-turn" })).then(() => undefined, error => error as Error);
      expect(failure).toMatchObject({ nativeErrorKind: "other", nativeErrorInherited: false });
      expect(failure).not.toHaveProperty("code", "NATIVE_CODEX_RESPONSE_STREAM_FAILED");
      expect(failure).not.toHaveProperty("httpStatusCode");
      expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(2);
      expect(remote.calls.filter(m => m.method === "thread/start")).toHaveLength(1);
    });

    it("ignores retrying and stale errors before a successful completion", async () => {
      const remote = server((m, emit) => {
        if (m.method !== "turn/start") return false;
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        const error = { message: "secret-key", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } } };
        emit({ method: "error", params: { ...activeParams, willRetry: true, error } });
        emit({ method: "error", params: { ...activeParams, threadId: "foreign-thread", willRetry: false, error } });
        emit({ method: "error", params: { ...activeParams, turnId: "stale-turn", willRetry: false, error } });
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "stale-turn", status: "failed", error } } });
        emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "recovered", text: "completed after native retry" } } });
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
        return true;
      });
      const { executor } = await fixture(); const request = input();
      await expect(executor.execute(request)).resolves.toMatchObject({ text: "completed after native retry", threadId: "thread-1" });
      expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
      expect(mock.spawn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(vi.mocked(request.onEvent).mock.calls)).not.toContain("secret-key");
    });
  });

  it("forwards compact item identity and lifecycle without adapter-owned dedupe", async () => {
    server((m, emit) => {
      if (m.method !== "turn/start") return false;
      const item = { type: "contextCompaction", id: "compact-1" };
      // 原生事件可能先于 turn/start 应答，仍需沿既有缓冲顺序传给 Core。
      emit({ method: "item/started", params: { ...activeParams, item } });
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      for (const method of ["item/started", "item/completed", "item/completed", "item/started"]) {
        emit({ method, params: { ...activeParams, item } });
      }
      emit({ method: "item/completed", params: { ...activeParams, item: { ...item, id: "completed-only" } } });
      emit({ method: "thread/compacted", params: activeParams });
      emit({ method: "thread/compacted", params: activeParams });
      emit({ method: "item/started", params: { ...activeParams, turnId: "stale-turn", item } });
      emit({ method: "item/completed", params: { ...activeParams, threadId: "stale-thread", item } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    expect(await executor.execute(request)).toEqual({ text: "", threadId: "thread-1", turnId: "turn-1", toolCallCount: 0 });
    expect(vi.mocked(request.onEvent).mock.calls.map(([event]) => event)).toEqual([
      waitingEvent,
      ...["contextCompactionStarted", "contextCompactionStarted", "contextCompactionCompleted", "contextCompactionCompleted", "contextCompactionStarted"].map(type => ({ type, ...activeParams, itemId: "compact-1" })),
      { type: "contextCompactionCompleted", ...activeParams, itemId: "completed-only" },
    ]);
  });

  it.each(["error", "interrupted", "failed"])("propagates %s without inventing compact completion", async outcome => {
    server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "item/started", params: { ...activeParams, item: { type: "contextCompaction", id: "pending" } } });
      emit({ method: "thread/compacted", params: activeParams });
      if (outcome === "error") emit({ method: "error", params: activeParams });
      else emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: outcome } } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).rejects.toBeDefined();
    expect(vi.mocked(request.onEvent).mock.calls.map(([event]) => event)).toEqual([waitingEvent, { type: "contextCompactionStarted", ...activeParams, itemId: "pending" }]);
  });
  it.each([false, true])("preserves item boundaries across tools (same item: %s)", async sameItem => {
    server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      const notify = (method: string, item: Record<string, unknown>) => emit({ method, params: { ...activeParams, item } });
      notify("item/started", { type: "agentMessage", id: "before" });
      notify("item/started", { type: "agentMessage", id: "before" });
      emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "before", delta: "before" } });
      if (!sameItem) {
        notify("item/completed", { type: "agentMessage", id: "before", text: "before" });
        notify("item/completed", { type: "agentMessage", id: "before", text: "before" });
      }
      for (const id of ["tool-a", "tool-b"]) {
        notify("item/started", { type: "commandExecution", id });
        notify("item/completed", { type: "commandExecution", id, aggregatedOutput: "ok" });
      }
      const itemId = sameItem ? "before" : "after";
      // No delta: completed-item text must produce one identified suffix before completion.
      notify("item/completed", { type: "agentMessage", id: itemId, text: sameItem ? "beforeafter" : "after" });
      notify("item/completed", { type: "agentMessage", id: itemId, text: sameItem ? "beforeafter" : "after" });
      notify("item/started", { type: "agentMessage", id: itemId });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return true;
    });
    const { executor } = await fixture();
    const request = input();
    expect(await executor.execute(request)).toEqual({ text: "beforeafter", threadId: "thread-1", turnId: "turn-1", toolCallCount: 2 });
    const itemId = sameItem ? "before" : "after";
    const events = vi.mocked(request.onEvent).mock.calls.map(([event]) => event);
    expect(events.map(event => event.type)).toEqual(["executionStatus", "textStarted", "textDelta", ...(!sameItem ? ["textCompleted"] : []), "toolStarted", "toolCompleted", "toolStarted", "toolCompleted", ...(!sameItem ? ["textStarted"] : []), "textDelta", "textCompleted"]);
    expect(events.filter(event => event.type === "textDelta")).toEqual([{ type: "textDelta", itemId: "before", delta: "before" }, { type: "textDelta", itemId, delta: "after" }]);
  });

  it("rejects changed repeated completion without duplicating observed text", async () => {
    server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      for (const text of ["done", "done again"]) emit({ method: "item/completed", params: { ...activeParams, item: { type: "agentMessage", id: "msg", text } } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).rejects.toMatchObject({ code: "NATIVE_CODEX_FINAL_TEXT_MISMATCH" });
    expect(vi.mocked(request.onEvent).mock.calls.map(([event]) => event)).toEqual([waitingEvent, { type: "textStarted", itemId: "msg" }, { type: "textDelta", itemId: "msg", delta: "done" }, { type: "textCompleted", itemId: "msg" }]);
  });

  it("retains identified partial text on provider failure", async () => {
    server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "item/agentMessage/delta", params: { ...activeParams, itemId: "partial", delta: "shown" } });
      emit({ method: "error", params: activeParams });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).rejects.toThrow("turn error");
    expect(vi.mocked(request.onEvent).mock.calls.map(([event]) => event)).toEqual([waitingEvent, { type: "textStarted", itemId: "partial" }, { type: "textDelta", itemId: "partial", delta: "shown" }]);
  });

  it("routes each admitted selection and scoped key through startup, thread resume and turn RPC", async () => {
    const remote = server(); const { options } = await fixture();
    const resolveModel = vi.fn(async (selection: NonNullable<Parameters<NativeCodexExecutor["execute"]>[0]["modelSelection"]>) => ({
      modelId: selection.modelId, baseUrl: `https://${selection.providerId}.example.test/v1`,
      apiKey: `dummy-${selection.providerId}`, reasoningEffort: selection.options!.reasoningLevel as "high" | "xhigh" | "low",
    }));
    const executor = new NativeCodexExecutor({ ...options, model: "launcher-model", baseUrl: "https://launcher.example.test/v1", env: { CODEX_ZCODE_API_KEY: "launcher-key" }, resolveModel });
    const first = { providerId: "provider-a", modelId: "deepseek-v4.1-flash", options: { reasoningLevel: "high" } };
    const second = { providerId: "provider-b", modelId: "gpt-test", options: { reasoningLevel: "xhigh" } };
    const third = { ...second, options: { reasoningLevel: "low" } };
    await executor.execute(input({ modelSelection: first }));
    await executor.execute(input({ inputId: "input-2", modelSelection: second }));
    await executor.execute(input({ inputId: "input-3", modelSelection: third }));
    expect(resolveModel.mock.calls.map(([selection]) => selection)).toEqual([first, second, third]);
    expect(remote.calls.find(m => m.method === "thread/start")?.params).toMatchObject({ model: first.modelId, modelProvider: "zcode_api", config: { model_reasoning_effort: "high" } });
    expect(remote.calls.filter(m => m.method === "thread/resume").map(m => m.params)).toEqual([
      expect.objectContaining({ threadId: "thread-1", model: second.modelId, modelProvider: "zcode_api", config: { model_reasoning_effort: "xhigh" } }),
      expect.objectContaining({ threadId: "thread-1", model: third.modelId, modelProvider: "zcode_api", config: { model_reasoning_effort: "low" } }),
    ]);
    expect(remote.calls.filter(m => m.method === "turn/start").map(m => ({ model: m.params?.model, effort: m.params?.effort }))).toEqual([{ model: first.modelId, effort: "high" }, { model: second.modelId, effort: "xhigh" }, { model: third.modelId, effort: "low" }]);
    for (const [index, selection] of [first, second, third].entries()) {
      const [, args, spawnOptions] = mock.spawn.mock.calls[index]!;
      expect(args).toContain(`model_providers.zcode_api.base_url=${JSON.stringify(`https://${selection.providerId}.example.test/v1`)}`);
      expect(args).toContain(`model_providers.zcode_selected.base_url=${JSON.stringify(`https://${selection.providerId}.example.test/v1`)}`);
      expect(args).toContain('shell_environment_policy.exclude=["CODEX_ZCODE_API_KEY"]');
      expectConfigOptionValues(args);
      expect(args).toContain("model_providers.zcode_api.supports_websockets=true");
      expect(args).toContain("model_providers.zcode_selected.supports_websockets=true");
      expect(JSON.stringify(args)).not.toContain("dummy-");
      expect(spawnOptions.env.CODEX_ZCODE_API_KEY).toBe(`dummy-${selection.providerId}`);
    }
    expect(executor).toBeDefined();
  });

  it.each(["zcode_api", "zcode_selected"])("preserves %s thread identity while selecting provider B", async savedProvider => {
    const { options } = await fixture();
    const remote = server((m, emit) => {
      if (m.method !== "thread/read") return false;
      emit({ id: m.id, result: { thread: { id: "thread-1", cwd: options.workspacePath, modelProvider: savedProvider } } }); return true;
    });
    await new NativeCodexExecutor({ ...options, provider: savedProvider }).execute(input());
    const resolveModel = vi.fn(async () => ({ modelId: "provider-b-model", baseUrl: "http://127.0.0.1:41112/provider-b/v1", apiKey: "dummy-provider-b", reasoningEffort: "low" as const }));
    await new NativeCodexExecutor({ ...options, env: { CODEX_ZCODE_API_KEY: "stale-provider-a" }, resolveModel }).execute(input({ inputId: "next", modelSelection: { providerId: "provider-b", modelId: "provider-b-model", options: { reasoningLevel: "low" } } }));
    expect(remote.calls.filter(m => m.method === "thread/start")).toHaveLength(1);
    expect(remote.calls.filter(m => m.method === "thread/read").map(m => m.params)).toEqual([{ threadId: "thread-1", includeTurns: false }]);
    expect(remote.calls.findIndex(m => m.method === "thread/read")).toBeLessThan(remote.calls.findIndex(m => m.method === "thread/resume"));
    expect(remote.calls.find(m => m.method === "thread/resume")?.params).toMatchObject({ modelProvider: savedProvider, model: "provider-b-model", config: { model_reasoning_effort: "low" } });
    expect(remote.calls.filter(m => m.method === "turn/start").at(-1)?.params).toMatchObject({ model: "provider-b-model", effort: "low" });
    const [, args, child] = mock.spawn.mock.calls[1]!;
    expect(args).toContain('model_provider="zcode_api"');
    for (const alias of ["zcode_api", "zcode_selected"]) {
      expect(args.filter((arg: string) => arg === `model_providers.${alias}.base_url="http://127.0.0.1:41112/provider-b/v1"`)).toHaveLength(1);
      expect(args).toContain(`model_providers.${alias}.env_key="CODEX_ZCODE_API_KEY"`);
    }
    expect(child.env.CODEX_ZCODE_API_KEY).toBe("dummy-provider-b");
    expect(JSON.stringify(args)).not.toContain("dummy-provider-b");
    const state = join(options.codexHome, "zcode-native");
    const workspaceDir = join(state, (await readdir(state))[0]);
    const sessionDir = join(workspaceDir, (await readdir(workspaceDir))[0]);
    expect(JSON.parse(await readFile(join(sessionDir, "thread.json"), "utf8"))).not.toHaveProperty("provider");
  });

  it.each([
    { id: "wrong-thread", modelProvider: "zcode_api" },
    { modelProvider: undefined }, { modelProvider: "bad.alias" }, { cwd: "wrong-workspace" },
  ])("fails closed for invalid thread metadata %j", async mismatch => {
    const { executor, options } = await fixture();
    const remote = server((m, emit) => {
      if (m.method !== "thread/read") return false;
      emit({ id: m.id, result: { thread: { id: "thread-1", cwd: options.workspacePath, modelProvider: "zcode_api", ...mismatch } } }); return true;
    });
    await executor.execute(input());
    await expect(executor.execute(input({ inputId: "next" }))).rejects.toThrow("thread metadata");
    expect(remote.calls.filter(m => m.method === "thread/start")).toHaveLength(1);
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
    expect(remote.calls.filter(m => m.method === "thread/resume")).toHaveLength(0);
  });

  it("rejects an unresolved explicit selection before spawn instead of using launcher defaults", async () => {
    server(); const { options } = await fixture();
    const selection = { providerId: "missing", modelId: "missing", options: { reasoningLevel: "high" } };
    await expect(new NativeCodexExecutor(options).execute(input({ modelSelection: selection }))).rejects.toThrow("resolver is unavailable");
    await expect(new NativeCodexExecutor({ ...options, resolveModel: () => { throw new Error("unsupported effort"); } }).execute(input({ modelSelection: selection }))).rejects.toThrow("unsupported effort");
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it("opts in only the exact configured workspace and requires explicit paths", async () => {
    const { options } = await fixture();
    expect(createNativeCodexExecutorFromEnv(options.workspacePath, {})).toBeUndefined();
    const env = { ZCODE_CODEX_WORKSPACE: options.workspacePath, ZCODE_CODEX_BINARY: options.binaryPath, CODEX_HOME: options.codexHome };
    expect(createNativeCodexExecutorFromEnv(`${options.workspacePath}-other`, env)).toBeUndefined();
    expect(createNativeCodexExecutorFromEnv(options.workspacePath, env)).toBeInstanceOf(NativeCodexExecutor);
    expect(() => createNativeCodexExecutorFromEnv(options.workspacePath, { ZCODE_CODEX_WORKSPACE: options.workspacePath })).toThrow("absolute");
  });

  it("handshakes without a shell, serializes events and resumes durable threads across instances", async () => {
    const remote = server(); const { executor, options } = await fixture();
    let active = 0; let max = 0; const events: NativeTurnEvent[] = [];
    const first = input({ onEvent: async event => { active++; max = Math.max(max, active); await new Promise(resolve => setTimeout(resolve, 5)); events.push(event); active--; } });
    expect(await executor.execute(first)).toEqual({ text: "你好", threadId: "thread-1", turnId: "turn-1", toolCallCount: 0 });
    expect(max).toBe(1); expect(events).toEqual([waitingEvent, { type: "textStarted", itemId: "msg" }, { type: "textDelta", itemId: "msg", delta: "你" }, { type: "textDelta", itemId: "msg", delta: "好" }, { type: "textCompleted", itemId: "msg" }]);
    await new NativeCodexExecutor(options).execute(input({ inputId: "input-2" }));
    expect(remote.calls.filter(m => m.method === "thread/start")).toHaveLength(1);
    expect(remote.calls.filter(m => m.method === "thread/resume")).toHaveLength(1);
    expect(remote.calls.map(m => m.method).slice(0, 4)).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
    expect(remote.calls.find(m => m.method === "thread/start")?.params).toMatchObject({ sandbox: "workspace-write", approvalPolicy: "on-request", model: "gpt-6.1-sol", modelProvider: "zcode_api" });
    expect(mock.spawn.mock.calls[0][2]).toMatchObject({ shell: false, windowsHide: true, env: { CODEX_HOME: options.codexHome, TEST_CREDENTIAL: "must-not-log" } });
    expect(remote.children.every(child => child.kill.mock.calls.length === 1)).toBe(true);
  });

  it.each([
    ["yolo", false, "danger-full-access", "never", "dangerFullAccess"],
    ["plan", false, "read-only", "never", "readOnly"],
    ["yolo", true, "read-only", "never", "readOnly"],
    ["build", false, "workspace-write", "on-request", "workspaceWrite"],
    ["edit", false, "workspace-write", "on-request", "workspaceWrite"],
    ["auto", false, "workspace-write", "on-request", "workspaceWrite"],
    ["guarded", false, "workspace-write", "untrusted", "workspaceWrite"],
  ] as const)("applies %s plan=%s at startup, thread and turn boundaries", async (mode, planEnabled, sandbox, approvalPolicy, type) => {
    const remote = server(); const { executor } = await fixture();
    await executor.execute(input({ permission: { mode, planEnabled } }));
    expect(mock.spawn.mock.calls[0][1]).toEqual(expect.arrayContaining([`sandbox_mode=${JSON.stringify(sandbox)}`, `approval_policy=${JSON.stringify(approvalPolicy)}`]));
    expect(remote.calls.find(m => m.method === "thread/start")?.params).toMatchObject({ sandbox, approvalPolicy });
    expect(remote.calls.find(m => m.method === "turn/start")?.params).toMatchObject({ approvalPolicy, sandboxPolicy: { type } });
  });

  it("overrides persisted yolo permissions on resume and isolates another session", async () => {
    const remote = server(); const { executor } = await fixture();
    await executor.execute(input({ permission: { mode: "yolo", planEnabled: false } }));
    await executor.execute(input({ inputId: "next", permission: { mode: "build", planEnabled: false } }));
    await executor.execute(input({ sessionId: "other", inputId: "other" }));
    expect(remote.calls.find(m => m.method === "thread/resume")?.params).toMatchObject({ sandbox: "workspace-write", approvalPolicy: "on-request" });
    expect(remote.calls.filter(m => m.method === "turn/start").map(m => m.params?.sandboxPolicy)).toEqual([
      { type: "dangerFullAccess" }, expect.objectContaining({ type: "workspaceWrite" }), expect.objectContaining({ type: "workspaceWrite" }),
    ]);
    expect(remote.calls.filter(m => m.method === "thread/start")).toHaveLength(2);
  });

  it("forwards approval denial and translates command tools while ignoring stale events", async () => {
    const remote = server((m, emit) => {
      if (m.method === "turn/start") {
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        emit({ method: "item/agentMessage/delta", params: { ...activeParams, turnId: "stale", itemId: "bad", delta: "stale" } });
        emit({ method: "item/started", params: { ...activeParams, item: { type: "commandExecution", id: "cmd", command: "pwd" } } });
        emit({ id: 900, method: "item/commandExecution/requestApproval", params: { ...activeParams, itemId: "cmd", command: "pwd", reason: "permission" } });
        return true;
      }
      if (m.id === 900 && m.result) {
        emit({ method: "item/completed", params: { ...activeParams, item: { type: "commandExecution", id: "cmd", status: "declined", aggregatedOutput: "denied" } } });
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
        return true;
      }
      return false;
    });
    const { executor } = await fixture(); const request = input();
    expect(await executor.execute(request)).toEqual({ text: "", threadId: "thread-1", turnId: "turn-1", toolCallCount: 1 });
    expect(request.requestApproval).toHaveBeenCalledWith(expect.objectContaining({ id: "900", toolCallId: "cmd", name: "Bash", input: expect.objectContaining({ command: "pwd" }), reason: "permission" }));
    expect(remote.calls.find(m => m.id === 900)?.result).toEqual({ decision: "decline" });
    expect(vi.mocked(request.onEvent).mock.calls.map(([event]) => event.type)).toEqual(["executionStatus", "toolStarted", "toolCompleted"]);
    expect(vi.mocked(request.onEvent).mock.calls.find(([event]) => event.type === "toolCompleted")?.[0]).toMatchObject({ failed: true, output: "denied" });
  });

  it.each([
    { kind: "commandExecution", name: "Bash", rpcId: 902, decision: "allow", reply: "accept", first: true },
    { kind: "commandExecution", name: "Bash", rpcId: "approval-command", decision: "deny", reply: "decline", first: false },
    { kind: "fileChange", name: "Edit", rpcId: "approval-file", decision: "allow", reply: "accept", first: true },
    { kind: "fileChange", name: "Edit", rpcId: 0, decision: "deny", reply: "decline", first: false },
  ] as const)("keeps $kind approval $rpcId separate from its item (approval first: $first)", async ({ kind, name, rpcId, decision, reply, first }) => {
    const toolCallId = "native-tool-item";
    const item = { type: kind, id: toolCallId, ...(kind === "commandExecution" ? { command: "Get-Location", cwd: "workspace" } : { changes: [{ path: "example.txt", kind: { type: "update" }, diff: "+test" }] }) };
    const params = { ...activeParams, itemId: toolCallId, startedAtMs: 1, ...(kind === "commandExecution" ? { kind: "command", environmentId: null, command: "Get-Location", cwd: "workspace" } : { grantRoot: null }) };
    const events: NativeTurnEvent[] = [];
    const remote = server((m, emit) => {
      if (m.method === "turn/start") {
        emit({ id: m.id, result: { turn: { id: "turn-1" } } });
        if (!first) emit({ method: "item/started", params: { ...activeParams, item } });
        emit({ id: rpcId, method: `item/${kind}/requestApproval`, params });
        return true;
      }
      if (m.id === rpcId && m.result) {
        // 重复、迟到的 started/completed 不能再次建卡或增加工具计数。
        emit({ method: "item/started", params: { ...activeParams, item } });
        emit({ method: "item/started", params: { ...activeParams, item } });
        const completed = { ...activeParams, item: { ...item, status: decision === "allow" ? "completed" : "declined", aggregatedOutput: "done" } };
        emit({ method: "item/completed", params: completed });
        emit({ method: "item/completed", params: completed });
        emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
        return true;
      }
      return false;
    });
    const { executor } = await fixture();
    const requestApproval = vi.fn(async (request: NativeTurnApproval) => {
      expect(request).toEqual({ id: String(rpcId), toolCallId, name, input: params });
      expect(events).toEqual([waitingEvent, expect.objectContaining({ type: "toolStarted", id: toolCallId, name, input: expect.objectContaining(kind === "commandExecution" ? { command: "Get-Location" } : { type: "fileChange" }) })]);
      return decision;
    });
    expect(await executor.execute(input({ onEvent: async event => { await Promise.resolve(); events.push(event); }, requestApproval }))).toMatchObject({ toolCallCount: 1 });
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(remote.calls.filter(m => m.id === rpcId)).toEqual([{ id: rpcId, result: { decision: reply } }]);
    expect(events.map(event => event.type)).toEqual(["executionStatus", "toolStarted", "toolCompleted"]);
  });

  it.each([undefined, null, 42, "", "   ", " item ", "item\n", "x".repeat(513)])("fails closed for invalid approval item ID %j", async itemId => {
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ id: "invalid-item", method: "item/commandExecution/requestApproval", params: { ...activeParams, itemId, command: "Get-Location" } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).rejects.toThrow("invalid tool item identifier");
    expect(remote.calls.find(m => m.id === "invalid-item")).toEqual({ id: "invalid-item", error: expect.objectContaining({ code: -32602 }) });
    expect(request.requestApproval).not.toHaveBeenCalled();
    expect(vi.mocked(request.onEvent).mock.calls).toEqual([[waitingEvent]]);
    await expect(executor.execute(request)).rejects.toThrow("will not be replayed");
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
  });

  it.each([{ threadId: "wrong" }, { turnId: "wrong" }, { threadId: undefined }, { turnId: undefined }])("rejects approval outside the exact active thread/turn %j", async mismatch => {
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ id: "stale", method: "item/fileChange/requestApproval", params: { ...activeParams, ...mismatch, itemId: "edit" } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).rejects.toThrow("does not belong to the active turn");
    expect(remote.calls.find(m => m.id === "stale")?.error).toMatchObject({ code: -32600 });
    expect(request.requestApproval).not.toHaveBeenCalled();
    expect(vi.mocked(request.onEvent).mock.calls).toEqual([[waitingEvent]]);
  });

  it("answers approval broker errors without granting permission or replaying input", async () => {
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ id: "broker-error", method: "item/fileChange/requestApproval", params: { ...activeParams, itemId: "edit" } });
      return true;
    });
    const { executor } = await fixture();
    const request = input({ requestApproval: async () => { throw new Error("broker unavailable"); } });
    await expect(executor.execute(request)).rejects.toThrow("broker unavailable");
    expect(remote.calls.find(m => m.id === "broker-error")).toEqual({ id: "broker-error", error: expect.objectContaining({ code: -32603 }) });
    await expect(executor.execute(request)).rejects.toThrow("will not be replayed");
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
  });

  it("interrupts even if cancellation occurs before the turn/start response", async () => {
    const controller = new AbortController();
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      controller.abort();
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      return true;
    });
    const { executor } = await fixture();
    await expect(executor.execute(input({ signal: controller.signal }))).rejects.toMatchObject({ name: "AbortError" });
    expect(remote.calls.find(m => m.method === "turn/interrupt")?.params).toEqual(activeParams);
  });

  it("fails unsupported user questions visibly without granting permission", async () => {
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ id: "q", method: "item/unknown/requestInput", params: { ...activeParams } });
      return true;
    });
    const { executor } = await fixture(); const request = input();
    await expect(executor.execute(request)).rejects.toThrow("unsupported interaction");
    expect(remote.calls.find(m => m.id === "q")?.error).toMatchObject({ code: -32601 });
    expect(request.requestApproval).not.toHaveBeenCalled();
  });

  it("does not replay duplicate input IDs or silently fork failed resumes", async () => {
    const { executor, options } = await fixture();
    const first = server();
    await executor.execute(input());
    await expect(executor.execute(input())).rejects.toThrow("will not be replayed");
    expect(first.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
    const next = server((m, emit) => { if (m.method === "thread/read") { emit({ id: m.id, result: { thread: { id: "thread-1", cwd: options.workspacePath, modelProvider: "zcode_api" } } }); return true; } if (m.method !== "thread/resume") return false; emit({ id: m.id, error: { code: -32600, message: "secret provider error", data: { key: "secret" } } }); return true; });
    await expect(new NativeCodexExecutor(options).execute(input({ inputId: "next" }))).rejects.toThrow("Codex thread/resume failed (-32600).");
    await expect(new NativeCodexExecutor(options).execute(input({ inputId: "third" }))).rejects.toThrow("Codex thread/resume failed (-32600).");
    expect(next.calls.some(m => m.method === "thread/start" || m.method === "turn/start")).toBe(false);
  });

  it("redacts provider details from safe RPC failure diagnostics", async () => {
    const remote = server((m, emit) => {
      if (m.method !== "thread/read") return false;
      emit({ id: m.id, error: { code: -32600, message: "Bearer secret-key", data: { apiKey: "secret-data" } } }); return true;
    });
    const { executor } = await fixture(); await executor.execute(input());
    const error = await executor.execute(input({ inputId: "read-error" })).then(() => undefined, value => value as Error);
    expect(error?.message).toBe("Codex thread/read failed (-32600).");
    expect(error?.message).not.toContain("secret");
  });

  it("distinguishes malformed RPC responses from coded failures", async () => {
    const remote = server((m, emit) => { if (m.method !== "thread/read") return false; emit({ id: m.id, error: { message: "not a string", data: { apiKey: "secret-data" } } }); return true; });
    const { executor } = await fixture(); await executor.execute(input());
    const error = await executor.execute(input({ inputId: "invalid-response" })).then(() => undefined, value => value as Error);
    expect(error?.message).toBe("Codex thread/read returned an invalid response.");
  });

  it("rejects concurrent session ownership and aborts without waiting for approval UI", async () => {
    let approvalReady!: () => void; const ready = new Promise<void>(resolve => { approvalReady = resolve; });
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ id: 901, method: "item/fileChange/requestApproval", params: { ...activeParams, itemId: "edit-waiting", startedAtMs: 1 } }); return true;
    });
    const { executor, options } = await fixture(); const controller = new AbortController();
    let resolveApproval!: (decision: "allow" | "deny") => void;
    const request = input({ signal: controller.signal, requestApproval: async () => { approvalReady(); return await new Promise<"allow" | "deny">(resolve => { resolveApproval = resolve; }); } });
    const pending = executor.execute(request);
    await ready;
    expect(vi.mocked(request.onEvent).mock.calls).toEqual([[waitingEvent], [expect.objectContaining({ type: "toolStarted", id: "edit-waiting", name: "Edit" })]]);
    await expect(new NativeCodexExecutor(options).execute(input({ inputId: "concurrent" }))).rejects.toThrow("already active");
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    resolveApproval("allow");
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(remote.calls.find(m => m.method === "turn/interrupt")).toBeDefined();
    expect(remote.calls.some(m => m.id === 901)).toBe(false);
    expect(remote.children[0].kill).toHaveBeenCalledTimes(1);
    await expect(executor.execute(input())).rejects.toThrow("will not be replayed");
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
  });

  it("reports remote turn failures and process exits without replaying", async () => {
    const remote = server((m, emit) => {
      if (m.method !== "turn/start") return false;
      emit({ id: m.id, result: { turn: { id: "turn-1" } } });
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "failed", error: { message: "credential must not escape" } } } });
      return true;
    });
    const { executor } = await fixture();
    await expect(executor.execute(input())).rejects.toThrow("Official Codex turn failed");
    expect(remote.calls.filter(m => m.method === "turn/start")).toHaveLength(1);
    const disconnected = server((m) => {
      if (m.method !== "turn/start") return false;
      queueMicrotask(() => disconnected.children[0].emit("exit", 1));
      return true;
    });
    await expect(executor.execute(input({ inputId: "disconnect" }))).rejects.toThrow("disconnected");
  });

  it("registers optional skill roots and passes provider credentials only in environment", async () => {
    const remote = server((m, emit) => {
      if (m.method !== "skills/extraRoots/set") return false;
      emit({ id: m.id, result: {} }); return true;
    });
    const { options } = await fixture();
    await new NativeCodexExecutor({ ...options, baseUrl: "https://example.invalid/v1", skillRoots: [options.workspacePath], env: { CODEX_ZCODE_API_KEY: "test-secret" } }).execute(input());
    expect(remote.calls.find(m => m.method === "skills/extraRoots/set")?.params).toEqual({ extraRoots: [options.workspacePath] });
    expect(mock.spawn.mock.calls[0][1].join(" ")).not.toContain("test-secret");
    expect(mock.spawn.mock.calls[0][2].env.CODEX_ZCODE_API_KEY).toBe("test-secret");
  });

  it("passes reviewed documents MCP overrides unchanged through optional environment config", async () => {
    server(); const { options } = await fixture();
    const overrides = ["-c", 'mcp_servers.documents.command="C:\\\\Program Files\\\\ZCode\\\\ZCode.exe"', "-c", 'mcp_servers.documents.args=["__zcode-plugin-host", "documents"]', "-c", 'mcp_servers.documents.enabled=true'];
    const env = { ZCODE_CODEX_WORKSPACE: options.workspacePath, ZCODE_CODEX_BINARY: options.binaryPath, CODEX_HOME: options.codexHome, ZCODE_CODEX_MCP_OVERRIDES_JSON: JSON.stringify(overrides) };
    await createNativeCodexExecutorFromEnv(options.workspacePath, env)!.execute(input());
    expect(mock.spawn.mock.calls[0][1].slice(-overrides.length)).toEqual(overrides);
    expect(mock.spawn.mock.calls[0][2].shell).toBe(false);
    await new NativeCodexExecutor({ ...options, configOverrides: [] }).execute(input({ inputId: "empty" }));
    expect(mock.spawn.mock.calls[1][1].some((arg: string) => arg.startsWith("mcp_servers."))).toBe(false);
  });

  it.each([
    ["-c", 'model_provider="other"'],
    ["-c", 'sandbox_mode="danger-full-access"'],
    ["-c", 'approval_policy="never"'],
    ["-c", 'mcp_servers.documents.enabled=true', "-c", 'sandbox_mode="danger-full-access"'],
    ["--config", 'mcp_servers.documents.enabled=true'],
    ["-c"],
    ["-c", 42],
    ["-c", 'mcp_servers.documents.'],
    ["-c", 'mcp_servers.documents..enabled=true'],
  ])("rejects disallowed or malformed MCP override pairs (%j)", async (...overrides) => {
    const { options } = await fixture();
    const env = { ZCODE_CODEX_WORKSPACE: options.workspacePath, ZCODE_CODEX_BINARY: options.binaryPath, CODEX_HOME: options.codexHome, ZCODE_CODEX_MCP_OVERRIDES_JSON: JSON.stringify(overrides) };
    expect(() => createNativeCodexExecutorFromEnv(options.workspacePath, env)).toThrow("MCP overrides");
    await expect(new NativeCodexExecutor({ ...options, configOverrides: overrides as string[] }).execute(input())).rejects.toThrow("MCP overrides");
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON and non-array MCP overrides", async () => {
    const { options } = await fixture();
    for (const value of ["", "{", "null", "{}", '"-c"']) {
      expect(() => createNativeCodexExecutorFromEnv(options.workspacePath, { ZCODE_CODEX_WORKSPACE: options.workspacePath, ZCODE_CODEX_BINARY: options.binaryPath, CODEX_HOME: options.codexHome, ZCODE_CODEX_MCP_OVERRIDES_JSON: value })).toThrow();
    }
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it("keeps credentials and prompt text out of durable mapping and receipts", async () => {
    server(); const { executor, options } = await fixture(); await executor.execute(input({ text: "sensitive prompt" }));
    const state = join(options.codexHome, "zcode-native"); const workspaceDir = join(state, (await readdir(state))[0]);
    const sessionDir = join(workspaceDir, (await readdir(workspaceDir))[0]);
    const content = (await Promise.all((await readdir(sessionDir)).map(file => readFile(join(sessionDir, file), "utf8")))).join("");
    expect(content).not.toContain("must-not-log"); expect(content).not.toContain("sensitive prompt");
    await writeFile(join(sessionDir, "thread.json"), "corrupt");
    await expect(executor.execute(input({ inputId: "new" }))).rejects.toThrow("refusing to fork");
  });
});


describe("native scheduled tools across threads", () => {
  it("configures the automation endpoint on both start and resume and closes it when each turn ends", async () => {
    const remote = server();
    const { executor } = await fixture();
    const automationTools = {
      definitions: [{ name: "CronList", description: "List the schedules", inputSchema: { type: "object" } }],
      call: vi.fn(async () => ({ success: true, text: "No schedules" })),
    };
    await executor.execute(input({ inputId: "schedule-start", automationTools }));
    await executor.execute(input({ inputId: "schedule-resume", automationTools }));
    const starts = remote.calls.filter(call => call.method === "thread/start" || call.method === "thread/resume");
    expect(starts.map(call => call.method)).toEqual(["thread/start", "thread/resume"]);
    const names = [];
    for (const call of starts) {
      const config = call.params?.config as { mcp_servers: Record<string, { url: string }> };
      const [name, endpoint] = Object.entries(config.mcp_servers).find(([name]) => name.startsWith("zcode_automation_"))!;
      names.push(name);
      await expect(fetch(endpoint.url)).rejects.toThrow();
    }
    expect(new Set(names).size).toBe(2);
  });
});
