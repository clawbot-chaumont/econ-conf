"use client";

import { PostHogProvider } from "@posthog/react";
import posthog from "posthog-js";
import { type ReactNode, useEffect } from "react";
import { POSTHOG_LOADED_EVENT } from "@/lib/posthog";

// Public project token (same as the previous inline snippet). Env override lets
// preview/local deployments point at a different PostHog project/host.
const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY ?? "phc_wczZKdebw8PS6Zm5k7esorQsK7mduz3eXZWj7eJPccfe";
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://eu.i.posthog.com";

// All PostHog modules stay enabled (autocapture, replay, flags, /decide, surveys,
// exceptions, pageleave...). Settings that do not change which requests are sent
// are kept privacy-first: no person profiles (no identify() call exists in the
// app), one measurement cookie of 7 days at most, never shared across subdomains.
// `ip` is intentionally absent: the option is deprecated and has no effect; IP
// data is discarded by the PostHog project setting "Discard IP data".
const options = {
  api_host: POSTHOG_HOST,
  // Links from PostHog's UI point at the EU UI.
  ui_host: "https://eu.posthog.com",
  defaults: "2026-08-30",
  capture_pageview: "history_change",
  person_profiles: "never",
  // A single measurement cookie, 7 days at most, never shared across subdomains.
  persistence: "cookie",
  cookie_expiration: 7,
  cross_subdomain_cookie: false,
  // Lets the opt-out control read the consent state once the SDK is initialised.
  loaded: () => window.dispatchEvent(new Event(POSTHOG_LOADED_EVENT)),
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
