import { constants } from "node:fs";
import { access, mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { NativeCodexModelResolver, NativeTurnExecutor } from "@zcode/contracts";
import { NativeCodexAccountController, type NativeCodexAccountOptions } from "./account.js";
import type { NativeCodexResourceSnapshot, NativeCodexTurnPreferences } from "./contract.js";
import { NativeCodexExecutor, pathKey, validateMcpOverrides, type NativeCodexOptions } from "./executor.js";
import { bundledPersistentModels } from "./context-catalog.js";
export { NativeCodexExecutor } from "./executor.js";
export { resolveNativeCodexModelConfig } from "./model-config.js";
export type { NativeCodexOptions } from "./executor.js";
export { NativeCodexAccountController } from "./account.js";
export type { NativeCodexAccountOptions } from "./account.js";
export type { NativeCodexResourcePreferences, NativeCodexResourceSnapshot, NativeCodexTurnPreferences } from "./contract.js";

export interface NativeCodexDiscoveryOptions {
  env?: NodeJS.ProcessEnv;
  binaryPath?: string;
  platform?: NodeJS.Platform;
  arch?: string;
}
function environmentValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find(key => key.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

async function executablePath(candidate: string, platform: NodeJS.Platform): Promise<string | undefined> {
  if (!isAbsolute(candidate) || /\.(?:cmd|bat|ps1)$/iu.test(candidate)) return undefined;
  if (platform === "win32" && ![".exe", ".com"].includes(extname(candidate).toLowerCase())) return undefined;
  try {
    if (!(await stat(candidate)).isFile()) return undefined;
    if (platform !== "win32") await access(candidate, constants.X_OK);
    const canonical = await realpath(candidate);
    if (platform === "win32" && ![".exe", ".com"].includes(extname(canonical).toLowerCase())) return undefined;
    return canonical;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") return undefined;
    throw error;
  }
}
function vendorBinaries(root: string, target: string, fileName: string): string[] {
  return ["codex", "bin"].map(directory => join(root, "vendor", target, directory, fileName));
}

/** Read-only, bounded local discovery; never run npm, a shell wrapper, or a workspace command. */
export async function discoverNativeCodexBinary(options: NativeCodexDiscoveryOptions = {}): Promise<string> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const override = options.binaryPath ?? env.ZCODE_CODEX_BINARY;
  if (override !== undefined) {
    const found = await executablePath(override, platform);
    if (!found) throw new Error("ZCODE_CODEX_BINARY must point to an existing absolute native executable; shell wrappers are unsupported.");
    return found;
  }
  const architecture = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : undefined;
  const system = platform === "win32" ? "pc-windows-msvc" : platform === "darwin" ? "apple-darwin" : platform === "linux" ? "unknown-linux-musl" : undefined;
  if (!architecture || !system) throw new Error("The installed Codex discovery does not support this operating system or architecture; configure ZCODE_CODEX_BINARY explicitly.");
  const target = `${architecture}-${system}`;
  const fileName = platform === "win32" ? "codex.exe" : "codex";
  const paths = (environmentValue(env, "PATH") ?? "").split(platform === "win32" ? ";" : ":")
    .map(entry => entry.replace(/^"|"$/gu, ""))
    .filter(entry => isAbsolute(entry));
  const candidates: string[] = [];
  for (const directory of paths) {
    candidates.push(join(directory, fileName));
    const packageRoots = [
      join(directory, "node_modules", "@openai"),
      join(directory, "..", "lib", "node_modules", "@openai"),
    ];
    for (const packages of packageRoots) {
      const core = join(packages, "codex");
      const platformPackage = `codex-${platform}-${arch}`;
      candidates.push(...vendorBinaries(core, target, fileName));
      candidates.push(...vendorBinaries(join(packages, platformPackage), target, fileName));
      candidates.push(...vendorBinaries(join(core, "node_modules", "@openai", platformPackage), target, fileName));
    }
  }
  if (platform === "win32") {
    const localAppData = environmentValue(env, "LOCALAPPDATA");
    if (localAppData && isAbsolute(localAppData)) {
      const installed = join(localAppData, "Programs", "Codex");
      candidates.push(...vendorBinaries(join(installed, "package"), target, fileName));
      candidates.push(join(installed, "resources", fileName));
    }
  }
  for (const candidate of new Set(candidates)) {
    const found = await executablePath(candidate, platform);
    if (found) return found;
  }
  throw new Error("Codex executable was not found. Install the official Codex CLI and add it to PATH, or configure ZCODE_CODEX_BINARY.");
}

export interface NativeCodexProjectOptions {
  workspacePath: string;
  env?: NodeJS.ProcessEnv;
  binaryPath?: string;
  codexHome?: string;
  resolveTurnPreferences?: () => Promise<NativeCodexTurnPreferences>;
  resolveResources?: (canonicalInput: string) => Promise<NativeCodexResourceSnapshot>;
  resolveModel?: NativeCodexModelResolver;
}

/** Reuses ZCode's independent managed home, never the user's separate CODEX_HOME. */
export function resolveNativeCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  const dataBase = env.ZCODE_DATA_BASE_DIR?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  const home = env.ZCODE_CODEX_HOME ?? join(dataBase, ".zcode", "codex-home");
  if (!isAbsolute(home)) throw new Error("ZCODE_CODEX_HOME must be an absolute independent data directory.");
  return home;
}

