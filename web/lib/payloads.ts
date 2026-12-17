import "server-only";
import { env } from "cloudflare:workers";
import { searchFold, trigramSimilarity } from "../../shared/d1/functions/shared";

/**
 * Option B static payload store (env.ASSETS). Versioned by PUBLISH_ID baked
 * into the Worker build/env; immutable long-TTL assets. Swappable later for
 * KV/R2 behind the same helpers.
 */
const PUBLISH_ID = String((env as Record<string, unknown>).PAYLOAD_PUBLISH_ID ?? "v3");

type AssetEntry = { value: unknown; at: number };
const assetCache = new Map<string, Promise<AssetEntry | null>>();
const MAX_ASSET_CACHE = 160;

function assetBinding(): { fetch(req: Request): Promise<Response> } | null {
  const b = (env as Record<string, unknown>).ASSETS as { fetch?: (req: Request) => Promise<Response> } | undefined;
  return b && typeof b.fetch === "function" ? (b as { fetch(req: Request): Promise<Response> }) : null;
}

function cachePath(path: string, value: unknown): Promise<AssetEntry | null> {
  const p = Promise.resolve({ value, at: Date.now() });
  assetCache.set(path, p);
  if (assetCache.size > MAX_ASSET_CACHE) {
    const first = assetCache.keys().next().value;
    if (first !== undefined) assetCache.delete(first);
  }
  return p;
}

