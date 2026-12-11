import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { request } from "node:https";
import { debuglog } from "node:util";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { compressResponsesUpload, decodeResponsesBody, encodeResponsesBody, optimizeResponsesBody, responsesHttpLimit, responsesWebSocketLimit } from "./responses-body.js";

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { NativeSubagentItem, NativeSubagentUpdate } from "@zcode/contracts";
import { beginLocalNativeStage, nativeCodexChildSessionId } from "@zcode/contracts";

const nativeRpcStages = {
  initialize: "native_initialize",
  "thread/start": "native_thread_start",
  "thread/resume": "native_thread_resume",
  "turn/start": "native_turn_dispatch",
} as const;

// 该网关对失效的续传引用仍返回成功，导致工具结果脱离历史。
export function matchesResponsesRelayHost(baseUrl: string | undefined, relayHost: string | undefined): boolean {
  return Boolean(baseUrl && relayHost &&
    new URL(baseUrl).hostname.replace(/\.$/u, "") === relayHost.trim().toLowerCase().replace(/\.$/u, ""));
}

type RecordValue = Record<string, unknown>;
export interface NativeTranscriptRecord { turnId?: string; item: RecordValue }
export const record = (value: unknown): RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
const recordError = (value: unknown): { code: number } | undefined => {
  const error = record(value);
  return Number.isInteger(error.code) ? { code: error.code as number } : undefined;
};
export const identifier = (value: unknown): string => {
  if (typeof value !== "string" || !value || value.length > 512) {
    throw new Error("Codex returned an invalid identifier.");
  }
  return value;
};
export type RpcMessage = { method: string; params: RecordValue; id?: string | number };
export const nativeToolTypes = new Set(["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "subAgentActivity", "webSearch", "imageView", "imageGeneration"]);
const nativeDeliveryMethods = new Set(["item/agentMessage/delta", "thread/tokenUsage/updated", "turn/started", "turn/completed", "error"]);

/** 只过滤从未被消费的通知；child 关系可能仍在前面的队列里，不能提前按 membership 丢弃。 */
export function consumesNativeNotification(message: RpcMessage, parentThreadId: string): boolean {
  if (message.id !== undefined) return true;
  if (message.method === "turn/plan/updated") return !parentThreadId || message.params.threadId === parentThreadId;
  if (nativeDeliveryMethods.has(message.method)) return true;
  if (message.method === "item/commandExecution/outputDelta" || message.method === "item/fileChange/outputDelta") {
    return !parentThreadId || message.params.threadId !== parentThreadId;
  }
  if (message.method !== "item/started" && message.method !== "item/completed") return false;
  const item = record(message.params.item);
  if (item.type === "plan") return message.method === "item/completed" && (!parentThreadId || message.params.threadId === parentThreadId);
  return item.type === "agentMessage" || item.type === "userMessage" || item.type === "contextCompaction"
    || (nativeToolTypes.has(String(item.type)) && (item.type !== "subAgentActivity" || item.kind === "started"));
}

export function nativeNotificationForDelivery(message: RpcMessage, parentThreadId: string): RpcMessage | undefined {
  if (consumesNativeNotification(message, parentThreadId)) return message;
  const p = message.params;
  if ((message.method === "item/started" || message.method === "item/completed")
    && typeof p.threadId === "string" && p.threadId !== parentThreadId && typeof p.turnId === "string") {
    // 新版 exec child 可能没有可用工具通知，且 turn/started 先于 spawn 关系。
    // 保留后续条目的轮次身份才能开始只读 rollout 观察；推理正文仍不能进入队列。
    const item = record(p.item);
    return { method: message.method, params: { threadId: p.threadId, turnId: p.turnId, item: { id: item.id, type: item.type } } };
  }
}

/** 只保留结构化拒绝码；服务端错误正文可能含 provider 凭据或完整用户内容。 */
export class NativeCodexRpcError extends Error {
  constructor(readonly method: string, readonly rpcCode: number) {
    super(`Codex ${method} failed (${rpcCode}).`);
  }
}

export interface PendingNativeNotification { message: RpcMessage; bytes: number }
const nativeNotificationMaxPending = 1024;
const nativeNotificationMaxPendingBytes = 32 * 1024 * 1024;
const nativeNotificationMaxBatchBytes = 16 * 1024;
const nativeDeltaMethods = new Set(["item/agentMessage/delta", "item/commandExecution/outputDelta", "item/fileChange/outputDelta"]);
type NativeDelta = { threadId: string; turnId: string; itemId: string; delta: string };
function nativeDelta(message: RpcMessage): NativeDelta | undefined {
  if (message.id !== undefined || !nativeDeltaMethods.has(message.method)) return;
  const p = message.params;
  if (Object.keys(p).length === 4 && typeof p.threadId === "string" && typeof p.turnId === "string"
    && typeof p.itemId === "string" && typeof p.delta === "string") return p as NativeDelta;
}

/** 启动缓冲和实时 Promise 链共用预算；单帧上限无法限制慢消费者前的累计驻留。 */
export class NativeNotificationBudget {
  private pending = 0;
  private pendingBytes = 0;
  private tail?: PendingNativeNotification;

  seal(): void { this.tail = undefined; }

  start(entry: PendingNativeNotification): void {
    if (this.tail === entry) this.seal();
  }

  reserve(message: RpcMessage, onOverflow: (error: Error) => void): PendingNativeNotification | undefined {
    const bytes = Buffer.byteLength(JSON.stringify(message), "utf8");
    const delta = nativeDelta(message);
    const tail = this.tail;
    const previous = tail && nativeDelta(tail.message);
    // 小块 child 输出曾在不足 0.4 MiB 时耗尽 1024 条预算。只合并未开始的连续尾项，
    // 不能改调用方 wire 对象或 active handler；完整 JSON 重算字节以包含转义及代理对拼接。
    if (tail && previous && delta && tail.message.method === message.method
      && previous.threadId === delta.threadId && previous.turnId === delta.turnId && previous.itemId === delta.itemId
      && previous.delta.length + delta.delta.length <= nativeNotificationMaxBatchBytes) {
      const combined = { ...tail.message, params: { ...previous, delta: previous.delta + delta.delta } };
      const combinedBytes = Buffer.byteLength(JSON.stringify(combined), "utf8");
      if (combinedBytes <= nativeNotificationMaxBatchBytes) {
        const increase = combinedBytes - tail.bytes;
        if (this.pendingBytes + increase <= nativeNotificationMaxPendingBytes) {
          this.pendingBytes += increase;
          tail.message = combined;
          tail.bytes = combinedBytes;
          return;
        }
      }
    }
    this.seal();
    if (this.pending >= nativeNotificationMaxPending || this.pendingBytes + bytes > nativeNotificationMaxPendingBytes) {
      onOverflow(Object.assign(new Error("Codex event delivery exceeded its memory budget. Inspect the thread before continuing; the input was not replayed."), {
        code: "NATIVE_CODEX_EVENT_BACKLOG_LIMIT",
        backlog: { reason: this.pending >= nativeNotificationMaxPending ? "count" : "bytes", pendingCount: this.pending, pendingBytes: this.pendingBytes, incomingBytes: bytes },
      }));
      return;
    }
    this.pending++;
    this.pendingBytes += bytes;
    const entry = { message, bytes };
    if (delta && bytes <= nativeNotificationMaxBatchBytes) this.tail = entry;
    return entry;
  }

  release(entry: PendingNativeNotification): void {
    this.start(entry);
    this.pending--;
    this.pendingBytes -= entry.bytes;
  }
}

export interface NativeChildRelation {
  agentId: string;
  parentAgentId?: string;
  parentToolCallId: string;
  prompt: string;
  agentType: string;
}

const childTaskEnvelopePrefix = "c2a-msg-v1:";
const maximumEncodedChildTaskLength = 1024 * 1024;
const nativeChildRunningOutputCharacters = 4096;

type ChildToolItem = Extract<NativeSubagentItem, { type: "tool" }>;

function outputLineBreaks(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) === 10) count++;
  return count;
}

