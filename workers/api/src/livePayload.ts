/**
 * Read precomputed RPC payloads directly from the live website
 * (`https://econwip.eu/payloads/<publish>/rpc/...`) so share cards use the
 * exact same data as the pages the website renders.
 *
 * The payload layout and key hash mirror `web/lib/payloads.ts` and
 * `scripts/phase2/generate_rpc_payloads.ts`; keep them in sync.
 */

function normalizeValue(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map(normalizeValue);
  if (typeof v === "object") {
    const obj = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      if (obj[key] === undefined) continue;
      out[key] = normalizeValue(obj[key]);
    }
    return out;
  }
  return v;
}

function fnv1a(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function payloadKey(args: Record<string, unknown>): { key: string; bucket: string } {
  const canon = JSON.stringify(normalizeValue(args));
  const h = fnv1a(canon);
  return { key: h.toString(16).padStart(8, "0"), bucket: String(h % 32).padStart(2, "0") };
}

async function decodeGzipOrText(buf: Uint8Array): Promise<string> {
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    const DS = (globalThis as unknown as {
      DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array>;
    }).DecompressionStream;
    if (!DS) throw new Error("DecompressionStream unavailable");
    const stream = new Response(buf as unknown as BodyInit).body!.pipeThrough(new DS("gzip"));
    return await new Response(stream).text();
  }
  return new TextDecoder().decode(buf);
}

export type LiveEnvironment = {
  PUBLIC_SITE_URL?: string;
  PAYLOAD_PUBLISH_ID?: string;
};

/**
 * Look up a precomputed RPC response in the live website's payload store.
 * `hit: false` means the payload store is unreachable or has no entry for these
 * args, so callers can fall back to another source.
 */
export async function liveSiteRpc<T = unknown>(
  env: LiveEnvironment,
  name: string,
  args: Record<string, unknown>,
): Promise<{ hit: boolean; data: T | null }> {
  const site = (env.PUBLIC_SITE_URL ?? "https://econwip.eu").replace(/\/+$/, "");
  const publish = env.PAYLOAD_PUBLISH_ID ?? "v3";
  const safeName = name.replace(/[^a-z0-9_]/gi, "_");
  const { key, bucket } = payloadKey(args);
  const url = `${site}/payloads/${publish}/rpc/${safeName}/${bucket}.json.gz`;
  try {
    const res = await fetch(url, { headers: { "User-Agent": "EconWIP-share-card/1.0 (+https://econwip.eu)" } });
    if (!res.ok) return { hit: false, data: null };
    const text = await decodeGzipOrText(new Uint8Array(await res.arrayBuffer()));
    const bucketObj = JSON.parse(text) as Record<string, T>;
    if (!bucketObj || typeof bucketObj !== "object" || !Object.prototype.hasOwnProperty.call(bucketObj, key)) {
      return { hit: false, data: null };
    }
    return { hit: true, data: bucketObj[key] as T };
  } catch {
    return { hit: false, data: null };
  }
}
