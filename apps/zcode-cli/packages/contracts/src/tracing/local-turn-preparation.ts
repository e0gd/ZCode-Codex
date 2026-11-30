import { AsyncLocalStorage } from "node:async_hooks";
import { LOCAL_TTFT_MAX_PENDING, localTtftNow, type LocalTtftDetail } from "@zcode/shared";

type PreparationTrace = { queryId?: string; sessionId?: string; turnId?: string };
type NativePreparationStage = Extract<LocalTtftDetail["stage"], `native_${string}`>;
const nativeTurnScope = new AsyncLocalStorage<{ trace: PreparationTrace; signal: AbortSignal; observed: Set<"text" | "tool"> }>();

/** Limit transport observation to the actual executor, never account or title traffic. */
export function runWithLocalNativeTurn<T>(trace: PreparationTrace, signal: AbortSignal, run: () => T): T {
  if (!trace.queryId || !subscriptions.get(trace.queryId)?.localOnly) return run();
  return nativeTurnScope.run({ trace, signal, observed: new Set() }, run);
}

/** The adapter calls this only for a validated parent observation, not a synthetic UI row. */
export function recordLocalNativeOutput(kind: "text" | "tool", toolCallId?: string): void {
  const scope = nativeTurnScope.getStore();
  if (!scope || scope.signal.aborted || scope.observed.has(kind)) return;
  const { queryId, sessionId, turnId } = scope.trace;
  if (!queryId || !sessionId || !turnId) return;
  const subscription = subscriptions.get(queryId);
  if (!subscription) return;
  scope.observed.add(kind);
  publishSafely(subscription, { sessionId, turnId, stage: "native_first_output", kind, start: localTtftNow(), toolCallId });
}

export function beginLocalNativeStage(stage: NativePreparationStage): (outcome?: PreparationOutcome) => void {
  const scope = nativeTurnScope.getStore();
  if (!scope) return noop;
  const end = beginLocalTurnPreparation(scope.trace, stage);
  return (outcome) => end(outcome === "failed" && scope.signal.aborted ? "cancelled" : outcome);
}

export function observeLocalNativeStage<T>(stage: NativePreparationStage, run: () => Promise<T>): Promise<T> {
  if (!nativeTurnScope.getStore()) return run();
  const end = beginLocalNativeStage(stage);
  try {
    return run().then((result) => {
      end();
      return result;
    }, (error: unknown) => {
      end("failed");
      throw error;
    });
  } catch (error) {
    end("failed");
    throw error;
  }
}

type PreparationStage =
  | Exclude<LocalTtftDetail["stage"], "attempt" | "retry_wait" | "user_confirmation">
  | "execution";
export type LocalTurnPreparationFact = {
  sessionId: string;
  turnId: string;
} & (
  | { stage: "native_first_output"; start: number; kind: "text" | "tool"; toolCallId?: string }
  | { id: string; stage: PreparationStage; start: number; end?: number; outcome?: PreparationOutcome }
);
type PreparationOutcome = "completed" | "failed" | "cancelled";
type Subscription = { publish: (fact: LocalTurnPreparationFact) => void; sequence: number; localOnly: boolean };
// 仅保存观察回调，不保存业务输入或阶段事实；CLI recorder 独占事实与订阅生命周期。
const subscriptions = new Map<string, Subscription>();
const noop = () => {};
function publishSafely(subscription: Subscription, value: LocalTurnPreparationFact): void {
  try { subscription.publish(value); } catch { /* Diagnostics cannot change execution. */ }
}
export function observeLocalTurnPreparation(
  inputId: string,
  publish: Subscription["publish"],
  localOnly = false,
): () => void {
  if (subscriptions.size >= LOCAL_TTFT_MAX_PENDING || subscriptions.has(inputId)) return noop;
  const subscription = { publish, sequence: 0, localOnly };
  subscriptions.set(inputId, subscription);
  return () => {
    if (subscriptions.get(inputId) === subscription) subscriptions.delete(inputId);
  };
}
export function beginLocalTurnPreparation(
  trace: PreparationTrace,
  stage: PreparationStage,
): (outcome?: PreparationOutcome) => void {
  const subscription = trace.queryId ? subscriptions.get(trace.queryId) : undefined;
  if (!subscription || !trace.sessionId || !trace.turnId) return noop;
  const fact = {
    sessionId: trace.sessionId,
    turnId: trace.turnId,
    id: `prepare:${subscription.sequence++}`,
    stage,
    start: localTtftNow(),
  };
  const publish = (value: LocalTurnPreparationFact) => {
    // 观测回调失败不得改变 Core 的返回值或异常；首输出解绑后不再补采工具循环。
    if (subscriptions.get(trace.queryId!) !== subscription) return;
    publishSafely(subscription, value);
  };
  publish(fact);
  let ended = false;
  return (outcome = "completed") => {
    if (ended) return;
    ended = true;
    publish({ ...fact, end: localTtftNow(), outcome });
  };
}
