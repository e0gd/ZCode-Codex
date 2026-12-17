import {
  isZCodeAgentProvider,
  resolveModelProviderFamilySpecByProviderId,
  zcodeProviderAccountAccessSchema,
  type ZCodeProviderAccountAccess,
  type ZCodeProvider,
} from "@zcode/shared";
import type { ModelSelectionView } from "@zcode/services";
import type { ModelSelectGroup } from "@/ModelConfigSelect.js";
import { decodeCustomModelValue, encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import { shouldShowModelVisionBadge } from "@/lib/modelVisionBadge.js";

export interface ModelProviderGroupLabelOptions {
  apiKeyLabel?: string;
  apiKeyBadgeLabel?: string;
  codingPlanLabel?: string;
  codingPlanBadgeLabel?: string;
  startPlanLabel?: string;
  startPlanBadgeLabel?: string;
  teamPlanBadgeLabel?: string;
  teamPlanFallbackLabel?: string;
  chatgptSubscriptionLabel?: string;
}

/** 供应商目录跨引擎共享；Persistent 的实际能力属于执行 Host，不能由已保存的档位推断。 */
function restrictPersistent(
  view: ModelSelectionView,
  supportedModels: readonly string[],
): ModelSelectionView {
  let changed = false;
  const providers = view.providers.map((provider) => {
    const responses =
      provider.config.api?.type === "openai-responses" &&
      !Object.keys(provider.config.api.headers ?? {}).length;
    let modified = false;
    const models = provider.models.map((model) => {
      const { optionSpecs } = model.config;
      const spec = optionSpecs?.reasoningLevel;
      if (
        !spec?.values?.includes("persistent") ||
        (responses && supportedModels.includes(model.modelId))
      )
        return model;
      modified = true;
      const reasoningLevel = {
        ...spec,
        values: spec.values.filter((level) => level !== "persistent"),
      };
      return {
        ...model,
        config: { ...model.config, optionSpecs: { ...optionSpecs, reasoningLevel } },
      };
    });
    if (!modified) return provider;
    changed = true;
    return { ...provider, models };
  });
  if (!changed) return view;

  // 保留草稿与模型身份，但过期的档位必须重新选择，不能自动切到更低档位。
  const filtered = { ...view, providers };
  const unavailable = (selection: NonNullable<ModelSelectionView["effectiveSelection"]>) =>
    selection.options?.reasoningLevel === "persistent" &&
    !providers
      .find((p) => p.providerId === selection.providerId)
      ?.models.find((m) => m.modelId === selection.modelId)
      ?.config.optionSpecs?.reasoningLevel?.values?.includes("persistent");
  if (filtered.preferredSelection && unavailable(filtered.preferredSelection))
    delete filtered.preferredSelection;
  if (filtered.effectiveSelection && unavailable(filtered.effectiveSelection)) {
    const { providerId, modelId } = filtered.effectiveSelection;
    filtered.effectiveSelection = { providerId, modelId };
    filtered.selectionIssue = "reasoning-level-not-supported";
  }
  return filtered;
}

/** 未确认 Codex 引擎时过滤订阅目录和隐含首选值；保留原意图，不自动切换计费来源。 */
export function filterModelSelectionForExecutionEngine(
  view: ModelSelectionView,
  executionEngine: "zcode" | "codex" | null | undefined,
  persistentModels: readonly string[] = [],
): ModelSelectionView {
  view = restrictPersistent(view, executionEngine === "codex" ? persistentModels : []);
  if (executionEngine === "codex") return view;
  const providers = view.providers.filter(
    (provider) =>
      provider.providerId !== "chatgpt-subscription" &&
      provider.config.access?.type !== "codex-chatgpt",
  );
  if (providers.length === view.providers.length) return view;
  const visibleIds = new Set(providers.map((provider) => provider.providerId));
  const filtered = { ...view, providers };
  if (filtered.preferredSelection && !visibleIds.has(filtered.preferredSelection.providerId))
    delete filtered.preferredSelection;
  if (filtered.effectiveSelection && !visibleIds.has(filtered.effectiveSelection.providerId)) {
    filtered.effectiveSelection = null;
    filtered.selectionIssue = "provider-not-found";
  }
  return filtered;
}

function supportsRegistryApiFormat(
  selectedProvider: ZCodeProvider,
  apiFormat: string | null | undefined,
): boolean {
  if (!apiFormat) return false;
  // 仅剩 glm（ZCode Agent）provider；三方 CLI 的 api format 差异已随 provider 下线。
  return isZCodeAgentProvider(selectedProvider);
}

export function buildRegistryModelSelectGroups(
  selectedProvider: ZCodeProvider,
  view: ModelSelectionView,
  labels: ModelProviderGroupLabelOptions = {},
  executionEngine?: "zcode" | "codex" | null,
): ModelSelectGroup[] {
  return filterModelSelectionForExecutionEngine(view, executionEngine).providers.flatMap(
    (provider) => {
      if (!supportsRegistryApiFormat(selectedProvider, provider.config.api?.type)) {
        return [];
      }

      const accountAccess = zcodeProviderAccountAccessSchema.safeParse(provider.config.access);
      const accountPresentation = accountAccess.success
        ? getRegistryAccountProviderGroupPresentation(
            provider.providerId,
            accountAccess.data,
            labels,
          )
        : null;

      // 合并菜单仍需区分同名供应商的接入方式；API 标识直接来自 access，不能从名称猜测。
      const subscription = provider.config.access?.type === "codex-chatgpt";
      const labelBadge = subscription
        ? "ChatGPT"
        : (accountPresentation?.labelBadge ??
          (provider.config.access?.type === "api-key" ||
          provider.config.access?.type === "zhipu-coding-plan-api-key"
            ? (labels.apiKeyBadgeLabel ?? "API")
            : undefined));

      return [
        {
          key: `registry-provider:${provider.providerId}`,
          label: subscription
            ? (labels.chatgptSubscriptionLabel ?? "ChatGPT subscription (Codex)")
            : accountPresentation?.label || provider.providerName?.trim() || provider.providerId,
          ...(provider.config.logo ? { logo: provider.config.logo } : {}),
          ...(labelBadge ? { labelBadge } : {}),
          ...(accountPresentation ? { directItems: true } : {}),
          items: provider.models.map(({ modelId, config }) => ({
            key: `registry-provider:${provider.providerId}:${modelId}`,
            value: encodeCustomModelValue(provider.providerId, modelId),
            name: modelId,
            ...(shouldShowModelVisionBadge(
              modelId,
              config.properties?.inputFormat?.supportsImage,
              provider.config.access,
            )
              ? { supportsVisionInput: true }
              : {}),
          })),
        },
      ];
    },
  );
}

function getRegistryAccountProviderGroupPresentation(
  providerId: string,
  access: ZCodeProviderAccountAccess,
  labels: ModelProviderGroupLabelOptions,
): Pick<ModelSelectGroup, "label" | "labelBadge"> {
  const familySpec = resolveModelProviderFamilySpecByProviderId(providerId);
  const label = familySpec?.label ?? providerId;
  if (access.mode === "start-plan") {
    return { label: "Start Plan", labelBadge: labels.startPlanBadgeLabel ?? "Free" };
  }
  if (access.mode === "team-coding-plan") {
    return { label, labelBadge: labels.teamPlanBadgeLabel ?? "Team" };
  }
  return { label, labelBadge: labels.codingPlanBadgeLabel ?? "Individual" };
}

export function resolveModelDisplayName(
  modelGroups: readonly ModelSelectGroup[],
  value: string,
): string | null {
  for (const group of modelGroups) {
    const matched = group.items.find((item) => item.value === value);
    if (matched) return matched.name;
  }

  return decodeCustomModelValue(value)?.modelName ?? null;
}