function appendChildOutput(previous: Pick<ChildToolItem, "output" | "outputBytes" | "outputLines">, delta: string): Pick<ChildToolItem, "output" | "outputBytes" | "outputLines"> {
  const last = previous.output.charCodeAt(previous.output.length - 1);
  const first = delta.charCodeAt(0);
  const joinedSurrogateBytes = last >= 0xd800 && last <= 0xdbff && first >= 0xdc00 && first <= 0xdfff ? 2 : 0;
  // 输出增量此前逐次累计整段正文；Core 每次观察都会复制它，长命令会形成二次方分配。
  // 运行态只保留已有预览所需的尾部；真实总量增量记账，官方最终结果仍完整落盘。
  return {
    output: Buffer.from((previous.output + delta).slice(-nativeChildRunningOutputCharacters), "utf16le").toString("utf16le"),
    outputBytes: (previous.outputBytes ?? Buffer.byteLength(previous.output)) + Buffer.byteLength(delta) - joinedSurrogateBytes,
    outputLines: (previous.outputLines ?? (previous.output ? outputLineBreaks(previous.output) + 1 : 0)) + outputLineBreaks(delta) + (!previous.output && delta ? 1 : 0),
  };
}

function childTaskDisplay(text: string): string {
  // 官方子任务带传输封装；仅在展示边界剥一层，不能改执行参数或反复解码关系状态。
  if (!text.startsWith(childTaskEnvelopePrefix) || text.length > childTaskEnvelopePrefix.length + maximumEncodedChildTaskLength) return text;
  const encoded = text.slice(childTaskEnvelopePrefix.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || (encoded.includes("=") && encoded.length % 4 !== 0)) return text;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) return text;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return text; }
}

