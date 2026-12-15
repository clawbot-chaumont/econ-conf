/**
 * Static ASSETS payloads + Worker Cache API replace the KV data cache.
 * Keeping this local wrapper (pass-through) avoids any KV writes; the payload
 * layer already memoises JSON assets per isolate and HTTP responses are cached
 * with caches.default in the Worker entry.
 */
export function unstable_cache<T extends (...args: any[]) => Promise<any>>(
  fn: T,
  _keys?: readonly string[],
  _options?: unknown,
): T {
  return fn;
}
