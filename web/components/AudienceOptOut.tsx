"use client";

import { usePostHog } from "@posthog/react";
import { useEffect, useState } from "react";
import { POSTHOG_LOADED_EVENT } from "@/lib/posthog";

/**
 * Opt-out for audience measurement. No banner and no modal: a plain button in
 * the footer. The choice is stored by PostHog itself (opt_out_capturing), so it
 * survives reloads and navigation. The label reflects the real state, which is
 * read only after PostHog has initialised.
 */
export function AudienceOptOut() {
  const posthog = usePostHog();
  const [optedOut, setOptedOut] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const sync = () => setOptedOut(posthog.has_opted_out_capturing());
    if (posthog.__loaded) {
      sync();
      return;
    }
    window.addEventListener(POSTHOG_LOADED_EVENT, sync);
    return () => window.removeEventListener(POSTHOG_LOADED_EVENT, sync);
  }, [posthog]);

  const toggle = () => {
    if (optedOut) {
      posthog.opt_in_capturing();
      setOptedOut(false);
      setAnnouncement("Mesure d'audience réactivée.");
    } else {
      posthog.opt_out_capturing();
      setOptedOut(true);
      setAnnouncement("Mesure d'audience désactivée sur ce navigateur.");
    }
  };

  return (
    <>
      <button type="button" onClick={toggle} className="text-left hover:text-navy">
        {optedOut ? "Mesure d'audience désactivée. Réactiver" : "Désactiver la mesure d'audience"}
      </button>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </>
  );
}
