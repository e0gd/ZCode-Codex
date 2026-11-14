import { watch } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { admitNativeCodexInput, materializeNativeCodexInput } from "../src/native-codex/attachments.js";
import type { NativeTurnExecutor } from "@zcode/contracts";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "native-video-files-")); roots.push(root);
  return realpath(root);
}
const plan = (bytes: Buffer) => admitNativeCodexInput({ text: "", attachments: [{ type: "video", mediaType: "video/mp4", dataUrl: `data:video/mp4;base64,${bytes.toString("base64")}` }] } as Parameters<NativeTurnExecutor["execute"]>[0]);

describe("native video file storage", () => {
  it("preserves bytes across several decode/write chunks including final padding", async () => {
    const root = await directory(); const bytes = Buffer.alloc(180001);
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
    await materializeNativeCodexInput(plan(bytes), root, new AbortController().signal);
    const files = await readdir(join(root, "attachments"));
    expect(files).toHaveLength(1);
    expect(await readFile(join(root, "attachments", files[0]!))).toEqual(bytes);
  });

  it("removes the partial file when cancelled during preparation", async () => {
    const root = await directory(); const attachments = join(root, "attachments"); await mkdir(attachments);
    const controller = new AbortController();
    const observer = watch(attachments, () => controller.abort());
    try {
      await expect(materializeNativeCodexInput(plan(Buffer.alloc(2 * 1024 * 1024)), root, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
      expect(await readdir(attachments)).toEqual([]);
    } finally { observer.close(); }
  });

  it("refuses a redirected attachment directory without writing into its target", async () => {
    const root = await directory(); const outside = await directory();
    await symlink(outside, join(root, "attachments"), process.platform === "win32" ? "junction" : "dir");
    await expect(materializeNativeCodexInput(plan(Buffer.from("original video")), root, new AbortController().signal)).rejects.toMatchObject({ code: "NATIVE_CODEX_ATTACHMENT_PATH_INVALID" });
    expect(await readdir(outside)).toEqual([]);
  });
});
