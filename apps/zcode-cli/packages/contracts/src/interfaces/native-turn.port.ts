import type { ModelSelection } from "../model/model.js";
import type { ModelMessageContentBlock } from "../model/index.js";
import type { CollaborationMode } from "./session.port.js";
import type { AskUserQuestion } from "../tools/ask-user-question.js";
import { createSessionId, type SessionId } from "./shared.js";
import type { TraceContext } from "../tracing/tracer.js";
import { z } from "zod";

const nativeResponseStreamErrorMessage = "Official Codex could not complete the response stream. Check the API provider and network before sending again.";
const nativeCodexErrorMessages = {
  contextWindowExceeded: "Official Codex exceeded the model context window. Inspect the thread before continuing.",
  sessionBudgetExceeded: "Official Codex reached the session budget limit.",
  usageLimitExceeded: "Official Codex reported an account usage limit.",
  rateLimitExceeded: "Official Codex reported an API rate limit. Wait for the limit to reset before continuing.",
  flexUnavailable: "Official Codex reported that flex capacity is unavailable.",
  serverOverloaded: "Official Codex reported that the service is overloaded.",
  modelNotFound: "Official Codex could not find the selected model. Check the model selection.",
  policyCapacityUnavailable: "Official Codex reported that policy capacity is unavailable.",
  cyberPolicy: "Official Codex stopped this turn under its cyber policy.",
  misalignmentPolicyViolation: "Official Codex stopped this turn under its policy checks.",
  tooManyDenials: "Official Codex stopped after repeated permission denials.",
  internalServerError: "Official Codex reported an internal service error.",
  unauthorized: "Official Codex reported an authentication failure. Check the selected account or API provider credentials.",
  badRequest: "Official Codex reported an invalid request. Inspect the thread and selected model configuration.",
  threadRollbackFailed: "Official Codex could not roll back the thread. Inspect its state before continuing.",
  sandboxError: "Official Codex reported a sandbox error. Check the execution permissions.",
  other: "Official Codex reported an unclassified turn error. This category does not identify the cause.",
  httpConnectionFailed: "Official Codex could not connect to the API service. Check the selected provider and network.",
  responseStreamConnectionFailed: nativeResponseStreamErrorMessage,
  responseStreamDisconnected: nativeResponseStreamErrorMessage,
  responseTooManyFailedAttempts: nativeResponseStreamErrorMessage,
  activeTurnNotSteerable: "Official Codex cannot accept guidance during this turn. Wait for its current operation to finish.",
} as const;

export type NativeCodexErrorKind = keyof typeof nativeCodexErrorMessages;

/** 官方错误分类可扩展为任意文本；边界只能保留显式白名单，不能信任其 TS 类型。 */
export function nativeCodexErrorKind(value: unknown): NativeCodexErrorKind | undefined {
  return typeof value === "string" && Object.hasOwn(nativeCodexErrorMessages, value) ? value as NativeCodexErrorKind : undefined;
}

/** Adapter、持久化及实时客户端共用固定文案；未知原始错误永远不能用作模板参数。 */
export function nativeCodexErrorMessage(kind: NativeCodexErrorKind): string {
  const message = nativeCodexErrorMessages[kind];
  return message === nativeResponseStreamErrorMessage ? message : `${message} (Codex: ${kind})`;
}

const nativeCodexProviderErrorMessages = {
  encrypted_context_invalid: "The API provider rejected the encrypted continuation context. Inspect the original Codex thread before continuing.",
} as const;

export type NativeCodexProviderErrorCode = keyof typeof nativeCodexProviderErrorMessages;

/** 只接受完整结构中提取的精确白名单代码；原始供应商文本不能进入诊断元数据。 */
export function nativeCodexProviderErrorCode(value: unknown): NativeCodexProviderErrorCode | undefined {
  return typeof value === "string" && Object.hasOwn(nativeCodexProviderErrorMessages, value) ? value as NativeCodexProviderErrorCode : undefined;
}

/** 实时、持久化和回放复用同一固定文案，不插入原始错误正文或上下文。 */
export function nativeCodexProviderErrorMessage(code: NativeCodexProviderErrorCode): string {
  return `${nativeCodexProviderErrorMessages[code]} (Provider: ${code})`;
}

export function nativeCodexChildSessionId(sessionId: string, agentId: string): SessionId {
  return createSessionId(`codex_${sessionId}_${agentId}`);
}

export type NativeSubagentItem =
  | { type: "text"; id: string; text: string; completed: boolean }
  | { type: "tool"; id: string; name: string; input: Record<string, unknown>; output: string; completed: boolean; failed: boolean; outputBytes?: number; outputLines?: number };

/** Immutable observations, not commands: Codex remains the sole child executor. Running output may be a bounded tail with totals. */
export interface NativeSubagentUpdate {
  type: "subagentUpdated";
  agentId: string;
  parentAgentId?: string;
  parentToolCallId: string;
  prompt: string;
  agentType: string;
  turnId?: string;
  inputText?: string;
  status: "running" | "success" | "failed" | "cancelled";
  items: NativeSubagentItem[];
}

/** Official protocol uses extensible effort strings; subscription turns validate against model/list. */
export type NativeCodexReasoningEffort = string;

