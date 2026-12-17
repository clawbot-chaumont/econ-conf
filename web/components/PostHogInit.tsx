"use client";

import { PostHogProvider } from "@posthog/react";
import posthog from "posthog-js";
import { type ReactNode, useEffect } from "react";

// Public project token (same as the previous inline snippet). Env override lets
// preview/local deployments point at a different PostHog project/host.
const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY ?? "phc_wczZKdebw8PS6Zm5k7esorQsK7mduz3eXZWj7eJPccfe";
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://econwip.eu";

const options = {
  api_host: POSTHOG_HOST,
  // Reverse-proxy host: links from PostHog's UI must point at the EU UI, not the proxy.
  ui_host: "https://eu.posthog.com",
  defaults: "2026-08-30",
  // Only identified users get person profiles (anonymous visits stay event-only).
  person_profiles: "identified_only",
  capture_exceptions: true,
  capture_pageview: "history_change",
  capture_pageleave: true,
} as const;

// Expose the client singleton for the existing captureClientException helper
// (only in the browser; never during SSR).
if (typeof window !== "undefined") {
  window.posthog = posthog;
}

/**
 * Initializes PostHog in the browser via @posthog/react. The provider calls
 * `posthog.init` inside an effect, so it runs once on initial client load and
 * never during server rendering. `capture_pageview: 'history_change'` captures
 * client-side route changes in the Next.js App Router.
 */
export function PostHogInit({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.posthog = posthog;
    }
  }, []);

  return (
    <PostHogProvider apiKey={POSTHOG_KEY} options={options}>
      {children}
    </PostHogProvider>
  );
}
