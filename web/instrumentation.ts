import { captureServerException } from "./lib/posthog-server";

type RequestInfo = Readonly<{
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
}>;

type RequestErrorContext = Readonly<{
  routerKind: "Pages Router" | "App Router";
  routePath: string;
  routeType: "render" | "route" | "action" | "proxy";
  renderSource?: "react-server-components" | "react-server-components-payload" | "server-rendering";
  revalidateReason: "on-demand" | "stale" | undefined;
}>;

function headerValue(request: RequestInfo, name: string): string | undefined {
  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Next.js/vinext calls this for unhandled errors in Server Components, Route
 * Handlers and Server Actions. Report them to PostHog Error Tracking with the
 * browser distinct/session IDs when present.
 */
export async function onRequestError(
  error: unknown,
  request: RequestInfo,
  context: RequestErrorContext,
): Promise<void> {
  try {
    const distinctId = headerValue(request, "x-posthog-distinct-id");
    const sessionId = headerValue(request, "x-posthog-session-id");
    await captureServerException(error, {
      distinctId: distinctId || undefined,
      properties: {
        $session_id: sessionId || undefined,
        $current_url: request.path,
        request_method: request.method,
        request_path: request.path,
        route_path: context.routePath,
        route_type: context.routeType,
        router_kind: context.routerKind,
      },
    });
  } catch {
    // Error reporting must never mask the original request error.
  }
}