function childTaskCard(item: RecordValue): RecordValue {
  return typeof item.prompt === "string" ? { ...item, prompt: childTaskDisplay(item.prompt) } : item;
}

function childTaskDescription(item: RecordValue): string {
  return typeof item.prompt === "string" ? item.prompt : typeof item.agentPath === "string" ? item.agentPath : "Codex";
}

export function nativeToolName(item: RecordValue): string {
  return item.type === "commandExecution" ? "Bash" : item.type === "fileChange" ? "Edit"
    : (item.type === "collabAgentToolCall" && item.tool === "spawnAgent") || (item.type === "subAgentActivity" && item.kind === "started") ? "Agent"
      : typeof item.tool === "string" ? item.tool : String(item.type);
}

export function nativeToolInput(item: RecordValue): RecordValue {
  if (item.type === "commandExecution") {
    // 官方完成通知携带整份输出；若原样作为 input，父/子工具会重复持久化、
    // 克隆并投影同一结果。输出只走 nativeToolOutput，输入保留命令与执行元数据。
    const { aggregatedOutput: _output, ...input } = item;
    return input;
  }
  if (nativeToolName(item) !== "Agent") return item;
  const display = childTaskCard(item);
  return { ...display, executionBackend: "codex", description: childTaskDescription(display).slice(0, 160), subagent_type: "Codex", run_in_background: true };
}

export function nativeToolOutput(item: RecordValue, sessionId: string): string {
  const activityLaunch = item.type === "subAgentActivity" && item.kind === "started";
  const agentId = activityLaunch ? item.agentThreadId
    : item.type === "collabAgentToolCall" && item.tool === "spawnAgent" && item.status === "completed" && Array.isArray(item.receiverThreadIds)
      ? item.receiverThreadIds[0] : undefined;
  // launch ACK 必须持久化稳定 child 身份；只靠内存 Spawned 事件，重启后嵌套目录也会丢失。
  if (typeof agentId === "string") {
    const display = childTaskCard(item);
    return JSON.stringify({ ...display, status: "async_launched", agentId,
      childSessionId: nativeCodexChildSessionId(sessionId, agentId), agentType: "Codex", description: childTaskDescription(display) });
  }
  return typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : JSON.stringify(item.result ?? item.changes ?? item.contentItems ?? item);
}

/** Transport observations only. Core persists sessions and publishes product events. */
export class NativeChildObserver {
  readonly children = new Map<string, NativeChildRelation & {
    turnId?: string; inputText?: string; status: NativeSubagentUpdate["status"]; items: Map<string, NativeSubagentItem>; retiredTurns: Set<string>;
  }>();

  constructor(private readonly emit: (event: NativeSubagentUpdate) => Promise<void>, private readonly rootSessionId: string) {}

  restore(relations: NativeChildRelation[]): void {
    for (const relation of relations) this.children.set(relation.agentId, { ...relation, status: "success", items: new Map(), retiredTurns: new Set() });
  }

  relations(): NativeChildRelation[] {
    return [...this.children.values()].map(({ agentId, parentAgentId, parentToolCallId, prompt, agentType }) =>
      ({ agentId, parentAgentId, parentToolCallId, prompt, agentType }));
  }

  get running(): boolean { return [...this.children.values()].some(child => child.status === "running"); }

