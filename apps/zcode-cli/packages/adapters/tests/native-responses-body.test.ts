import { gunzipSync, gzipSync, zstdCompressSync } from "node:zlib";
import { Jimp } from "jimp";
import { describe, expect, it } from "vitest";
import { compressResponsesUpload, decodeResponsesBody, optimizeResponsesBody } from "../src/native-codex/responses-body.js";

describe("Responses body optimization", () => {
  const imagePrefix = "data:image/png;base64,";
  const text = "x".repeat(14 * 1024 * 1024 - 450_000);

  it("preserves small requests and leaves oversized text-only JSON byte-identical", async () => {
    const small = Buffer.from('{"input":[{"type":"message","content":"hello"}]}');
    const large = Buffer.from(JSON.stringify({ input: [{ type: "message", content: text.repeat(2) }] }));
    expect(await optimizeResponsesBody(small)).toBe(small);
    expect(await optimizeResponsesBody(large)).toBe(large);
  });

  it("only changes the transmitted image, preserving messages and tool results", async () => {
    const image = new Jimp({ width: 640, height: 640 });
    let seed = 7;
    for (let i = 0; i < image.bitmap.data.length; i += 4) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      image.bitmap.data.writeUInt32BE(((seed >>> 0) | 0xff) >>> 0, i);
    }
    const url = imagePrefix + (await image.getBuffer("image/png")).toString("base64");
    const external = { type: "input_image", image_url: "https://example.invalid/original.png" };
    const payload = {
      previous_response_id: "resp_valid",
      input: [
        { type: "message", content: [{ type: "input_text", text }, external] },
        { type: "custom_tool_call_output", call_id: "call_once", output: [{ type: "input_image", image_url: url }] },
      ],
    };
    const body = Buffer.from(JSON.stringify(payload));
    const sent = await optimizeResponsesBody(body);
    const parsed = JSON.parse(sent.toString());
    expect(sent.length).toBeLessThanOrEqual(14 * 1024 * 1024);
    expect(parsed.previous_response_id).toBe(payload.previous_response_id);
    expect(parsed.input[0]).toEqual(payload.input[0]);
    expect(parsed.input[1].call_id).toBe("call_once");
    expect(parsed.input[1].output[0].image_url).toMatch(/^data:image\//);
    expect(parsed.input[1].output[0].image_url.length).toBeLessThan(url.length);
    expect(JSON.parse(body.toString())).toEqual(payload);
  }, 15_000);

  it("decodes Codex's HTTP content encodings without changing passthrough bodies", async () => {
    const body = Buffer.from('{"input":["keep"]}');
    expect(await decodeResponsesBody(body, undefined)).toBe(body);
    expect(await decodeResponsesBody(gzipSync(body), "gzip")).toEqual(body);
    expect(await decodeResponsesBody(zstdCompressSync(body), "zstd")).toEqual(body);
    expect(await decodeResponsesBody(body, "unsupported")).toBeUndefined();
  });

  it("compresses large JSON losslessly and preserves existing encodings", async () => {
    const body = Buffer.from(JSON.stringify({
      input: [{ type: "message", content: [{ type: "input_image", image_url: imagePrefix + "abcd".repeat(75_000) }] }],
    }));
    const compressed = await compressResponsesUpload(body, undefined, "Application/JSON; charset=UTF-8");
    expect(compressed.length).toBeLessThan(body.length);
    expect(gunzipSync(compressed)).toEqual(body);
    expect(await compressResponsesUpload(body, "zstd", "application/json")).toBe(body);
    expect(await compressResponsesUpload(body, undefined, "application/octet-stream")).toBe(body);
    const small = body.subarray(0, 128);
    expect(await compressResponsesUpload(small, undefined, "application/json")).toBe(small);
  });
});
