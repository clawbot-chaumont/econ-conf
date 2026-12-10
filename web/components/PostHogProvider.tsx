"use client";

import { useEffect, useState } from "react";
import type { PostHogProvider as PostHogProviderComponent } from "@posthog/react";
import type posthogClient from "posthog-js";
import { TrackedPageViews } from "@/components/PostHogPageView";

/**
 * Client-side PostHog provider: analytics, web analytics and session replay.
 *
 * `posthog-js`, the React provider and `lib/posthog` are type-only imports here
 * and loaded with `import()` once the browser is idle, so the analytics bundle
 * is a separate chunk rather than part of the frame's render-blocking scripts.
 * `idle` waits for the main thread to be free; `timeout` starts the load anyway
 * if it never goes idle.
 */
export function PostHogProvider({ children }: { children: React.ReactNode }) {
  const [analytics, setAnalytics] = useState<{
    Provider: typeof PostHogProviderComponent;
    client: typeof posthogClient;
  } | null>(null);

  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;
    let cancelled = false;
    const load = () => {
      Promise.all([
        import("@posthog/react"),
        import("@/lib/posthog"),
      ]).then(([reactMod, libMod]) => {
        if (cancelled) return;
        libMod.initPostHog();
        setAnalytics({ Provider: reactMod.PostHogProvider, client: libMod.default });
      });
    };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(load, { timeout: 2500 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(handle);
      };
    }
    const timer = window.setTimeout(load, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  if (!analytics) return <>{children}</>;

  const { Provider, client } = analytics;
  return (
    <Provider client={client}>
      <TrackedPageViews />
      {children}
    </Provider>
  );
}
