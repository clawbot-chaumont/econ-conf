"use client";

import { useId, useMemo, useState } from "react";
import Link from "next/link";
import { functionsHeaders, functionsUrl } from "@/lib/urls";
import type { NewsletterPreferences } from "../../shared/newsletter";

type Context = Partial<NewsletterPreferences>;

type Status =
  | { kind: "idle" | "loading" }
  | { kind: "error"; message: string }
  | { kind: "sent"; email: string; prefs: NewsletterPreferences };

function errorMessageFor(code: string): string {
  if (code === "invalid_email") return "Use a valid email address and try again.";
  if (code === "rate_limited") return "Too many attempts — please try again in a minute.";
  if (code === "email_failed") return "We could not send the confirmation email. Please try again later.";
  if (code === "turnstile_failed") return "Verification failed. Please reload and try again.";
  if (code === "origin_not_allowed" || code === "subscription service unavailable") {
    return "The newsletter service is unavailable right now. Please try again shortly.";
  }
  return "Could not save your newsletter preferences. Please try again.";
}

function initialPrefs(context: Context): NewsletterPreferences {
  return {
    jel_codes: context.jel_codes ?? [],
    conference_slugs: context.conference_slugs ?? [],
    institution_slugs: context.institution_slugs ?? [],
    author_queries: context.author_queries ?? [],
    keywords: context.keywords ?? [],
    cadence: context.cadence ?? "weekly",
  };
}

function builderHref(email: string, prefs: NewsletterPreferences, contextLabel: string): string {
  const params = new URLSearchParams();
  if (email) params.set("email", email);
  for (const code of prefs.jel_codes) params.append("jel_codes", code);
  for (const slug of prefs.conference_slugs) params.append("conference_slugs", slug);
  for (const slug of prefs.institution_slugs) params.append("institution_slugs", slug);
  for (const query of prefs.author_queries) params.append("author_queries", query);
  for (const keyword of prefs.keywords) params.append("keywords", keyword);
  params.set("cadence", prefs.cadence);
  if (contextLabel) {
    if (prefs.conference_slugs.length) params.set("conference_label", contextLabel);
    if (prefs.institution_slugs.length) params.set("institution_label", contextLabel);
  }
  return `/newsletter/?${params.toString()}`;
}

/**
 * Reusable contextual newsletter capture.
 *
 * Step 1: one email field + contextual CTA + trust microcopy.
 * Step 2: inline confirmation plus a link to the newsletter builder with the
 * subscriber's email and contextual preferences prefilled.
 */
export function InlineNewsletterBox({
  contextLabel,
  title,
  subtitle,
  eyebrow = "Newsletter",
  buttonLabel = "Subscribe",
  sourcePage,
  context,
  prominent = false,
}: {
  /** Human label used in the confirmation message ("Stanford University", "EEA 2026"). */
  contextLabel: string;
  title: string;
  subtitle?: string;
  eyebrow?: string;
  buttonLabel?: string;
  sourcePage: string;
  context?: Context;
  /** Focal card above the fold (e.g. upcoming conference with no programme). */
  prominent?: boolean;
}) {
  const initial = useMemo(() => initialPrefs(context ?? {}), [context]);
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const prefsForSubmit = (): NewsletterPreferences => {
    const prefs: NewsletterPreferences = { ...initial };
    // Email-only signups are the general Frontier Digest (all economics).
    const hasSelection =
      prefs.jel_codes.length > 0 ||
      prefs.conference_slugs.length > 0 ||
      prefs.institution_slugs.length > 0 ||
      prefs.author_queries.length > 0 ||
      prefs.keywords.length > 0;
    return hasSelection ? prefs : { ...prefs, jel_codes: ["ALL"] };
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const website = String(form.get("website") ?? "");
    const clean = email.trim();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setStatus({ kind: "error", message: "Use a valid email address and try again." });
      return;
    }
    setStatus({ kind: "loading" });
    try {
      const prefs = prefsForSubmit();
      const response = await fetch(functionsUrl("subscribe-alert"), {
        method: "POST",
        headers: functionsHeaders(),
        body: JSON.stringify({
          email: clean,
          ...prefs,
          // Backwards-compatible fields for older deployed API Worker versions.
          jel_letters: prefs.jel_codes.filter((code) => /^[A-Z]$/.test(code)).slice(0, 1),
          institution_ids: prefs.institution_slugs.slice(0, 1),
          source_page: sourcePage,
          context_label: contextLabel,
          website,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Request failed (${response.status})`);
      }
      const data = (await response.json().catch(() => ({}))) as {
        preferences?: NewsletterPreferences;
      };
      setStatus({
        kind: "sent",
        email: clean,
        prefs: data.preferences ?? prefsForSubmit(),
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setStatus({ kind: "error", message: errorMessageFor(code) });
    }
  }

  const shell = prominent
    ? "rounded-lg border border-terracotta/50 bg-terracotta-soft/40 px-5 py-6 sm:px-7 sm:py-7"
    : "rounded-[4px] border border-stone-line bg-shelf px-5 py-5 sm:px-6";
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className={shell}>
      <div className={prominent ? "mx-auto max-w-3xl" : "flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between lg:gap-8"}>
        <div className={prominent ? "text-center" : "min-w-0 lg:max-w-lg"}>
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-terracotta">{eyebrow}</p>
          <h2 id={headingId} className={`mt-1 font-serif leading-snug text-ink ${prominent ? "text-2xl sm:text-3xl" : "text-lg"}`}>
            {title}
          </h2>
          {subtitle ? <p className="mt-1.5 text-sm leading-relaxed text-muted">{subtitle}</p> : null}
        </div>

        <div className={prominent ? "mt-5" : "lg:w-[24rem] lg:shrink-0"}>
          {status.kind === "sent" ? (
            <div aria-live="polite" className={prominent ? "mx-auto max-w-xl text-center" : ""}>
              <p className="text-sm text-ink">
                Check your inbox to confirm your subscription to <span className="font-medium">{contextLabel}</span>.
              </p>
              <div className="mt-3">
                <Link
                  prefetch={false}
                  href={builderHref(status.email, status.prefs, contextLabel)}
                  className="inline-flex items-center justify-center rounded-[4px] bg-navy px-5 py-2.5 text-sm font-medium text-white transition hover:bg-accent-strong"
                >
                  Build a custom newsletter →
                </Link>
              </div>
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
                  className={`box-border h-10 min-w-0 flex-1 rounded-[4px] border border-stone-line bg-paper px-3 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-navy ${
                    prominent ? "" : "sm:rounded-r-none"
                  }`}
                />
                <button
                  type="submit"
                  disabled={status.kind === "loading"}
                  className={`h-10 whitespace-nowrap rounded-[4px] bg-navy px-4 text-sm font-medium text-white transition hover:bg-accent-strong disabled:opacity-60 ${
                    prominent ? "" : "sm:rounded-l-none"
                  }`}
                >
                  {status.kind === "loading" ? "Sending…" : buttonLabel}
                </button>
              </div>
              {status.kind === "error" ? (
                <p role="alert" className="mt-1.5 text-[11px] text-terracotta">
                  {status.message}
                </p>
              ) : null}
              <p className="mt-2 text-[11px] leading-relaxed text-muted">
                Free · Unsubscribe in 1 click ·{" "}
                <Link prefetch={false} href="/newsletter/" className="text-navy hover:underline">
                  Newsletter builder →
                </Link>
              </p>
              <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
