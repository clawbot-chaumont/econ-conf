"use client";

import { usePostHog } from "@posthog/react";
import { useEffect, useId, useState } from "react";
import { POSTHOG_LOADED_EVENT } from "@/lib/posthog";

/**
 * On/off switch for audience measurement. The choice is stored by PostHog itself
 * (opt_out_capturing / opt_in_capturing), so it survives reloads and navigation.
 * The state is read only after PostHog has initialised.
 */
export function AudienceMeasurementSwitch() {
  const posthog = usePostHog();
  const [optedOut, setOptedOut] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const labelId = useId();
  const stateId = useId();
  const enabled = !optedOut;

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
    if (enabled) {
      posthog.opt_out_capturing();
      setAnnouncement("Audience measurement disabled on this browser.");
    } else {
      posthog.opt_in_capturing();
      setAnnouncement("Audience measurement enabled.");
    }
    setOptedOut(enabled);
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border border-stone-line bg-paper p-4">
      <div className="space-y-0.5">
        <p id={labelId} className="text-sm font-medium text-ink">
          Audience measurement
        </p>
        <p id={stateId} className="text-sm text-muted">
          {enabled ? "Enabled on this browser." : "Disabled on this browser."}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-labelledby={labelId}
        aria-describedby={stateId}
        onClick={toggle}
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
        <span aria-hidden className="w-10 text-left text-sm font-medium text-ink">
          {enabled ? "On" : "Off"}
        </span>
      </button>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}
