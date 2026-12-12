/**
 * Client analytics entry point for components. Kept in its own module (with NO
 * static `posthog-js` import) so importing `capture` never drags the heavy
 * posthog-js + rrweb chunk into a page's initial bundle. The real client lives in
 * `lib/posthog`, loaded on demand here and by PostHogProvider.
 */
export function capture(event: string, properties?: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;
  import("@/lib/posthog").then(({ default: ph }) => ph.capture(event, properties));
}
