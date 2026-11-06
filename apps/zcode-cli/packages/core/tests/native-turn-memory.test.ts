import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("native child observation memory", () => {
  it("retains bounded independent previews during a four-child 128 MiB output flood", async () => {
    // 必须在独立、低堆进程验证；单看字符串 length 无法发现 V8 substring 持有完整源文本。
    // 旧实现会在相同 384 MiB 限额内 OOM，不能让这个回归拖垮 Vitest 或工作中的共享 CLI。
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--import", import.meta.resolve("tsx"), "--max-old-space-size=384", "--expose-gc",
      fileURLToPath(new URL("./native-turn-memory.fixture.ts", import.meta.url)),
    ], { windowsHide: true, timeout: 60_000, maxBuffer: 128 * 1024 });
    const report = JSON.parse(stdout.trim());
    expect(report).toMatchObject({ passed: true, progress: 1024, streamedBytes: 128 * 1024 * 1024 });
    expect(report.heapGrowth).toBeLessThan(32 * 1024 * 1024);
  }, 65_000);
});