  private async publish(agentId: string): Promise<void> {
    const child = this.children.get(agentId)!;
    const { retiredTurns: _retired, ...observation } = child;
    await this.emit({ type: "subagentUpdated", ...observation, prompt: childTaskDisplay(child.prompt), items: [...child.items.values()] });
  }

  async collaboration(item: RecordValue, parentAgentId?: string): Promise<boolean> {
    // 新版 collaboration 发 subAgentActivity，旧桥只认 collabAgentToolCall，真实派生因此不可见。
    // 仅 started 注册关系；completed/interrupted 是活动提示，不能替代子轮的权威终态。
    if (item.type === "subAgentActivity") {
      if (item.kind !== "started") return false;
      const agentId = identifier(item.agentThreadId);
      if (this.children.has(agentId)) return false;
      this.children.set(agentId, { agentId, parentAgentId, parentToolCallId: identifier(item.id),
        prompt: typeof item.prompt === "string" ? item.prompt : typeof item.agentPath === "string" ? item.agentPath : "Codex", agentType: "Codex",
        status: "running", items: new Map(), retiredTurns: new Set() });
      await this.publish(agentId);
      return true;
    }
    if (item.type !== "collabAgentToolCall") return false;
    let added = false;
    for (const value of Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []) {
      const agentId = identifier(value);
      if (!this.children.has(agentId) && item.tool === "spawnAgent" && item.status !== "failed") {
        this.children.set(agentId, { agentId, parentAgentId, parentToolCallId: identifier(item.id),
          prompt: typeof item.prompt === "string" ? item.prompt : "", agentType: "Codex",
          status: "running", items: new Map(), retiredTurns: new Set() });
        added = true;
        await this.publish(agentId);
      }
      const child = this.children.get(agentId);
      if (!child) continue;
      const state = record(record(item.agentsStates)[agentId]);
      if (state.status === "running" || state.status === "pendingInit") {
        if (child.status !== "running") {
          if (child.turnId) child.retiredTurns.add(child.turnId);
          child.status = "running"; child.turnId = undefined; child.inputText = undefined; child.items.clear(); await this.publish(agentId);
        }
      } else if (["completed", "errored", "interrupted", "shutdown", "notFound"].includes(String(state.status))) {
        child.status = state.status === "completed" ? "success" : state.status === "errored" || state.status === "notFound" ? "failed" : "cancelled";
        await this.publish(agentId);
      }
    }
    return added;
  }

  acceptsCurrentItem(message: RpcMessage): boolean {
    const child = this.children.get(String(message.params.threadId));
    const turnId = message.params.turnId;
    return typeof turnId === "string" && child?.status === "running" && child.turnId === turnId && !child.retiredTurns.has(turnId);
  }

  async transcript(agentId: string, records: NativeTranscriptRecord[]): Promise<void> {
    const child = this.children.get(agentId);
    if (!child || child.status !== "running") return;
    let changed = false;
    for (const { turnId, item } of records) {
      if (turnId !== child.turnId || !turnId || child.retiredTurns.has(turnId)) continue;
      if (typeof item.call_id !== "string") continue;
      const id = identifier(item.call_id);
      const previous = child.items.get(id);
      if (item.type === "function_call" || item.type === "custom_tool_call") {
        if (previous || typeof item.name !== "string") continue;
        let input: RecordValue;
        if (item.type === "custom_tool_call") input = { code: typeof item.input === "string" ? item.input : "" };
        else { try { input = record(JSON.parse(String(item.arguments))); } catch { input = { arguments: String(item.arguments ?? "") }; } }
        child.items.set(id, { type: "tool", id, name: item.name, input, output: "", completed: false, failed: false }); changed = true;
      } else if ((item.type === "function_call_output" || item.type === "custom_tool_call_output") && previous?.type === "tool" && !previous.completed) {
        const output = typeof item.output === "string" ? item.output : Array.isArray(item.output)
          ? item.output.flatMap(value => { const part = record(value); return ["input_text", "output_text", "text"].includes(String(part.type)) && typeof part.text === "string" ? [part.text] : []; }).join("\n") : "";
        child.items.set(id, { ...previous, output, completed: true, failed: item.is_error === true }); changed = true;
      }
    }
    if (changed) await this.publish(agentId);
  }

