import { randomUUID } from "node:crypto";
import { mkdir, open, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { NativeTurnExecutor } from "@zcode/contracts";
import { detectImageMediaType, normalizeImageMediaType, parseImageDataUrl } from "@zcode/contracts";
import { VIDEO_INPUT_MAX_BYTES } from "@zcode/shared";

type ExecuteInput = Parameters<NativeTurnExecutor["execute"]>[0];
type InputItem = { kind: "native"; value: Record<string, unknown> }
  | { kind: "video"; payload: string; extension: string; mediaType: string; size: number };
const extensions: Record<string, string> = {
  "video/mp4": ".mp4", "video/x-m4v": ".m4v", "video/quicktime": ".mov",
  "video/webm": ".webm", "video/x-matroska": ".mkv", "video/x-msvideo": ".avi",
};
const base64ChunkCharacters = 64 * 1024; // 四的倍数，逐块解码避免额外分配整个视频。
const invalidVideo = () => Object.assign(new Error("Native Codex video attachment must contain valid matching video data of at most 30 MiB."), { code: "NATIVE_CODEX_VIDEO_INVALID" });
const pathKey = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

function videoInput(mediaType: string, dataUrl: string): InputItem {
  const mime = mediaType.toLowerCase();
  const extension = Object.hasOwn(extensions, mime) ? extensions[mime] : undefined;
  if (!extension || typeof dataUrl !== "string") throw invalidVideo();
  const header = `data:${mime};base64,`;
  if (dataUrl.slice(0, header.length).toLowerCase() !== header) throw invalidVideo();
  const payload = dataUrl.slice(header.length);
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  const size = payload.length / 4 * 3 - padding;
  if (!payload.length || payload.length % 4 !== 0 || size > VIDEO_INPUT_MAX_BYTES) throw invalidVideo();
  // Buffer.from 会容忍非法 base64；先验证有界原文，不能静默截断视频。
  for (let index = 0; index < payload.length - padding; index++) {
    const code = payload.charCodeAt(index);
    if (!(code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 43 || code === 47)) throw invalidVideo();
  }
  return { kind: "video", payload, extension, mediaType: mime, size };
}

/** 仅接纳 Core 已解析的内容，复制本轮标量；不读取 source 路径或创建文件。 */
export function admitNativeCodexInput(input: ExecuteInput): InputItem[] {
  const items: InputItem[] = [];
  const appendText = (text: string) => { if (text) items.push({ kind: "native", value: { type: "text", text, text_elements: [] } }); };
  appendText(input.text);
  for (const block of input.attachments ?? []) {
    if (block.type === "image") {
      // Web artifact 已由 Core 解析，不能把远端 URI 当作本地图片路径。
      const parsed = parseImageDataUrl(block.dataUrl);
      if (!parsed || parsed.mediaType !== normalizeImageMediaType(block.mediaType) || detectImageMediaType(parsed.data) !== parsed.mediaType) {
        throw new Error("Native Codex image attachment must contain valid image data matching its media type.");
      }
      items.push({ kind: "native", value: { type: "image", url: parsed.dataUrl, ...(block.detail ? { detail: block.detail } : {}) } });
    } else if (block.type === "video") items.push(videoInput(block.mediaType, block.dataUrl));
    else if (block.type === "text") appendText(block.text);
    else if (block.type === "resource_link") appendText(block.uri);
    else throw new Error(`Native Codex does not support ${block.type} attachments. Attach an image or a text file instead.`);
  }
  return items;
}

/** 在 session 锁内写原文件，保留已提交文件供原生线程续接；不传视频 base64 给模型。 */
export async function materializeNativeCodexInput(items: InputItem[], directory: string, signal: AbortSignal): Promise<Array<Record<string, unknown>>> {
  const created: string[] = [];
  const result: Array<Record<string, unknown>> = [];
  try {
    for (const item of items) {
      signal.throwIfAborted();
      if (item.kind === "native") { result.push(item.value); continue; }
      const attachments = join(directory, "attachments");
      await mkdir(attachments, { recursive: true, mode: 0o700 });
      if (pathKey(await realpath(attachments)) !== pathKey(attachments)) {
        throw Object.assign(new Error("Native Codex attachment directory must stay inside its session state."), { code: "NATIVE_CODEX_ATTACHMENT_PATH_INVALID" });
      }
      const path = join(attachments, `${randomUUID()}${item.extension}`);
      const file = await open(path, "wx", 0o600);
      created.push(path);
      try {
        for (let offset = 0; offset < item.payload.length; offset += base64ChunkCharacters) {
          signal.throwIfAborted();
          await file.writeFile(Buffer.from(item.payload.slice(offset, offset + base64ChunkCharacters), "base64"));
        }
        signal.throwIfAborted();
      } finally { await file.close(); }
      result.push({ type: "text", text_elements: [], text: [
        "Attached video file on the executing computer:",
        `Path: ${JSON.stringify(path)}`,
        `Media type: ${item.mediaType}; size: ${item.size} bytes.`,
        "This is an original local file, not inline video model input. Inspect it with available native tools and applicable permissions; do not claim to have viewed its contents without inspecting it.",
      ].join("\n") });
    }
    signal.throwIfAborted();
    return result;
  } catch (error) {
    const cleanup = await Promise.allSettled(created.map(path => rm(path, { force: true })));
    const failures = cleanup.flatMap(item => item.status === "rejected" ? [item.reason] : []);
    if (failures.length) throw new AggregateError([error, ...failures], "Native Codex attachment preparation and cleanup failed.");
    throw error;
  }
}
