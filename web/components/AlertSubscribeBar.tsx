"use client";

import { useState } from "react";
import Link from "next/link";
import posthog from "posthog-js";
import { functionsHeaders, functionsUrl } from "@/lib/urls";

type Status = { kind: "idle" | "loading" | "error" } | { kind: "sent"; email: string };

/**
 * Editorial email-alert capture used on institution and JEL topic pages.
 *
 * One hairline container (4px corners, warm "shelf" tint) with a mono amber
 * eyebrow, serif title, a muted benefit line, and an input-group form
 * (email + dark-navy submit) that swaps to an in-place confirmation after
 * submit. Follows DESIGN.md tokens: stone-line hairlines, terracotta kicker,
 * navy action — no nested boxes or pill badges.
 */
export function AlertSubscribeBar({
  variant,
  label,
  institutionId,
  jelLetter,
  sourcePage,
}: {
  variant: "institution" | "topic";
  /** Institution name or JEL label ("G · …") shown in the title. */
  label: string;
  institutionId?: string;
  jelLetter?: string;
  sourcePage: string;
}) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const isInstitution = variant === "institution";
  const eyebrow = isInstitution ? "EMAIL ALERTS" : "DEADLINE & PAPER ALERTS";
  const title = `Follow ${label}`;
  const subtitle = isInstitution
    ? `14-day reminders before CFP deadlines for conferences where ${label} researchers present.`
    : `14-day reminders before open ${jelLetter ?? ""} CFP deadlines and newly indexed papers.`.replace(/\s+/g, " ").trim();

  function invalidEmail(value: string): boolean {
    return !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const website = String(form.get("website") ?? "");
    const clean = email.trim();

    if (!clean) {
      setStatus({ kind: "error" });
      return;
    }
    if (invalidEmail(clean)) {
      setStatus({ kind: "error" });
      return;
    }

    setStatus({ kind: "loading" });
    try {
      const response = await fetch(functionsUrl("subscribe-alert"), {
        method: "POST",
        headers: functionsHeaders(),
        body: JSON.stringify({
          email: clean,
          jel_letters: !isInstitution && jelLetter ? [jelLetter] : [],
          institution_ids: isInstitution && institutionId ? [institutionId] : [],
          source_page: sourcePage,
          website,
        }),
      });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      posthog.capture("alert_signup_submitted", {
        variant,
        jels: !isInstitution && jelLetter ? 1 : 0,
        institutions: isInstitution && institutionId ? 1 : 0,
      });
      setStatus({ kind: "sent", email: clean });
    } catch {
      posthog.capture("alert_signup_failed", { variant });
      setStatus({ kind: "error" });
    }
  }

  const errorMessage = status.kind === "error" ? "Use a valid email address and try again." : null;

  return (
    <section
      aria-labelledby={`alert-${variant}`}
      className="rounded-[4px] border border-stone-line bg-shelf px-5 py-5 sm:px-6"
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
        <div className="min-w-0 lg:max-w-md">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-terracotta">{eyebrow}</p>
          <h2 id={`alert-${variant}`} className="mt-1 font-serif text-lg leading-snug text-ink">
            {title}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">{subtitle}</p>
        </div>

        <div className="lg:w-[22rem] lg:shrink-0">
          {status.kind === "sent" ? (
            <div className="text-sm text-ink" aria-live="polite">
              <p>
                Check <span className="font-medium">{status.email}</span> to confirm your alert.
              </p>
              <Link
                href="/alerts"
                className="mt-1 inline-block text-xs text-navy hover:underline"
              >
                Add more institutions or JEL fields →
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} noValidate>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="email"
                  name="email"
                  aria-label="Email address"
                  aria-invalid={status.kind === "error"}
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (status.kind !== "idle") setStatus({ kind: "idle" });
                  }}
                  placeholder="you@university.edu"
                  autoComplete="email"
                  className="w-full min-w-0 rounded-[4px] border border-stone-line bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-navy sm:rounded-r-none"
                />
                <button
                  type="submit"
                  disabled={status.kind === "loading"}
                  className="whitespace-nowrap rounded-[4px] bg-navy px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-strong disabled:opacity-60 sm:rounded-l-none"
                >
                  {status.kind === "loading" ? "Sending…" : "Notify me"}
                </button>
              </div>
              {errorMessage ? (
                <p role="alert" className="mt-1.5 text-[11px] text-terracotta">
                  {errorMessage}
                </p>
              ) : null}
              <p className="mt-2 text-[11px] leading-relaxed text-muted">
                Double opt-in · 1-click unsubscribe ·{" "}
                <Link href="/alerts" className="text-navy hover:underline">
                  Combine JELs &amp; institutions →
                </Link>
              </p>
              <input
                name="website"
                tabIndex={-1}
                autoComplete="off"
                className="hidden"
                aria-hidden="true"
              />
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
