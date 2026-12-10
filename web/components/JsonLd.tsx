/**
 * Serialise a structured-data graph into a `<script type="application/ld+json">`.
 *
 * Two safety rules:
 *  - `<` is escaped as `\u003c` so a stray `</script>` inside any string (a paper
 *    title, an institution name) cannot break out of the script element.
 *  - `undefined` / `NaN` survive JSON.stringify as `null`; callers must pass only
 *    real values (never invent data), and we strip null/undefined object members
 *    so the emitted schema stays clean and passes validators.
 */

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
function prune(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(prune).filter((item) => item !== null && item !== undefined);
  }
  if (value && typeof value === "object") {
    const out: { [key: string]: JsonValue } = {};
    for (const [key, inner] of Object.entries(value)) {
      if (inner === null || inner === undefined) continue;
      const pruned = prune(inner as JsonValue);
      if (pruned === null) continue;
      if (Array.isArray(pruned) && pruned.length === 0) continue;
      out[key] = pruned;
    }
    return out;
  }
  return value;
}

export function jsonLdString(data: unknown): string {
  return JSON.stringify(prune(data as JsonValue)).replace(/</g, "\\u003c");
}

/** Server-rendered JSON-LD block. Pass a single node or an `@graph` object. */
export function JsonLd({ data }: { data: unknown }) {
  return (
    <script
      type="application/ld+json"
      // Content is our own structured data, serialised above with `<` escaping.
      dangerouslySetInnerHTML={{ __html: jsonLdString(data) }}
    />
  );
}

/** Wrap node objects in a single `@graph` document with a stable context. */
export function graph(nodes: unknown[]): unknown {
  return { "@context": "https://schema.org", "@graph": nodes };
}
