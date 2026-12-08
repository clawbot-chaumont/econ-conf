"use client";

import { useEffect, Suspense } from "react";
import { PostHogProvider as Provider } from "@posthog/react";
import posthog, { initPostHog } from "@/lib/posthog";
import { PostHogPageView } from "@/components/PostHogPageView";

/** Client-side PostHog provider: analytics, web analytics and session replay. */
export function PostHogProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    initPostHog();
  }, []);

  if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return <>{children}</>;

  return (
    <Provider client={posthog}>
      <Suspense fallback={null}>
        <PostHogPageView />
      </Suspense>
      {children}
    </Provider>
  );
}
