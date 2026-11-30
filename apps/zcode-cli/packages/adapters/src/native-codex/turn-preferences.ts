import { codexPromptSchema } from "@zcode/shared";
import type { NativeCodexTurnPreferences } from "./contract.js";

const defaultPromptContext = "No custom Codex prompt is configured for this turn. Any earlier zcode-codex-prompt instructions are withdrawn; follow native Codex and applicable project/skill instructions.";
const automaticDelegationPolicy = "Proactively delegate useful independent work to subagents when it improves the task. For several substantial, non-overlapping work items with no dependencies on each other, start them concurrently instead of waiting on each one before starting the next. Keep simple work in the main agent. Delegation does not broaden permissions or override explicit user/project constraints.";
const explicitDelegationPolicy = "Do not spawn subagents unless the user or applicable AGENTS.md/skill instructions explicitly request subagents, delegation, or parallel agent work. Handle other work in the main agent.";

/** 验证并复制 Host 的本轮值；后续资源发现 await 期间的设置修改不能污染已接纳输入。 */
export function admitNativeCodexTurnPreferences(value: NativeCodexTurnPreferences = {}): Readonly<NativeCodexTurnPreferences> {
  const prompt = codexPromptSchema.safeParse(value.codexPrompt === undefined ? "" : value.codexPrompt);
  if (!prompt.success) throw Object.assign(new Error("Codex prompt is invalid. Check the prompt in Settings → Codex integration."), { code: "NATIVE_CODEX_PROMPT_INVALID" });
  return Object.freeze({ codexAutoSubagentsEnabled: value.codexAutoSubagentsEnabled === true, codexPrompt: prompt.data });
}

export function nativeCodexTurnContext(preferences: Readonly<NativeCodexTurnPreferences>, pluginWarning?: string): Record<string, { kind: "application"; value: string }> {
  const policy = preferences.codexAutoSubagentsEnabled ? automaticDelegationPolicy : explicitDelegationPolicy;
  const prompt = preferences.codexPrompt ?? "";
  // 0.166 的 thread/resume 不刷新旧开发指令；稳定的逐轮 key 也须在清空时明确撤回旧提示词。
  // 保留 native base/developer 指令，不把附加提示词伪装成用户消息或写入 Codex 配置文件。
  return {
    "zcode-codex-subagents": { kind: "application", value: `<zcode_subagent_policy>\n${policy}\n</zcode_subagent_policy>` },
    "zcode-codex-prompt": { kind: "application", value: prompt.trim() ? prompt : defaultPromptContext },
    ...(pluginWarning === undefined ? {} : {
      "zcode-plugin-mcp-availability": { kind: "application" as const, value: pluginWarning || "No package MCP warnings for this turn; only currently exposed tools establish availability." },
    }),
  };
}