  async notification(message: RpcMessage): Promise<boolean> {
    const p = message.params;
    const child = this.children.get(String(p.threadId));
    if (!child) return false;
    const nativeTurnId = typeof p.turnId === "string" ? p.turnId : record(p.turn).id;
    if (typeof nativeTurnId !== "string") return true;
    if (child.retiredTurns.has(nativeTurnId)) return true;
    if (child.turnId === nativeTurnId && child.status !== "running") return true;
    if (child.turnId !== nativeTurnId) {
      // 新轮只能由 started/item 通知建立；迟到的旧轮终态不能覆盖新工作。
      if (message.method === "turn/completed" || message.method === "error") return true;
      if (child.turnId) child.retiredTurns.add(child.turnId);
      child.turnId = nativeTurnId; child.inputText = undefined; child.items.clear(); child.status = "running";
    }
    if (message.method === "turn/started") {
      // 新版子线程可能先长时间只执行 exec；轮开始就发布输入，不能等最终 agentMessage 才建可见会话。
    } else if (message.method === "item/commandExecution/outputDelta" || message.method === "item/fileChange/outputDelta") {
      const previous = child.items.get(String(p.itemId));
      if (previous?.type !== "tool" || previous.completed || typeof p.delta !== "string") return true;
      child.items.set(previous.id, { ...previous, ...appendChildOutput(previous, p.delta) });
    } else if (message.method === "item/agentMessage/delta") {
      const id = identifier(p.itemId); const previous = child.items.get(id);
      if (previous?.completed || typeof p.delta !== "string") return true;
      child.items.set(id, { type: "text", id, text: (previous?.type === "text" ? previous.text : "") + p.delta, completed: false });
    } else if (message.method === "item/started" || message.method === "item/completed") {
      const item = record(p.item); const id = identifier(item.id); const completed = message.method === "item/completed";
      if (child.items.get(id)?.completed) return true;
      if (item.type === "userMessage") {
        child.inputText = (Array.isArray(item.content) ? item.content : []).flatMap(value => {
          const part = record(value);
          return typeof part.text === "string" ? [childTaskDisplay(part.text)] : [];
        }).join("\n");
      } else if (item.type === "agentMessage") {
        const previous = child.items.get(id);
        child.items.set(id, { type: "text", id, text: typeof item.text === "string" && (completed || !previous) ? item.text : previous?.type === "text" ? previous.text : "", completed });
      } else if (["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "webSearch", "imageView", "imageGeneration"].includes(String(item.type)) || (item.type === "subAgentActivity" && item.kind === "started")) {
        const runningOutput = !completed && typeof item.aggregatedOutput === "string"
          ? appendChildOutput({ output: "" }, item.aggregatedOutput) : { output: "" };
        child.items.set(id, { type: "tool", id, name: nativeToolName(item), input: nativeToolInput(item),
          ...runningOutput, output: completed ? nativeToolOutput(item, this.rootSessionId) : runningOutput.output, completed,
          failed: item.status === "failed" || item.status === "declined" || item.success === false || (typeof item.exitCode === "number" && item.exitCode !== 0) });
      } else return true;
    } else if (message.method === "turn/completed") {
      const status = record(p.turn).status;
      child.status = status === "completed" ? "success" : status === "interrupted" ? "cancelled" : "failed";
    } else if (message.method === "error" && p.willRetry !== true) child.status = "failed";
    else return true;
    await this.publish(child.agentId);
    return true;
  }

}

/** One stdio connection; never retries a possibly accepted request. */
export class CodexConnection {
  private readonly child: ChildProcessWithoutNullStreams;
  get processId(): number | undefined { return this.child.pid; }
  private nextId = 1;
  private failure?: Error;
  private readonly onFailure: (error: Error) => void;
  private readonly pending = new Map<number, {
    method: string;
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
    end?: ReturnType<typeof beginLocalNativeStage>;
  }>();