/** Server-resolved transient launch data. Never accepted from submission payloads or persisted. */
export type NativeCodexModelConfig = {
  readonly authMode?: "apiKey";
  readonly modelId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly contextWindow?: number;
  readonly reasoningEffort?: NativeCodexReasoningEffort;
} | {
  readonly authMode: "chatgpt";
  readonly modelId: string;
  readonly reasoningEffort?: NativeCodexReasoningEffort;
};

/** Validates the exact selection against configured providers; errors never trigger fallback. */
export type NativeCodexModelResolver = (selection: ModelSelection) => NativeCodexModelConfig | Promise<NativeCodexModelConfig>;

const nativeTokenCounterSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const nativeTokenUsageBreakdownSchema = z.object({
  totalTokens: nativeTokenCounterSchema,
  inputTokens: nativeTokenCounterSchema,
  cachedInputTokens: nativeTokenCounterSchema,
  // 旧版 Codex 未报告 cache-write；只为这一个历史可选字段补零。
  cacheWriteInputTokens: nativeTokenCounterSchema.default(0),
  outputTokens: nativeTokenCounterSchema,
  reasoningOutputTokens: nativeTokenCounterSchema,
});

/** Only bounded scalar observations cross the native protocol and persistence boundary. */
export const NativeTokenUsageSnapshotSchema = z.object({
  last: nativeTokenUsageBreakdownSchema,
  total: nativeTokenUsageBreakdownSchema,
  modelContextWindow: nativeTokenCounterSchema.positive().nullable(),
});

export type NativeTokenUsageSnapshot = z.infer<typeof NativeTokenUsageSnapshotSchema>;

/** Native execution owns model/tool work; Core retains admission and persisted UI events. */
export type NativeTurnEvent =
  | NativeSubagentUpdate
  | { type: "tokenUsageUpdated"; tokenUsage: NativeTokenUsageSnapshot }
  | { type: "executionStatus"; status: "waiting" | "retrying" }
  | { type: "textStarted"; itemId: string }
  | { type: "textDelta"; itemId: string; delta: string }
  | { type: "textCompleted"; itemId: string }
  | { type: "planFeedback"; id: string; text: string }
  /** Observations only; Core owns operation identity, dedupe and failure/cancellation settlement. */
  | { type: "contextCompactionStarted"; threadId: string; turnId: string; itemId: string }
  | { type: "contextCompactionCompleted"; threadId: string; turnId: string; itemId: string }
  | { type: "toolStarted"; id: string; name: string; input: Record<string, unknown> }
  | { type: "toolCompleted"; id: string; name: string; output: string; failed?: boolean };

export interface NativeTurnApproval {
  /** JSON-RPC request identity used only for approval correlation. */
  id: string;
  /** Native item identity shared with the matching toolStarted event. */
  toolCallId: string;
  name: string;
  input: Record<string, unknown>;
  reason?: string;
}

export type NativePlanDecision =
  | { decision: "approve"; output: Record<string, unknown>; permission: { mode: CollaborationMode; planEnabled: false } }
  | { decision: "revise"; feedback: string }
  | { decision: "decline" };

export interface NativeAutomationTools {
  definitions: readonly { name: string; description: string; inputSchema: object }[];
  call(name: string, args: unknown): Promise<{ success: boolean; text: string }>;
}

export interface NativeTurnExecutor {
  /** Tool-free sampling of the exact completed native turn; never replays the user input. */
  generateTitle?(input: {
    sessionId: string;
    threadId: string;
    turnId: string;
    prompt: string;
    traceContext: TraceContext;
    modelSelection?: ModelSelection;
    signal: AbortSignal;
  }): Promise<{ text: string | null }>;
  execute(input: {
    sessionId: string;
    inputId: string;
    /** Maintenance on the existing bound native thread; never submit text as a prompt. */
    operation?: "compact";
    /** Core-owned admission and execution of ZCode scheduled task tools. */
    automationTools?: NativeAutomationTools;
    text: string;
    /** User-authored canonical text before command expansion; empty for model-only continuation. */
    canonicalInput?: string;
    /** Resolved by Core and persisted with the user message; never browser paths/upload handles. */
    readonly attachments?: readonly ModelMessageContentBlock[];
    signal: AbortSignal;
    /** Exact admitted selection, or the session snapshot for a direct caller. No endpoints/keys. */
    readonly modelSelection?: ModelSelection;
    /** Core-owned permission snapshot; Plan takes precedence over the selected mode. */
    permission: { readonly mode: CollaborationMode; readonly planEnabled: boolean };
    onEvent(event: NativeTurnEvent): Promise<void>;
    requestApproval(request: NativeTurnApproval): Promise<"allow" | "deny">;
    /** Codex has completed a proposal, not a server request. Core owns approval and the mode transition. */
    requestPlanApproval?(request: { id: string; plan: string }, options: { signal: AbortSignal }): Promise<NativePlanDecision>;
    /** Core owns the existing user-input broker; empty answers mean no user selection. */
    requestUserInput(request: { id: string; toolCallId: string; questions: AskUserQuestion[] }, options: { signal: AbortSignal }): Promise<Record<string, string>>;
  }): Promise<{ text: string; threadId: string; turnId?: string; toolCallCount: number }>;
}
