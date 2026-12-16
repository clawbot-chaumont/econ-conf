"use client";

import { useState } from "react";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";

/**
 * Deadlines-page inline capture bound to the selected JEL field. Selecting a
 * field updates the newsletter context without a page reload.
 */
export function DeadlinesNewsletterBox({
  jelOptions,
  initialJel = "",
}: {
  jelOptions: { code: string; name: string }[];
  initialJel?: string;
}) {
  const [selected, setSelected] = useState(initialJel && initialJel.length <= 2 ? initialJel.toUpperCase() : "ALL");
  const selectedOption = jelOptions.find((option) => option.code === selected);
  const label = selected === "ALL" ? "All Economics" : `${selected}${selectedOption?.name ? ` · ${selectedOption.name}` : ""}`;
  return (
    <div className="space-y-3 rounded-lg border border-stone-line bg-shelf px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="deadlines-newsletter-jel" className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          Follow deadlines in
        </label>
        <select
          id="deadlines-newsletter-jel"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
          className="rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-xs text-ink outline-none focus:border-navy"
        >
          <option value="ALL">All Economics</option>
          {jelOptions.map((option) => (
            <option key={option.code} value={option.code}>
              {option.code} · {option.name}
            </option>
          ))}
        </select>
      </div>
      <InlineNewsletterBox
        eyebrow="Deadline alerts"
        title={`Get open CFP deadlines in ${label}`}
        subtitle="New calls and 14-day submission reminders for the field you are browsing."
        buttonLabel="Notify me"
        contextLabel={label}
        context={{ jel_codes: [selected] }}
        sourcePage="/deadlines"
        quickJels={jelOptions.slice(0, 8)}
      />
    </div>
  );
}