  constructor(options: {
    binaryPath: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    onMessage(message: RpcMessage): void;
    onFailure(error: Error): void;
  }) {
    this.onFailure = options.onFailure;
    const endSpawn = beginLocalNativeStage("native_process_spawn");
    try {
      this.child = spawn(options.binaryPath, options.args, {
        cwd: options.cwd, env: options.env, shell: false, windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      endSpawn("failed");
      throw error;
    }
    this.child.once("spawn", () => endSpawn());
    this.child.once("error", () => endSpawn("failed"));
    const fail = (message: string) => {
      if (this.failure) return;
      const error = new Error(message);
      this.close(error);
      options.onFailure(error);
    };
    this.child.on("error", () => fail("Official Codex could not start."));
    this.child.on("exit", () => fail("Official Codex disconnected; the input was not retried."));
    this.child.stdin.on("error", () => fail("Official Codex input connection closed."));
    // Diagnostics can contain provider credentials: drain without persisting or logging.
    this.child.stderr.on("data", () => {});
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    this.child.stdout.on("data", (chunk: Buffer) => {
      if (this.failure) return;
      buffer += decoder.write(chunk);
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(line) > 16 * 1024 * 1024) return fail("Codex protocol frame too large.");
        if (!line.trim()) continue;
        try {
          const message = record(JSON.parse(line));
          if (typeof message.method === "string") {
            if (message.id !== undefined && typeof message.id !== "string" && typeof message.id !== "number") {
              return fail("Invalid Codex request identifier.");
            }
            options.onMessage({ method: message.method, params: record(message.params),
              ...(message.id !== undefined ? { id: message.id as string | number } : {}) });
            // 消费者可能因队列超限同步关闭连接；同一 stdout chunk 的剩余帧也必须停止解析。
            if (this.failure) return;
          } else {
            const request = this.pending.get(message.id as number);
            if (!request) continue;
            this.pending.delete(message.id as number);
            clearTimeout(request.timer);
            if (message.error || !("result" in message)) {
              request.end?.("failed");
              const responseError = recordError(message.error);
              request.reject(responseError
                ? new NativeCodexRpcError(request.method, responseError.code)
                : new Error(`Codex ${request.method} returned an invalid response.`));
            } else {
              request.end?.();
              request.resolve(message.result);
            }
          }
        } catch {
          return fail("Codex sent an invalid protocol message.");
        }
      }
      if (Buffer.byteLength(buffer) > 16 * 1024 * 1024) fail("Codex protocol buffer too large.");
    });
  }

  send(message: RecordValue): void {
    if (this.failure) throw this.failure;
    if (!this.child.stdin.writable || this.child.stdin.writableLength > 1024 * 1024) {
      throw new Error("Codex input connection is unavailable.");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method: string, params: RecordValue): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error(`Codex ${method} timed out; the operation was not retried.`);
        this.close(error);
        this.onFailure(error);
        reject(error);
      }, 60_000);
      const stage = Object.hasOwn(nativeRpcStages, method) ? nativeRpcStages[method as keyof typeof nativeRpcStages] : undefined;
      const end = stage && beginLocalNativeStage(stage);
      this.pending.set(id, { method, resolve, reject, timer, end });
      try { this.send({ id, method, params }); }
      catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        end?.("failed");
        reject(error);
      }
    });
  }

  close(error = new Error("Codex connection closed.")): void {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.end?.("failed");
      pending.reject(error);
    }
    this.pending.clear();
    this.child.kill();
  }
}

type GuardFrame = {
  type?: string;
  previous_response_id?: unknown;
  generate?: boolean;
  response?: { id?: string; usage?: { input_tokens?: number }; error?: { code?: string } };
  error?: { code?: string };
  code?: string;
};

const minBaselineInput = 8000;
const maxCollapsedInput = 512;
const maxBufferedBytes = 8 * 1024 * 1024;

// One instance per socket. Reference IDs and response frames stay in memory.
export class ResponsesContinuationGuard {
  #last?: { id: string; input?: number };
  #pending?: { checked: boolean; warmup: boolean; frames: Array<[Buffer, boolean]>; bytes: number };
  #invalid = false;

