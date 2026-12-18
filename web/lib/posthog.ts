type PostHogBrowserClient = {
  captureException?: (error: unknown, properties?: Record<string, unknown>) => void;
};

declare global {
  interface Window {
    posthog?: PostHogBrowserClient;
  }
}

/**
 * Report a handled exception to PostHog from a client error boundary.
 * The snippet in app/layout.tsx installs `window.posthog` (or its stub) in
 * <head>, so calls here are queued and sent once the SDK loads.
 */
export function captureClientException(error: unknown, properties?: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  window.posthog?.captureException?.(error, properties);
}

/** Window event dispatched once posthog-js has loaded (see PostHogInit `loaded`). */
export const POSTHOG_LOADED_EVENT = "econwip:posthog-loaded";

/** Window event dispatched after the audience-measurement choice changes, so every control stays in sync. */
export const AUDIENCE_CHANGED_EVENT = "econwip:audience-changed";
