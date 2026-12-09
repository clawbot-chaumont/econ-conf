"use client";

import { useId, useState } from "react";

export type ScoreExplanation = {
  title: string;
  method: string;
  scale: string;
  context: string;
  caveat: string;
};

const EXPLANATIONS = {
  institutional: {
    title: "Institutional openness",
    method:
      "One minus the Herfindahl–Hirschman index of institutional shares: HHI = Σ shareᵢ² over ROR-matched institutions; openness = 1 − HHI.",
    scale: "0 = one institution holds the whole programme · 1 = every institution holds an equal share.",
    context: "Shown for this edition with a thin calibrated bar; the tooltip label reports the largest single share.",
    caveat: "Only papers with a matched (ROR) institution count, so unmatched affiliations lower the denominator slightly.",
  },
  geographic: {
    title: "Geographic openness",
    method:
      "One minus the HHI of country shares: HHI = Σ share_c² over the countries of ROR-matched institutions; openness = 1 − HHI.",
    scale: "0 = a single country dominates · 1 = the programme is spread evenly across countries.",
    context: "The note reports the combined share of the three largest countries.",
    caveat: "Institution country comes from ROR; multinational affiliations are attributed to the institution's registered country.",
  },
  diversity: {
    title: "Topic diversity",
    method:
      "One minus the HHI of JEL level-2 shares across classified papers: HHI = Σ share_f² over sub-fields; diversity = 1 − HHI.",
    scale: "0 = all classified papers in one sub-field · 1 = papers spread evenly across sub-fields.",
    context: "The note reports the largest sub-field and its share of classified papers.",
    caveat: "Computed only over papers that carry a JEL code; unclassified papers are excluded.",
  },
} as const satisfies Record<string, ScoreExplanation>;

export type ScoreKind = keyof typeof EXPLANATIONS;

export function scoreExplanation(kind: ScoreKind): ScoreExplanation {
  return EXPLANATIONS[kind];
}

/**
 * Renders a score label with an explanatory popover. The popover opens on
 * mouse hover and on keyboard focus (the trigger is a real button), never
 * obscuring the score it describes.
 */
export function ScoreInfo({
  kind,
  label,
  children,
}: {
  kind: ScoreKind;
  label: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const explanation = EXPLANATIONS[kind];
  const id = useId();

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(event) => event.preventDefault()}
        className="inline-flex items-baseline gap-1 border-b border-dotted border-muted/60 pb-px text-left"
      >
        {children}
        <span aria-hidden className="text-[9px] text-muted">
          ⓘ
        </span>
      </button>
      {open ? (
        <span
          role="tooltip"
          id={id}
          className="absolute bottom-full left-0 z-50 mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-stone-line bg-paper p-3 text-left shadow-lg"
        >
          <span className="block font-serif text-sm text-ink">{explanation.title}</span>
          <span className="mt-1.5 block text-[11px] leading-relaxed text-muted">{explanation.method}</span>
          <span className="mt-1.5 block text-[11px] leading-relaxed text-muted">{explanation.scale}</span>
          <span className="mt-1.5 block text-[11px] leading-relaxed text-muted">{explanation.context}</span>
          <span className="mt-1.5 block border-t border-stone-line pt-1.5 text-[10px] leading-snug text-muted/80">
            {explanation.caveat}
          </span>
          <span className="sr-only">{label}</span>
        </span>
      ) : null}
    </span>
  );
}
