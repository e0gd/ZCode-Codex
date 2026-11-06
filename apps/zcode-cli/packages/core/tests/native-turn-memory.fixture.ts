import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import {
  InMemorySessionEventStore,
  SessionEventType,
  createMessageId,
  createRootTraceContext,
  createSessionId,
  createTurnId,
} from "@zcode/contracts";
import { NativeChildObserver } from "../../adapters/src/native-codex/connection.js";
import { executeNativeTurn } from "../src/runtime/methods/native-turn.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createRecordingMessageStore } from "./runtime-output-token-continuation-test-helpers.js";

const children = 4;
const batches = 256;
const deltaBytes = 128 * 1024;
const heapSamples: number[] = [];
const store = createRecordingMessageStore();
const eventStore = new InMemorySessionEventStore();
let progress = 0;

function sample(): void {
  globalThis.gc?.();
  heapSamples.push(process.memoryUsage().heapUsed);
}

const runtime = createTestAgentRuntime(
  createSessionId("native-memory-fixture"),
  { workingDirectory: tmpdir(), titleGeneration: { enabled: false } },
  {
    eventStore,
    sessionStore: store as never,
    modelFactory() { throw new Error("Memory regression must not perform inference"); },
    nativeTurnExecutor: {
      async execute(input) {
        const observer = new NativeChildObserver(event => input.onEvent(event), input.sessionId);
        for (let child = 0; child < children; child++) {
          await observer.collaboration({ type: "subAgentActivity", kind: "started", id: `spawn-${child}`, agentThreadId: `child-${child}` });
          await observer.notification({ method: "item/started", params: {
            threadId: `child-${child}`, turnId: `turn-${child}`,
            item: { type: "commandExecution", id: `command-${child}`, command: "isolated fixture" },
          } });
        }
        const delta = "x".repeat(deltaBytes - 1) + "\n";
        for (let batch = 0; batch < batches; batch++) {
          for (let child = 0; child < children; child++) {
            await observer.notification({ method: "item/commandExecution/outputDelta", params: {
              threadId: `child-${child}`, turnId: `turn-${child}`, itemId: `command-${child}`, delta,
            } });
          }
          if ((batch + 1) % 64 === 0) sample();
        }
        for (let child = 0; child < children; child++) {
          await observer.notification({ method: "item/completed", params: {
            threadId: `child-${child}`, turnId: `turn-${child}`,
            item: { type: "commandExecution", id: `command-${child}`, aggregatedOutput: "complete official result" },
          } });
          await observer.notification({ method: "turn/completed", params: {
            threadId: `child-${child}`, turn: { id: `turn-${child}`, status: "completed" },
          } });
        }
        return { text: "done", threadId: "fixture-parent", toolCallCount: children };
      },
    },
  },
);
runtime.subscribeEvents({ onSessionEvent(event) {
  if (event.type !== SessionEventType.ToolCallProgress) return;
  progress++;
  const preview = (event.payload as { outputPreview: { fullText: string; totalBytes: number } }).outputPreview;
  assert(preview.fullText.length <= 4096);
  assert(preview.totalBytes > 0);
} });
const traceContext = { ...createRootTraceContext({ sessionId: runtime.sessionId }), turnId: createTurnId("fixture-turn") };
await runtime.ensureSessionPersisted("isolated memory fixture", traceContext);
sample();
await executeNativeTurn.call(runtime as never, {
  text: "isolated memory fixture", inputId: "fixture-input", signal: new AbortController().signal,
  traceContext, userMessageId: createMessageId("fixture-user"), events: [],
});
sample();
assert.equal(progress, children * batches);
const heapGrowth = Math.max(...heapSamples) - heapSamples[0]!;
assert(heapGrowth < 32 * 1024 * 1024, `Retained child output grew by ${heapGrowth} bytes`);
console.log(JSON.stringify({ passed: true, progress, streamedBytes: children * batches * deltaBytes,
  heapSamples, heapGrowth }));