/** Fetch and memoise a JSON asset under /payloads/<publish>/... (null = 404). */
export async function assetJson<T = unknown>(relPath: string): Promise<T | null> {
  const rel = relPath.replace(/^\/+/, "");
  const cached = assetCache.get(rel);
  if (cached) return (await cached)?.value as T | null;
  const binding = assetBinding();
  if (!binding) return null;
  const promise = (async (): Promise<AssetEntry | null> => {
    try {
      const assetPath = `payloads/${PUBLISH_ID}/${rel}.gz`;
      let res = await binding.fetch(new Request(`https://assets.local/${assetPath}`, { method: "GET" }));
      const dev = Boolean((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV);
      if (!res.ok && dev) {
        // Vite's local ASSETS emulation only allows the dev-server host.
        res = await binding.fetch(new Request(`http://localhost:3001/${assetPath}`, { method: "GET" }));
      }
      if (!res.ok) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      let text: string;
      if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        const DS = (globalThis as unknown as { DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream;
        if (!DS) return null;
        const ds = new DS("gzip");
        const stream = new Response(buf).body!.pipeThrough(ds);
        text = await new Response(stream).text();
      } else {
        text = new TextDecoder().decode(buf);
      }
      const value = JSON.parse(text);
      return { value, at: Date.now() };
    } catch {
      return null;
    }
  })();
  assetCache.set(rel, promise);
  if (assetCache.size > MAX_ASSET_CACHE) {
    const first = assetCache.keys().next().value;
    if (first !== undefined) assetCache.delete(first);
  }
  const out = await promise;
  if (out === null) assetCache.delete(rel);
  return out?.value as T | null;
}

export function payloadPublishId(): string {
  return PUBLISH_ID;
}

// ---- stable RPC payload keys ------------------------------------------------
function normalizeValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null) return null;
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

export function canonicalArgs(args: Record<string, unknown> | null | undefined): string {
  const obj = args ?? {};
  return JSON.stringify(normalizeValue(obj));
}

function fnv1a(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function payloadKey(args: Record<string, unknown> | null | undefined): { key: string; bucket: string } {
  const canon = canonicalArgs(args);
  const h = fnv1a(canon);
  return { key: h.toString(16).padStart(8, "0"), bucket: String(h % 32).padStart(2, "0") };
}

function safeRpcName(name: string): string {
  return name.replace(/[^a-z0-9_]/gi, "_");
}

/** Look up a precomputed RPC response in rpc/<name>/<bucket>.json. */
export async function rpcPayload<T = unknown>(
  name: string,
  args?: Record<string, unknown> | null,
): Promise<{ hit: boolean; data: T | null }> {
  const { key, bucket } = payloadKey(args);
  const file = `rpc/${safeRpcName(name)}/${bucket}.json`;
  const bucketObj = await assetJson<Record<string, T>>(file);
  if (!bucketObj || typeof bucketObj !== "object") return { hit: false, data: null };
  if (Object.prototype.hasOwnProperty.call(bucketObj, key)) {
    return { hit: true, data: bucketObj[key] as T };
  }
  return { hit: false, data: null };
}

// ---- static suggestion shards ----------------------------------------------
type CompactEntity = [string, string, string, string, string, string[], number];

export type EntityRow = {
  entity_type: "conference" | "institution" | "jel" | "author";
  entity_id: string;
  label: string;
  sublabel: string;
  search_text: string;
  aliases: string[];
  weight: number;
};

function foldText(input: string): string {
  return searchFold(input);
}

function firstTokenPrefix(q: string): { two?: string; one?: string; tokens: string[] } {
  const folded = foldText(q);
  const tokens = folded.match(/[a-z0-9]+/g) ?? [];
  const t = tokens.find((x) => x.length >= 2) ?? tokens[0];
  if (!t) return { tokens };
  return {
    tokens,
    two: t.length >= 2 ? t.slice(0, 2) : undefined,
    one: t.slice(0, 1),
  };
}

async function loadSuggestionCandidates(q: string): Promise<EntityRow[]> {
  const { two, one, tokens } = firstTokenPrefix(q);
  const files: string[] = [];
  if (two) files.push(`suggest/2/${two}.json`);
  else if (one) files.push(`suggest/1/${one}.json`);
  // For multi-word queries also pull shards for the next meaningful token.
  const second = tokens.filter((t) => t.length >= 2)[1];
  if (second) files.push(`suggest/2/${second.slice(0, 2)}.json`);

  const seen = new Set<string>();
  const out: EntityRow[] = [];
  for (const f of files) {
    const arr = await assetJson<CompactEntity[]>(f);
    if (!Array.isArray(arr)) continue;
    for (const row of arr) {
      if (!Array.isArray(row) || row.length < 7) continue;
      const key = `${row[0]}|${row[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        entity_type: row[0] as EntityRow["entity_type"],
        entity_id: row[1],
        label: row[2],
        sublabel: row[3],
        search_text: row[4],
        aliases: Array.isArray(row[5]) ? row[5] : [],
        weight: Number(row[6] ?? 1),
      });
    }
    if (out.length > 2500) break;
  }
  return out;
}

export async function staticSearchEntities(
  args: Record<string, unknown> = {},
): Promise<EntityRow[] | null> {
  const term = String(args.p_q ?? "").trim();
  const limit = Math.max(1, Math.min(100, Math.trunc(Number(args.p_limit ?? 20)) || 20));
  if (!term) return [];
  const lterm = foldText(term);
  const candidates = await loadSuggestionCandidates(term);
  if (!candidates.length) {
    // Distinguish "no payload store" (null → caller may fall back) from a real
    // miss (empty array). If the shard file exists but has no candidates we
    // return [].
    const { two, one } = firstTokenPrefix(term);
    const f = two ? `suggest/2/${two}.json` : one ? `suggest/1/${one}.json` : null;
    if (!f) return [];
    const arr = await assetJson<CompactEntity[]>(f);
    return arr ? [] : null;
  }
  const scored = candidates
    .map((e) => {
      const label = e.label.toLowerCase();
      const text = e.search_text || label;
      let score = trigramSimilarity(text, lterm);
      if (label.startsWith(lterm)) score += 0.5;
      else if (label.includes(lterm)) score += 0.15;
      for (const a of e.aliases) {
        const al = foldText(a);
        if (al === lterm) score = Math.max(score + 0.45, 1);
        else if (al.startsWith(lterm)) score += 0.35;
        else if (al.includes(lterm)) score += 0.15;
      }
      return { e, score };
    })
    .filter((x) => x.score > 0 || x.e.search_text.includes(lterm) || x.e.label.toLowerCase().includes(lterm))
    .sort((a, b) => b.score - a.score || b.e.weight - a.e.weight || a.e.label.localeCompare(b.e.label))
    .slice(0, limit);
  return scored.map(({ e, score }) => ({
    entity_type: e.entity_type,
    entity_id: e.entity_id,
    label: e.label,
    sublabel: e.sublabel,
    score,
    aliases: [],
  })) as unknown as EntityRow[];
}

// ---- static tables & author buckets ---------------------------------------
export async function getTable<T = unknown>(name: string): Promise<T | null> {
  return assetJson<T>(`tables/${name}.json`);
}

function authorBucket(slug: string): number {
  let h = 2166136261;
  const bytes = new TextEncoder().encode(slug);
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 512;
}

export type AuthorPayloadEntry = {
  slug: string;
  raw: string;
  appearances: Record<string, unknown>[];
};

export async function getAuthorPayloadBySlug(slug: string): Promise<AuthorPayloadEntry | null> {
  const bucket = String(authorBucket(slug)).padStart(3, "0");
  const map = await assetJson<Record<string, AuthorPayloadEntry>>(`authors/${bucket}.json`);
  if (!map || typeof map !== "object") return null;
  return map[slug] ?? null;
}

export async function staticSearchInstitutions(
  args: Record<string, unknown> = {},
): Promise<EntityRow[] | null> {
  const term = String(args.p_q ?? "").trim();
  const limit = Math.max(1, Math.min(100, Math.trunc(Number(args.p_limit ?? 20)) || 20));
  if (!term) return [];
  const lterm = foldText(term);
  const candidates = (await loadSuggestionCandidates(term)).filter((e) => e.entity_type === "institution");
  if (!candidates.length) {
    const { two, one } = firstTokenPrefix(term);
    const f = two ? `suggest/2/${two}.json` : one ? `suggest/1/${one}.json` : null;
    if (!f) return [];
    const arr = await assetJson<CompactEntity[]>(f);
    return arr ? [] : null;
  }
  const matched = candidates.filter(
    (e) => e.search_text.includes(lterm) || e.label.toLowerCase().includes(lterm) || e.aliases.some((a) => foldText(a).includes(lterm)),
  );
  matched.sort((a, b) => {
    const sa = a.search_text.startsWith(lterm) || a.aliases.some((x) => foldText(x).startsWith(lterm)) ? 0 : 1;
    const sb = b.search_text.startsWith(lterm) || b.aliases.some((x) => foldText(x).startsWith(lterm)) ? 0 : 1;
    return sa - sb || b.weight - a.weight || a.label.localeCompare(b.label);
  });
  return matched.slice(0, limit).map((e) => ({
    entity_id: e.entity_id,
    label: e.label,
    sublabel: e.sublabel,
    aliases: e.aliases,
  })) as unknown as EntityRow[];
}
