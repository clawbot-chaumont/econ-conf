import posthog from "posthog-js";

let initialised = false;

/**
 * Initialises PostHog once on the client: product analytics, web analytics
 * (pageviews/pageleaves) and session replay. No-ops when the key is absent so
 * local/preview builds without analytics keep working.
 */
export function initPostHog() {
  if (typeof window === "undefined" || initialised) return;
  initialised = true;

  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return;

  const apiHost = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://eu.i.posthog.com";

  posthog.init(key, {
    api_host: apiHost,
    ui_host: "https://eu.posthog.com",
    defaults: "2026-08-30",
    person_profiles: "identified_only",
    capture_pageview: false,
    capture_pageleave: true,
    // Headless/QA browsers are normal traffic for this site.
    opt_out_useragent_filter: true,
  });
}

export default posthog;
