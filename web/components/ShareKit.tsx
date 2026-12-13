"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ConferenceWrapped } from "@/lib/types";

/** Describe the card for the preview img's alt text (accessibility only). */
function buildAltText(data: ConferenceWrapped): string {
  const { meta, summary } = data;
  const title = meta.title || `${meta.series} ${meta.year}`;
  if (summary.paper_count > 0) {
    return `Share card for ${title}: ${summary.paper_count} papers from ${summary.institution_count} institutions across ${summary.country_count} countries.`;
  }
  return `Share card for ${title}.`;
}

export function ShareKit({ data, cardUrl }: { data: ConferenceWrapped; cardUrl: string }) {
  const { meta } = data;
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const altText = buildAltText(data);
  const fileName = `${meta.series}-${meta.year}-econwip.png`;

  // Clear the "status" auto-reset timer on unmount so it never fires setState
  // on an unmounted component.
  useEffect(
    () => () => {
      if (statusTimer.current) clearTimeout(statusTimer.current);
    },
    [],
  );

  /** Download the PNG entirely in the browser: fetch the bytes, then save via a
   *  client-side object URL. No server round-trip for the download itself. */
  const downloadPng = useCallback(async () => {
    if (statusTimer.current) clearTimeout(statusTimer.current);
    setStatus("Preparing image…");
    try {
      const res = await fetch(cardUrl, { mode: "cors" });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(objectUrl);
      setStatus("Downloaded");
    } catch {
      setStatus("Image not ready — try again shortly");
    }
    statusTimer.current = setTimeout(() => setStatus(null), 2500);
  }, [cardUrl, fileName]);

  // Modal behaviour: Esc to close, focus the close button, lock scroll.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-sm border border-stone-line px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.1em] text-navy transition hover:border-navy hover:bg-shelf"
      >
        Share snapshot
        <span aria-hidden>↗</span>
      </button>

      {open ? (
        <div
          role="presentation"
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#16233a]/40 p-0 sm:items-center sm:p-6"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-kit-title"
            className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-xl border border-stone-line bg-paper shadow-xl sm:rounded-lg"
          >
            <div className="flex items-start justify-between gap-4 border-b border-stone-line px-5 py-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-terracotta">Share kit</p>
                <h2 id="share-kit-title" className="mt-0.5 font-serif text-lg leading-tight text-ink">
                  {meta.title}
                </h2>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close share kit"
                className="rounded-sm border border-stone-line px-2 py-1 font-mono text-xs text-muted transition hover:text-navy"
              >
                Close ✕
              </button>
            </div>

            <div className="space-y-4 px-5 py-4">
              {/* Card preview */}
              <div className="overflow-hidden rounded-md border border-stone-line bg-canvas-deep">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={cardUrl}
                  alt={altText}
                  width={1800}
                  height={1200}
                  className="block h-auto w-full"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={downloadPng}
                  disabled={status === "Preparing image…"}
                  className="inline-flex items-center gap-1.5 rounded-sm bg-navy px-3.5 py-2 text-sm font-medium text-white transition hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Download PNG
                </button>
                <span className="font-mono text-[11px] text-muted">{fileName}</span>
                <span role="status" aria-live="polite" className="text-xs text-terracotta">
                  {status}
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
