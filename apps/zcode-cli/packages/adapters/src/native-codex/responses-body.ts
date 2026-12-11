import { promisify } from "node:util";
import { brotliDecompress, gzip, gunzip, inflate, zstdCompress, zstdDecompress } from "node:zlib";
import { prepareJimpImageForModel } from "../image/jimp-compression.js";

const mib = 1024 * 1024;
export const responsesWebSocketLimit = 32 * mib;
export const responsesHttpLimit = 64 * mib;
const imageOptimizationThreshold = 14 * mib;
const minimumImageUrlBudget = 256 * 1024;
const maximumImagePixels = 16_000_000;
const minimumGzipBodySize = 256 * 1024;
const inlineImage = /^data:(image\/(?:png|jpeg));base64,/u;
const gzipBody = promisify(gzip);
const decoders = {
  br: promisify(brotliDecompress),
  deflate: promisify(inflate),
  gzip: promisify(gunzip),
  zstd: typeof zstdDecompress === "function" ? promisify(zstdDecompress) : undefined,
};

export async function decodeResponsesBody(body: Buffer, encoding: string | undefined): Promise<Buffer | undefined> {
  if (!encoding || encoding === "identity") return body;
  if (!Object.hasOwn(decoders, encoding)) return undefined;
  return decoders[encoding as keyof typeof decoders]?.(body, { maxOutputLength: responsesHttpLimit });
}


export async function encodeResponsesBody(body: Buffer, encoding: string | undefined): Promise<Buffer> {
  if (encoding === "gzip") return gzipBody(body, { level: 3 });
  if (encoding === "zstd" && typeof zstdCompress === "function") return promisify(zstdCompress)(body);
  return body;
}

export async function compressResponsesUpload(
  body: Buffer,
  encoding: string | undefined,
  contentType: string | undefined,
): Promise<Buffer> {
  if (
    body.length < minimumGzipBodySize ||
    (encoding && encoding !== "identity") ||
    contentType?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json"
  ) return body;

  // 保留 JSON 和原图，避免长会话反复上传未经压缩的 Responses 请求体。
  const compressed = await gzipBody(body, { level: 3 }).catch(() => body);
  return compressed.length < body.length ? compressed : body;
}
type ImagePart = { image_url: string };

function collectImages(items: unknown): ImagePart[] {
  if (!Array.isArray(items)) return [];
  const images: ImagePart[] = [];
  for (const item of items) {
    const parts = item?.type === "message" ? item.content : item?.output;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (part?.type === "input_image" && typeof part.image_url === "string" &&
          part.image_url.length > minimumImageUrlBudget && inlineImage.test(part.image_url)) {
        images.push(part);
      }
    }
  }
  return images;
}

async function shrink(part: ImagePart, maximumUrlBytes: number): Promise<number> {
  const oldUrl = part.image_url;
  const prefix = inlineImage.exec(oldUrl);
  if (!prefix) return 0;
  const data = Buffer.from(oldUrl.slice(prefix[0].length), "base64");
  // Reject oversized PNG dimensions before invoking the decoder. JPEG decoding
  // is bounded by jpeg-js's resolution and memory limits.
  if (prefix[1] === "image/png" && (data.length < 24 || data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      data.toString("ascii", 12, 16) !== "IHDR" ||
      data.readUInt32BE(16) * data.readUInt32BE(20) > maximumImagePixels)) return 0;
  if (prefix[1] === "image/jpeg" && (data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff)) return 0;
  const maxBase64Bytes = maximumUrlBytes - 32;
  try {
    const result = await prepareJimpImageForModel({
      data, mediaType: prefix[1]!, maxDimension: 1600, maxBase64Bytes,
      maxRawBytes: Math.floor(maxBase64Bytes / 4) * 3,
    });
    const url = "data:" + result.mediaType + ";base64," + Buffer.from(result.data).toString("base64");
    if (url.length >= oldUrl.length) return 0;
    part.image_url = url;
    return oldUrl.length - url.length;
  } catch {
    // Unsupported, corrupt or unreadable images retain their original value.
    return 0;
  }
}

export async function optimizeResponsesBody(body: Buffer, frame?: object): Promise<Buffer> {
  if (body.length <= imageOptimizationThreshold) return body;
  let parsed: { input?: unknown };
  try { parsed = frame ?? JSON.parse(body.toString("utf8")); } catch { return body; }
  const images = collectImages(parsed?.input);
  let projectedBytes = body.length;
  // Input order keeps the newest screenshots at full quality when older images suffice.
  for (const image of images) {
    const excess = projectedBytes - imageOptimizationThreshold;
    if (excess <= 0) break;
    projectedBytes -= await shrink(image, Math.max(minimumImageUrlBudget, image.image_url.length - excess));
  }
  return projectedBytes < body.length ? Buffer.from(JSON.stringify(parsed)) : body;
}
