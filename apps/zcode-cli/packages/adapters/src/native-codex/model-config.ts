import type {
  ModelSelection,
  NativeCodexModelConfig,
  NativeCodexReasoningEffort,
} from "@zcode/contracts";
import type { Provider, ProviderModel } from "@zcode/provider";
import { compileModelOptionMap } from "@zcode/model-option-map";
import { nativeContextWindow } from "./context-catalog.js";

const nativeEfforts = new Set<NativeCodexReasoningEffort>([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
]);

export function validNativeEffort(effort: string, subscription: boolean): boolean {
  return subscription ? /^[a-z][a-z0-9_-]{0,31}$/u.test(effort) : nativeEfforts.has(effort);
}

/** Convert already-authorized registry facts, never submission-supplied provider configuration. */
export function resolveNativeCodexModelConfig(
  selection: ModelSelection,
  provider: Provider,
  model: ProviderModel,
): NativeCodexModelConfig {
  if (selection.providerId !== provider.providerId || selection.modelId !== model.modelId)
    throw new Error("Native Codex provider/model lookup does not match the selection.");
  const api = provider.config.api;
  const access = provider.config.access;
  const subscription = access.type === "codex-chatgpt";
  if (subscription !== (selection.providerId === "chatgpt-subscription"))
    throw new Error(
      "ChatGPT subscription authentication requires its protected provider identity.",
    );
  if (api.type !== "openai-responses")
    throw new Error("Native Codex requires a configured OpenAI Responses provider.");
  if (!subscription && (access.type === "zhipu-account" || !access.apiKey?.trim()))
    throw new Error("Native Codex requires configured API-key authentication.");
  if (api.headers && Object.keys(api.headers).length)
    throw new Error("Native Codex does not support this provider's custom headers.");
  // 订阅目录的预算 1 只是 Registry 占位；API 模型才使用用户已有的上下文字段覆盖原生默认。
  const contextWindow = subscription
    ? undefined
    : nativeContextWindow(model.config.properties.contextWindow);
  const baseConfig: NativeCodexModelConfig = subscription
    ? { authMode: "chatgpt", modelId: model.modelId }
    : {
        modelId: model.modelId,
        baseUrl: api.baseUrl,
        apiKey: access.apiKey,
        ...(contextWindow === undefined ? {} : { contextWindow }),
      };
  const level = selection.options?.reasoningLevel;
  if (level === undefined || !model.config.optionSpecs.reasoningLevel.values.includes(level))
    throw new Error("Native Codex reasoning level is not supported by the selected model.");
  // 使用 Provider 自己的选项映射；不能把 UI 档位当成 API effort，或静默丢掉其它 body 变更。
  const patch = compileModelOptionMap(
    model.config.optionSpecs.reasoningLevel.map,
    "reasoningLevel",
  ).evaluate(level);
  const keys = Object.keys(patch);
  if (!keys.length && level === "disabled") return baseConfig;
  // JsonValue 包含只读数组；先收窄为 unknown，避免 Array.isArray 无法排除 readonly 数组。
  const reasoning: unknown = patch.reasoning;
  if (
    keys.length !== 1 ||
    !reasoning ||
    Array.isArray(reasoning) ||
    typeof reasoning !== "object" ||
    !("effort" in reasoning) ||
    Object.keys(reasoning).length !== 1 ||
    typeof reasoning.effort !== "string" ||
    !validNativeEffort(reasoning.effort, subscription)
  ) {
    throw new Error("Native Codex cannot represent the selected model's reasoning option mapping.");
  }
  const reasoningEffort = reasoning.effort as NativeCodexReasoningEffort;
  // Persistent 是 CLI 模式。禁止把普通档位映射为持续任务，也不能把已选的持续任务静默降级。
  if ((level === "persistent") !== (reasoningEffort === "persistent")) {
    throw new Error("Persistent must be explicitly selected and mapped to the same Codex effort.");
  }
  return { ...baseConfig, reasoningEffort };
}
