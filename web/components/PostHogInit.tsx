"use client";

import { PostHogProvider } from "@posthog/react";
import posthog from "posthog-js";
import { type ReactNode, useEffect } from "react";
import { POSTHOG_LOADED_EVENT } from "@/lib/posthog";

// Public project token (same as the previous inline snippet). Env override lets
// preview/local deployments point at a different PostHog project/host.
const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY ?? "phc_wczZKdebw8PS6Zm5k7esorQsK7mduz3eXZWj7eJPccfe";
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://eu.i.posthog.com";

// Audience measurement runs without a consent banner under the CNIL exemption
// (statistics limited to page views). The configuration below must stay that
// narrow: page views only, no person profiles, no replay, heatmaps, flags,
// surveys or other modules, and a cookie that lives 7 days at most.
// `ip` is intentionally absent: the option is deprecated and has no effect; IP
// data is discarded by the PostHog project setting "Discard IP data".
const options = {
  api_host: POSTHOG_HOST,
  // Links from PostHog's UI point at the EU UI.
  ui_host: "https://eu.posthog.com",
  defaults: "2026-08-30",
  // Page views only.
  capture_pageview: "history_change",
  autocapture: false,
  capture_pageleave: false,
  capture_exceptions: false,
  capture_dead_clicks: false,
  capture_performance: false,
  capture_heatmaps: false,
  disable_scroll_properties: true,
  // No person profiles, anywhere (no identify() call exists in the app).
  person_profiles: "never",
  // No session replay.
  disable_session_recording: true,
  // No feature flags, surveys, product tours, experiments or toolbar metrics.
  advanced_disable_decide: true,
  advanced_disable_feature_flags: true,
  advanced_disable_feature_flags_on_first_load: true,
  advanced_disable_toolbar_metrics: true,
  disable_surveys: true,
  disable_product_tours: true,
  disable_web_experiments: true,
  disable_external_dependency_loading: true,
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
