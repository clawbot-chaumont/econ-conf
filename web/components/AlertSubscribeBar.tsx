"use client";

import { useState } from "react";
import Link from "next/link";
import { functionsHeaders, functionsUrl } from "@/lib/urls";

type Status =
  | { kind: "idle" | "loading" }
  | { kind: "error"; message: string }
  | { kind: "sent"; email: string };

function errorMessageFor(code: string): string {
  if (code === "invalid_email") return "Use a valid email address and try again.";
  if (code === "rate_limited") return "Too many attempts — please try again in a minute.";
  if (code === "email_failed") return "We could not send the confirmation email. Please try again later.";
  if (code === "turnstile_failed") return "Verification failed. Please reload and try again.";
  if (code === "origin_not_allowed" || code === "subscription service unavailable") {
    return "The alert service is unavailable right now. Please try again shortly.";
  }
  return "Could not save your alert. Please try again.";
}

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
      setStatus({ kind: "error", message: "Enter an email address." });
      return;
    }
    if (invalidEmail(clean)) {
      setStatus({ kind: "error", message: "Use a valid email address and try again." });
      return;
    }

    setStatus({ kind: "loading" });
    try {
      const jelLetters = !isInstitution && jelLetter ? [jelLetter] : [];
      const institutionIds = isInstitution && institutionId ? [institutionId] : [];
      const response = await fetch(functionsUrl("subscribe-alert"), {
        method: "POST",
        headers: functionsHeaders(),
        body: JSON.stringify({
          email: clean,
          jel_letters: jelLetters,
          institution_ids: institutionIds,
          jel_codes: jelLetters.length ? jelLetters : institutionIds.length ? [] : ["ALL"],
          institution_slugs: institutionIds,
          source_page: sourcePage,
          website,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Request failed (${response.status})`);
      }
      setStatus({ kind: "sent", email: clean });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setStatus({ kind: "error", message: errorMessageFor(code) });
    }
  }

  const errorMessage = status.kind === "error" ? status.message : null;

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
              <Link prefetch={false}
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
                <Link prefetch={false} href="/alerts" className="text-navy hover:underline">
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
