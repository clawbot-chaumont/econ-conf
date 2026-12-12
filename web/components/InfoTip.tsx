import type { ReactNode } from "react";

/**
 * Small "?" affordance that opens a hover/focus explainer panel. Keyboard
 * accessible (the trigger is a button, so focus shows the same panel as hover).
 * Positioned above the trigger because the metric strip sits near the top of
 * the page; flips to the right on narrow screens where the strip is 2 columns.
 *
 * The panel is placed against the nearest positioned ancestor, so callers whose
 * trigger sits far from the cell edge (e.g. a label that did not wrap) should
 * wrap the trigger in a `relative` container that spans the cell — the panel
 * then stays inside the viewport regardless of where the icon lands.
 */
export function InfoTip({
  label,
  children,
  align = "left",
}: {
  label: string;
  children: ReactNode;
  align?: "left" | "right";
}) {
  return (
    <span className="group inline-block align-middle">
      <button
        type="button"
        aria-label={label}
        className="flex h-4 w-4 items-center justify-center rounded-full border border-stone-line bg-paper font-mono text-[9px] leading-none text-muted transition hover:border-navy hover:text-navy focus:border-navy focus:text-navy focus:outline-none"
      >
        i
      </button>
      <span
        role="tooltip"
        data-nosnippet
        className={`pointer-events-none invisible absolute bottom-full z-30 mb-2 w-64 max-w-[calc(100vw-2rem)] rounded-md border border-stone-line bg-paper p-3 text-left opacity-0 shadow-sm transition group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 ${
          align === "right" ? "right-0" : "left-0"
        }`}
      >
        {children}
      </span>
    </span>
  );
}