  request(frame: GuardFrame | undefined): { reject?: string; forward?: boolean } {
    if (this.#invalid || this.#pending) return this.#reject('overlapping_request');
    if (frame?.type !== 'response.create') return { forward: true };
    const previous = frame.previous_response_id;
    if (previous != null && (typeof previous !== 'string' || !previous || previous !== this.#last?.id)) {
      return this.#reject('reference_mismatch');
    }
    this.#pending = { checked: previous != null, warmup: frame.generate === false, frames: [], bytes: 0 };
    return { forward: true };
  }

  response(frame: GuardFrame | undefined, data: Buffer, binary = false): { reject?: string; frames?: Array<[Buffer, boolean]> } {
    if (this.#invalid) return { frames: [] };
    const pending = this.#pending;
    if (!pending) return { frames: [[data, binary]] };
    const type = frame?.type;
    if (type === 'error' || type === 'response.failed' || type === 'response.incomplete') {
      this.#pending = undefined;
      this.#last = undefined;
      const error = frame?.error ?? frame?.response?.error;
      if (pending.checked && (error?.code ?? frame?.code) === 'previous_response_not_found') {
        return this.#reject('reference_not_found');
      }
      return { frames: [[data, binary]] };
    }
    if (pending.checked) {
      pending.bytes += data.length;
      if (pending.bytes > maxBufferedBytes) return this.#reject('continuation_buffer_limit');
      pending.frames.push([data, binary]);
    }
    if (type !== 'response.completed') return { frames: pending.checked ? [] : [[data, binary]] };
    const response = frame?.response;
    const input = response?.usage?.input_tokens;
    const lastInput = this.#last?.input;
    if (pending.checked && typeof lastInput === "number" && typeof input === "number" && Number.isSafeInteger(lastInput) && lastInput >= minBaselineInput &&
        Number.isSafeInteger(input) && input >= 0 && input <= maxCollapsedInput && input * 20 <= lastInput) {
      return this.#reject('continuation_input_collapsed');
    }
    // A warmup may have no usage, but its ID can still be referenced.
    this.#last = typeof response?.id === 'string' && response.id
      ? { id: response.id, input: pending.warmup ? undefined : input }
      : undefined;
    this.#pending = undefined;
    return { frames: pending.checked ? pending.frames : [[data, binary]] };
  }
  #reject(reason: string) {
    this.#pending = undefined;
    this.#last = undefined;
    this.#invalid = true;
    return { reject: reason, frames: [] };
  }
}

const debugResponses = debuglog("zcode-responses");
const responseHandshakeHeaders = ["x-codex-turn-state", "x-request-id", "x-codex-websocket-max-message-bytes"] as const;

function upstreamHeaders(headers: IncomingHttpHeaders, host: string) {
  const forwarded: IncomingHttpHeaders = { ...headers, host };
  for (const key of Object.keys(forwarded)) {
    if (/^(connection|upgrade|keep-alive|proxy-.*|transfer-encoding|sec-websocket-.*)$/i.test(key)) delete forwarded[key];
  }
  return forwarded;
}
function parseResponseFrame(data: RawData): GuardFrame | undefined {
  try { return JSON.parse(data.toString()); } catch { return undefined; }
}

export async function startNativeCodexResponsesGuard(baseUrl: string | undefined, relayHost: string | undefined) {
  if (!baseUrl || !matchesResponsesRelayHost(baseUrl, relayHost)) return undefined;
  const upstream = new URL(baseUrl);
  if (upstream.protocol !== "https:") throw new Error("The Responses relay requires an HTTPS endpoint.");
  const prefix = "/" + randomUUID();
  const endpoint = (suffix: string) => new URL(upstream.href.replace(/\/$/u, "") + suffix);
  const server = createServer((req, res) => {
    const suffix = req.url?.slice(prefix.length);
    if (!req.url?.startsWith(prefix + "/") || req.method !== "POST" ||
      (suffix !== "/responses" && suffix !== "/responses/compact")) {
      res.writeHead(404).end();
      return;
    }
    const sendError = (status: number, code: string, message: string) => {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { code, message } }));
    };
    const forward = async () => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > responsesHttpLimit) {
          req.resume();
          sendError(413, "payload_too_large", "The Responses request exceeds the local body limit.");
          return;
        }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks, bytes);
      const encoding = req.headers["content-encoding"]?.trim().toLowerCase();
      const decoded = await decodeResponsesBody(body, encoding);
      const optimized = decoded && await optimizeResponsesBody(decoded);
      const changed = optimized !== undefined && optimized !== decoded;
      const prepared = changed ? await encodeResponsesBody(optimized, encoding) : body;
      const preparedEncoding = changed && prepared === optimized ? undefined : encoding;
      const payload = await compressResponsesUpload(
        prepared, preparedEncoding, req.headers["content-type"],
      );
      const headers = upstreamHeaders(req.headers, upstream.host);
      if (payload !== prepared) headers["content-encoding"] = "gzip";
      else if (changed && preparedEncoding === undefined) delete headers["content-encoding"];
      headers["content-length"] = String(payload.length);
      if (changed) debugResponses("HTTP request resized from %d to %d bytes", decoded?.length, payload.length);
      if (res.destroyed) return;
      const outgoing = request(endpoint(suffix), { method: "POST", headers }, incoming => {
        res.writeHead(incoming.statusCode ?? 502, upstreamHeaders(incoming.headers, upstream.host));
        incoming.on("error", () => res.destroy());
        incoming.pipe(res);
      });
      res.once("close", () => outgoing.destroy());
      outgoing.on("error", () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      });
      outgoing.end(payload);
    };
    void forward().catch(error => {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      if (record(error).code === "ERR_BUFFER_TOO_LARGE") {
        sendError(413, "payload_too_large", "The decoded Responses request exceeds the local body limit.");
      } else {
        sendError(400, "invalid_request", "Unable to read the local Responses request.");
      }
    });
  });
  const relay = new WebSocketServer({ noServer: true, maxPayload: responsesHttpLimit });
  const upstreamHandshakes = new WeakMap<IncomingMessage, IncomingHttpHeaders>();
  relay.on("headers", (headers, request) => {
    const upstreamHeaders = upstreamHandshakes.get(request);
    for (const key of responseHandshakeHeaders) {
      const value = upstreamHeaders?.[key];
      if (typeof value === "string" && /^[\x20-\x7e]{1,4096}$/u.test(value)) headers.push(key + ": " + value);
    }
  });
  const remotes = new Set<WebSocket>();
  server.on("upgrade", (request, socket, head) => {
    if (request.headers.origin || request.url !== prefix + "/responses") { socket.destroy(); return; }
    const url = endpoint("/responses");
    url.protocol = "wss:";
    const remote = new WebSocket(url, {
      headers: upstreamHeaders(request.headers, upstream.host), handshakeTimeout: 12_000, maxPayload: responsesWebSocketLimit,
    });
    remotes.add(remote);
    let upgraded = false;
    socket.once("close", () => remote.terminate());
    remote.once("close", () => { remotes.delete(remote); if (!upgraded && !socket.destroyed) socket.end(); });
    remote.on("error", () => { if (remote.readyState !== WebSocket.OPEN && !socket.destroyed) socket.end(); });
    remote.once("unexpected-response", (_request, reply) => {
      reply.resume();
      const status = reply.statusCode ?? 502;
      socket.end("HTTP/1.1 " + status + " Upstream response\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      remote.terminate();
    });
    remote.once("upgrade", reply => upstreamHandshakes.set(request, reply.headers));
    remote.once("open", () => {
      if (socket.destroyed) { remote.terminate(); return; }
      upgraded = true;
      relay.handleUpgrade(request, socket, head, local => {
        const guard = new ResponsesContinuationGuard();
        const reject = (reason: string) => {
          // Codex rebuilds the model request, including the existing tool output, after reconnect.
          debugResponses("WebSocket retry: %s", reason);
          local.close(1011, reason);
          remote.terminate();
        };
        local.on("message", (data, binary) => {
          const payload = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          const parsed = parseResponseFrame(payload);
          const decision = guard.request(parsed);
          if (decision.reject) { reject(decision.reject); return; }
          const forward = async () => {
            const body = parsed?.type === "response.create" ? await optimizeResponsesBody(payload, parsed) : payload;
            if (local.readyState !== WebSocket.OPEN) return;
            if (body !== payload) debugResponses("WebSocket request resized from %d to %d bytes", payload.length, body.length);
            if (body.length > responsesWebSocketLimit) {
              debugResponses("WebSocket request exceeds limit: %d bytes", body.length);
              local.close(1009, "Responses request exceeds WebSocket limit");
              return;
            }
            if (remote.readyState === WebSocket.OPEN) remote.send(body, { binary });
            else reject("upstream_unavailable");
          };
          void forward().catch(() => reject("request_processing_failed"));
        });
        remote.on("message", (data, binary) => {
          if (local.readyState !== WebSocket.OPEN) return;
          const decision = guard.response(parseResponseFrame(data), Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer), binary);
          if (decision.reject) reject(decision.reject);
          else for (const [frame, isBinary] of decision.frames ?? []) local.send(frame, { binary: isBinary });
        });
        remote.once("close", (code, reason) => {
          if (local.readyState === WebSocket.OPEN) local.close(code === 1006 || code === 1005 || code === 1015 ? 1011 : code, reason);
        });
        local.once("close", () => remote.terminate());
        local.on("error", () => remote.terminate());
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Responses guard has no TCP address.");
  return {
    baseUrl: "http://127.0.0.1:" + address.port + prefix,
    close() {
      for (const local of relay.clients) local.terminate();
      for (const remote of remotes) remote.terminate();
      relay.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
