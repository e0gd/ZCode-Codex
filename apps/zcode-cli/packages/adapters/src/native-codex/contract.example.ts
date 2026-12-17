import type { NativeCodexAccountPort } from "./contract.js";

/** Reading account state must not start a login or execute a model. */
export async function observeCodexAccount(account: NativeCodexAccountPort): Promise<string> {
  const state = await account.command({ action: "read" });
  return state.status;
}

/** Only a requested capability returns model IDs; absent means unsupported. */
export const persistentCapabilityExample = {
  request: { includeCodexPersistentModels: true },
  response: { codexPersistentModels: ["example-supported-model"] },
} as const;
