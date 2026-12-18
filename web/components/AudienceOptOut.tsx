"use client";

import { usePostHog } from "@posthog/react";
import { useEffect, useId, useState } from "react";
import { AUDIENCE_CHANGED_EVENT, POSTHOG_LOADED_EVENT } from "@/lib/posthog";

/**
 * Audience-measurement state, shared by every control on the site. The choice is
 * stored by PostHog itself (opt_out_capturing / opt_in_capturing), so it survives
 * reloads and navigation. It is read only after PostHog has initialised.
 */
function useAudienceMeasurement() {
  const posthog = usePostHog();
  const [optedOut, setOptedOut] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const sync = () => setOptedOut(posthog.has_opted_out_capturing());
    // Keep every control in sync with the shared choice.
    window.addEventListener(AUDIENCE_CHANGED_EVENT, sync);
    if (posthog.__loaded) {
      sync();
    } else {
      window.addEventListener(POSTHOG_LOADED_EVENT, sync);
    }
    return () => {
      window.removeEventListener(AUDIENCE_CHANGED_EVENT, sync);
      window.removeEventListener(POSTHOG_LOADED_EVENT, sync);
    };
  }, [posthog]);

  const setMeasurement = (enabled: boolean) => {
    if (enabled) {
      posthog.opt_in_capturing();
      setAnnouncement("Mesure d'audience activée.");
    } else {
      posthog.opt_out_capturing();
      setAnnouncement("Mesure d'audience désactivée sur ce navigateur.");
    }
    setOptedOut(!enabled);
    window.dispatchEvent(new Event(AUDIENCE_CHANGED_EVENT));
  };

  return { optedOut, announcement, setMeasurement };
}

/** Footer control: a plain button whose label states the current state. */
export function AudienceOptOut() {
  const { optedOut, announcement, setMeasurement } = useAudienceMeasurement();

  return (
    <>
      <button
        type="button"
        onClick={() => setMeasurement(optedOut)}
        className="text-left hover:text-navy"
      >
        {optedOut ? "Mesure d'audience désactivée. Réactiver" : "Désactiver la mesure d'audience"}
      </button>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </>
  );
}

/** On/off switch for the legal notice: “Mesure d’audience”, on = measurement active. */
export function AudienceSwitch() {
  const { optedOut, announcement, setMeasurement } = useAudienceMeasurement();
  const labelId = useId();
  const stateId = useId();
  const enabled = !optedOut;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border border-stone-line bg-paper p-4">
      <div className="space-y-0.5">
        <p id={labelId} className="text-sm font-medium text-ink">
          Mesure d’audience
        </p>
        <p id={stateId} className="text-sm text-muted">
          {enabled ? "Activée sur ce navigateur." : "Désactivée sur ce navigateur."}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-labelledby={labelId}
        aria-describedby={stateId}
        onClick={() => setMeasurement(!enabled)}
        className="inline-flex shrink-0 items-center gap-3 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-navy"
      >
        <span
          aria-hidden
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            enabled ? "bg-navy" : "bg-stone-300"
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
              enabled ? "translate-x-5" : "translate-x-0.5"
            }`}
          />
        </span>
        <span aria-hidden className="w-24 text-left text-sm font-medium text-ink">
          {enabled ? "Activée" : "Désactivée"}
        </span>
      </button>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}
