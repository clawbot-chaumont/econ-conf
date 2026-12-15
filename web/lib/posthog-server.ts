import { PostHog } from "posthog-node";

const POSTHOG_PROJECT_TOKEN = "phc_wczZKdebw8PS6Zm5k7esorQsK7mduz3eXZWj7eJPccfe";
const POSTHOG_HOST = "https://eu.i.posthog.com";

/**
 * Capture a server-side exception. Uses a short-lived client (flushAt: 1,
 * flushInterval: 0) and waits for the request to be sent, since Workers can
 * terminate as soon as the response is returned.
 */
export async function captureServerException(
  error: unknown,
  options?: { distinctId?: string; properties?: Record<string, unknown> },
): Promise<void> {
  const posthog = new PostHog(POSTHOG_PROJECT_TOKEN, {
    host: POSTHOG_HOST,
    flushAt: 1,
    flushInterval: 0,
  });
  try {
    await posthog.captureExceptionImmediate(error, options);
  } finally {
    await posthog.shutdown().catch(() => undefined);
  }
}
