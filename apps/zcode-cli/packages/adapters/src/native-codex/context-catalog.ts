import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";

interface CatalogEntry extends Record<string, unknown> {
  slug: string;
}

interface CatalogRuntime {
  binaryPath: string;
  codexHome: string;
  env?: NodeJS.ProcessEnv;
}

const catalogOutputLimitBytes = 8 * 1024 * 1024;
const catalogTimeoutMs = 10_000;
let cachedCatalog: { key: string; models: Promise<readonly CatalogEntry[]> } | undefined;

export function nativeContextWindow(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error("Native Codex model context window must be a positive safe integer. Check the selected model's context configuration.");
  return value;
}

function nativeModelCatalogUnavailable(): Error {
  return Object.assign(new Error("Could not prepare Codex's model catalog. Update the official Codex CLI and check the selected model settings."), {
    code: "NATIVE_CODEX_MODEL_CATALOG_UNAVAILABLE",
  });
}

function isCatalogEntry(value: unknown): value is CatalogEntry {
  return value !== null && typeof value === "object" && "slug" in value &&
    typeof value.slug === "string" && value.slug.length > 0;
}

function readBundledCatalog(runtime: CatalogRuntime): Promise<readonly CatalogEntry[]> {
  return new Promise((resolve, reject) => {
    execFile(runtime.binaryPath, ["debug", "models", "--bundled"], {
      cwd: runtime.codexHome,
      env: { ...(runtime.env ?? process.env), CODEX_HOME: runtime.codexHome },
      encoding: "utf8",
      timeout: catalogTimeoutMs,
      maxBuffer: catalogOutputLimitBytes,
      windowsHide: true,
    }, (error, stdout) => {
      if (!error) {
        try {
          const catalog: unknown = JSON.parse(stdout);
          if (catalog !== null && typeof catalog === "object" && "models" in catalog &&
              Array.isArray(catalog.models) && catalog.models.length > 0 &&
              catalog.models.every(isCatalogEntry) &&
              new Set(catalog.models.map(model => model.slug)).size === catalog.models.length) {
            resolve(catalog.models);
            return;
          }
        } catch { /* 不输出原生命令或目录正文。 */ }
      }
      reject(nativeModelCatalogUnavailable());
    });
  });
}

async function bundledCatalog(runtime: CatalogRuntime): Promise<readonly CatalogEntry[]> {
  const info = await stat(runtime.binaryPath).catch(() => { throw nativeModelCatalogUnavailable(); });
  const key = JSON.stringify([runtime.binaryPath, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
  if (cachedCatalog?.key === key) return cachedCatalog.models;
  const entry = { key, models: readBundledCatalog(runtime) };
  cachedCatalog = entry;
  try { return await entry.models; }
  catch (error) {
    if (cachedCatalog === entry) cachedCatalog = undefined;
    throw error;
  }
}

function longestPrefix(models: readonly CatalogEntry[], id: string): CatalogEntry | undefined {
  let best: CatalogEntry | undefined;
  for (const model of models) {
    if (id.startsWith(model.slug) && (!best || model.slug.length > best.slug.length)) best = model;
  }
  return best;
}

function genericModel(modelId: string): CatalogEntry {
  return {
    slug: modelId,
    display_name: modelId,
    base_instructions: "You are Codex, a coding assistant. Help the user work in their project.",
    supported_reasoning_levels: [],
    shell_type: "unified_exec",
    visibility: "none",
    supported_in_api: true,
    priority: 99,
    support_verbosity: false,
    truncation_policy: { mode: "bytes", limit: 10_000 },
    experimental_supported_tools: [],
    include_apps_usage_instructions: false,
    effective_context_window_percent: 95,
  };
}

function supportsPersistent(model: CatalogEntry): boolean {
  const levels = model.supported_reasoning_levels;
  return Array.isArray(levels) && levels.some(level =>
    level !== null && typeof level === "object" && level.effort === "persistent");
}

export async function bundledPersistentModels(runtime: CatalogRuntime): Promise<string[]> {
  return (await bundledCatalog(runtime)).filter(supportsPersistent).map(model => model.slug);
}

function createNativeContextCatalog(models: readonly CatalogEntry[], modelId: string, contextWindow: number): { models: CatalogEntry[] } {
  const namespace = /^[A-Za-z0-9_-]+\/([^/]+)$/u.exec(modelId)?.[1];
  const template = longestPrefix(models, modelId) ?? (namespace ? longestPrefix(models, namespace) : undefined);
  // 仅覆盖当前型号的容量；保留其原生能力和可用比例，别名也不改 API 请求里的型号。
  const selected = { ...(template ?? genericModel(modelId)), slug: modelId, context_window: contextWindow, max_context_window: contextWindow };
  return { models: template?.slug === modelId
    ? models.map(model => model.slug === modelId ? selected : model)
    : [...models, selected] };
}

export async function prepareNativeContextCatalog(
  runtime: CatalogRuntime,
  modelId: string,
  contextWindow: number | undefined,
  directory: string,
  signal: AbortSignal,
  write: (path: string, value: unknown) => Promise<void>,
  effort?: string,
): Promise<string | undefined> {
  if (contextWindow === undefined && effort !== "persistent") return undefined;
  const models = await bundledCatalog(runtime);
  signal.throwIfAborted();
  // 旧 CLI 不理解 Persistent。容量可借用相似模板，但能力只能来自实际二进制中的精确型号。
  if (effort === "persistent" && !models.some(model => model.slug === modelId && supportsPersistent(model))) {
    throw Object.assign(new Error("Persistent requires a compatible Codex CLI and model."), {
      code: "NATIVE_CODEX_PERSISTENT_UNAVAILABLE",
    });
  }
  if (contextWindow === undefined) return undefined;
  const catalog = createNativeContextCatalog(models, modelId, contextWindow);
  const path = join(directory, "turn-model-catalog.json");
  await write(path, catalog).catch(() => { throw nativeModelCatalogUnavailable(); });
  return path;
}
