import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Constant-time string equality for shared secrets.
 *
 * Both sides are SHA-256 hashed to a fixed length first so `timingSafeEqual`
 * never throws on a length mismatch and the comparison does not leak the
 * secret's length via timing.
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = createHash("sha256").update(a ?? "").digest();
  const right = createHash("sha256").update(b ?? "").digest();
  return timingSafeEqual(left, right);
}

/** Result of a bounded body read: either the text, or a `Response` to return early. */
export type CappedBody = { text: string; response?: undefined } | { text?: undefined; response: Response };

/**
 * Read a request body only if it is JSON and within `maxBytes`.
 *
 * Returns a `413`/`415` `Response` when the content type is wrong or the body
 * is too large, so a route handler can `const body = await readCappedBody(...);
 * if (body.response) return body.response;`. Validation of the payload itself
 * stays with the upstream Edge Function.
 */
export async function readCappedBody(
  request: Request,
  maxBytes: number,
): Promise<CappedBody> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return {
      response: new Response(JSON.stringify({ error: "expected application/json" }), {
        status: 415,
        headers: { "Content-Type": "application/json" },
      }),
    };
  }
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return {
      response: new Response(JSON.stringify({ error: "payload too large" }), {
        status: 413,
        headers: { "Content-Type": "application/json" },
      }),
    };
  }
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    return {
      response: new Response(JSON.stringify({ error: "payload too large" }), {
        status: 413,
        headers: { "Content-Type": "application/json" },
      }),
    };
  }
  return { text };
}
