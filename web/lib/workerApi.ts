import "server-only";
import { env } from "cloudflare:workers";

/**
 * Call the econ-conf-api Worker from server-side route handlers.
 * Prefers the Cloudflare Service Binding (`API`), falling back to a public
 * fetch outside Workers (tests/local Node).
 */
export async function fetchApi(url: string, init?: RequestInit): Promise<Response> {
  const binding = (env as unknown as { API?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> } }).API;
  if (binding) {
    return binding.fetch(new Request(url, init));
  }
  return fetch(url, init);
}