/** Offline capability discovery only. Never reveal executable paths or catalog contents to the client. */
export async function getNativeCodexPersistentModels(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  try {
    const binaryPath = await discoverNativeCodexBinary({ env });
    const codexHome = resolveNativeCodexHome(env);
    await mkdir(codexHome, { recursive: true, mode: 0o700 });
    return await bundledPersistentModels({ binaryPath, codexHome, env });
  } catch {
    // 未安装或旧版 CLI 不支持离线目录，不影响其他推理档位。
    return [];
  }
}

/** Lazy account owner; construction discovers the binary but never logs in or executes a model. */
export async function createNativeCodexAccountController(options: Pick<NativeCodexAccountOptions, "env" | "onCatalog"> & { binaryPath?: string; codexHome?: string }): Promise<NativeCodexAccountController> {
  const env = options.env ?? process.env;
  const binaryPath = await discoverNativeCodexBinary({ env, binaryPath: options.binaryPath });
  const codexHome = options.codexHome ?? resolveNativeCodexHome(env);
  if (!isAbsolute(codexHome)) throw new Error("Native Codex account home must be absolute.");
  return new NativeCodexAccountController({ codexHome, binaryPath, env: { ...env }, onCatalog: options.onCatalog });
}

/** Project-authoritative selection; ordinary CODEX_HOME belongs to the user's separate Codex installation. */
export async function createNativeCodexExecutor(options: NativeCodexProjectOptions): Promise<NativeTurnExecutor> {
  const env = options.env ?? process.env;
  const binaryPath = await discoverNativeCodexBinary({ env, binaryPath: options.binaryPath });
  const codexHome = options.codexHome ?? resolveNativeCodexHome(env);
  if (!isAbsolute(codexHome)) throw new Error("ZCODE_CODEX_HOME must be an absolute independent data directory.");
  const workspace = await realpath(options.workspacePath);
  const assertIndependentHome = (home: string) => {
    const inside = relative(workspace, home);
    if (!inside || (!inside.startsWith(`..${sep}`) && inside !== ".." && !isAbsolute(inside))) {
      throw new Error("Native Codex home must be outside the project workspace.");
    }
  };
  assertIndependentHome(resolve(codexHome));
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  const canonicalHome = await realpath(codexHome);
  assertIndependentHome(canonicalHome);
  return new NativeCodexExecutor({
    workspacePath: options.workspacePath,
    binaryPath,
    codexHome: canonicalHome,
    ...(options.resolveModel ? { resolveModel: options.resolveModel } : {}),
    ...(options.resolveTurnPreferences ? { resolveTurnPreferences: options.resolveTurnPreferences } : {}),
    ...(options.resolveResources ? { resolveResources: options.resolveResources } : {}),
    ...nativeCodexEnvironmentOptions(env),
    env: { ...env },
  });
}

function nativeCodexEnvironmentOptions(env: NodeJS.ProcessEnv): Pick<NativeCodexOptions, "configOverrides" | "skillRoots" | "baseUrl" | "stateDirectory" | "model" | "provider"> {
  const configOverrides = env.ZCODE_CODEX_MCP_OVERRIDES_JSON === undefined
    ? undefined
    : validateMcpOverrides(JSON.parse(env.ZCODE_CODEX_MCP_OVERRIDES_JSON));
  let skillRoots: string[] | undefined;
  if (env.ZCODE_CODEX_SKILL_ROOTS) {
    const parsed: unknown = JSON.parse(env.ZCODE_CODEX_SKILL_ROOTS);
    if (!Array.isArray(parsed) || !parsed.every(root => typeof root === "string" && isAbsolute(root))) throw new Error("ZCODE_CODEX_SKILL_ROOTS must be a JSON array of absolute paths.");
    skillRoots = parsed as string[];
  }
  return {
    ...(configOverrides ? { configOverrides } : {}),
    ...(skillRoots ? { skillRoots } : {}),
    ...(env.ZCODE_CODEX_BASE_URL ? { baseUrl: env.ZCODE_CODEX_BASE_URL } : {}),
    ...(env.ZCODE_CODEX_STATE_DIR ? { stateDirectory: env.ZCODE_CODEX_STATE_DIR } : {}),
    ...(env.ZCODE_CODEX_MODEL ? { model: env.ZCODE_CODEX_MODEL } : {}),
    ...(env.ZCODE_CODEX_PROVIDER ? { provider: env.ZCODE_CODEX_PROVIDER } : {}),
  };
}

/** Synchronous opt-in selection; all filesystem/process work remains in execute. */
export function createNativeCodexExecutorFromEnv(workspacePath: string, env: NodeJS.ProcessEnv = process.env, resolveModel?: NativeCodexModelResolver): NativeTurnExecutor | undefined {
  const selected = env.ZCODE_CODEX_WORKSPACE;
  if (!selected || pathKey(selected) !== pathKey(workspacePath)) return undefined;
  if (!isAbsolute(selected) || !env.ZCODE_CODEX_BINARY || !isAbsolute(env.ZCODE_CODEX_BINARY) || !env.CODEX_HOME || !isAbsolute(env.CODEX_HOME)) {
    throw new Error("Native Codex requires absolute ZCODE_CODEX_WORKSPACE, ZCODE_CODEX_BINARY and CODEX_HOME paths.");
  }
  return new NativeCodexExecutor({ workspacePath: selected, binaryPath: env.ZCODE_CODEX_BINARY, codexHome: env.CODEX_HOME,
    ...(resolveModel ? { resolveModel } : {}),
    ...nativeCodexEnvironmentOptions(env),
    env: { ...env },
  });
}
