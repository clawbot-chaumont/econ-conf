"use client";

import { useId, useMemo, useState } from "react";
import Link from "next/link";
import { functionsHeaders, functionsUrl } from "@/lib/urls";
import type { NewsletterCadence, NewsletterPreferences } from "../../shared/newsletter";

type Context = Partial<NewsletterPreferences>;

const DEFAULT_QUICK_JELS: { code: string; name: string }[] = [
  { code: "E", name: "Macro & monetary" },
  { code: "G", name: "Finance" },
  { code: "J", name: "Labor" },
  { code: "F", name: "Trade" },
  { code: "I", name: "Health" },
  { code: "H", name: "Public" },
  { code: "Q", name: "Climate" },
  { code: "D", name: "Micro" },
];

type Status =
  | { kind: "idle" | "loading" }
  | { kind: "error"; message: string }
  | { kind: "sent"; email: string; manageToken: string | null; prefs: NewsletterPreferences };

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

/**
 * Reusable contextual newsletter capture.
 *
 * Step 1: one email field + contextual CTA + trust microcopy.
 * Step 2: inline confirmation plus optional JEL/cadence quick-toggles that PATCH
 * the subscriber's preferences with the manage token returned by subscribe.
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
  quickJels = DEFAULT_QUICK_JELS,
  selectableJels = false,
  personalizeOnSuccess = false,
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
  /** JEL quick-toggle pills for the progressive step (and optionally pre-submit). */
  quickJels?: { code: string; name: string }[];
  /** When true, show JEL pills before submit (homepage Frontier Digest). */
  selectableJels?: boolean;
  /** Minimal success state: just the confirmation and a link to the builder with the email prefilled. */
  personalizeOnSuccess?: boolean;
}) {
  const initial = useMemo(() => initialPrefs(context ?? {}), [context]);
  const [email, setEmail] = useState("");
  const [selectedJels, setSelectedJels] = useState<string[]>(selectableJels ? [] : initial.jel_codes.filter((c) => c.length === 1));
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);

  const prefsForSubmit = (): NewsletterPreferences => {
    const prefs: NewsletterPreferences = {
      ...initial,
      jel_codes: selectableJels ? selectedJels : initial.jel_codes,
    };
    // Email-only signups are the general Frontier Digest (all economics).
    const hasSelection =
      prefs.jel_codes.length > 0 ||
      prefs.conference_slugs.length > 0 ||
      prefs.institution_slugs.length > 0 ||
      prefs.author_queries.length > 0 ||
      prefs.keywords.length > 0;
    return hasSelection ? prefs : { ...prefs, jel_codes: ["ALL"] };
  };

  function togglePreSubmitJel(code: string) {
    setSelectedJels((current) => (current.includes(code) ? current.filter((c) => c !== code) : [...current, code]));
  }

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
        manage_token?: string;
        preferences?: NewsletterPreferences;
      };
      setStatus({
        kind: "sent",
        email: clean,
        manageToken: data.manage_token ?? null,
        prefs: data.preferences ?? prefsForSubmit(),
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setStatus({ kind: "error", message: errorMessageFor(code) });
    }
  }

  async function patchPrefs(patch: Partial<NewsletterPreferences>) {
    if (status.kind !== "sent") return;
    if (!status.manageToken) {
      // No token available: keep the local selection, the builder link can edit later.
      setStatus({ ...status, prefs: { ...status.prefs, ...patch } });
      return;
    }
    const previous = status.prefs;
    setStatus({ ...status, prefs: { ...previous, ...patch } });
    setSaving(true);
    setSaveNote(null);
    try {
      const response = await fetch(functionsUrl("alerts-preferences"), {
        method: "PATCH",
        headers: functionsHeaders(),
        body: JSON.stringify({ token: status.manageToken, ...patch }),
      });
      if (!response.ok) throw new Error("patch failed");
      const data = (await response.json().catch(() => null)) as NewsletterPreferences | null;
      if (data) setStatus({ ...status, prefs: { ...previous, ...patch, ...data } });
      setSaveNote("Saved");
    } catch {
      setStatus({ ...status, prefs: previous });
      setSaveNote("Could not save — try again.");
    } finally {
      setSaving(false);
    }
  }

  function toggleQuickJel(code: string) {
    if (status.kind !== "sent") return;
    const current = status.prefs.jel_codes.filter((c) => c !== "ALL");
    const next = current.includes(code) ? current.filter((c) => c !== code) : [...current, code];
    void patchPrefs({ jel_codes: next });
  }

  function setCadence(cadence: NewsletterCadence) {
    if (status.kind !== "sent" || status.prefs.cadence === cadence) return;
    void patchPrefs({ cadence });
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
              {personalizeOnSuccess ? (
                <div className="mt-3">
                  <Link prefetch={false}
                    href={`/newsletter/?email=${encodeURIComponent(status.email)}`}
                    className="inline-flex items-center rounded-[4px] bg-navy px-3.5 py-2 text-sm font-medium text-white transition hover:bg-accent-strong"
                  >
                    Personalise my newsletter
                  </Link>
                </div>
              ) : (
                <>
                  <p className="mt-2 text-xs text-muted">Also add a field or change your cadence:</p>
                  <div className="mt-2 flex flex-wrap justify-center gap-1.5" role="group" aria-label="Quick JEL fields">
                    {quickJels.map((option) => {
                      const active = status.prefs.jel_codes.includes(option.code);
                      return (
                        <button
                          key={option.code}
                          type="button"
                          aria-pressed={active}
                          disabled={saving}
                          onClick={() => toggleQuickJel(option.code)}
                          title={option.name}
                          className={`inline-flex items-baseline gap-1 rounded-full border px-2.5 py-1 text-[11px] transition disabled:opacity-60 ${
                            active
                              ? "border-accent bg-accent-soft text-navy"
                              : "border-stone-line bg-paper text-muted hover:border-accent"
                          }`}
                        >
                          <span className="font-mono font-semibold">{option.code}</span>
                          <span className="max-w-[9rem] truncate">{option.name}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-2 flex flex-wrap justify-center gap-1.5" role="group" aria-label="Digest cadence">
                    {(["weekly", "monthly"] as const).map((value) => {
                      const active = status.prefs.cadence === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={active}
                          disabled={saving}
                          onClick={() => setCadence(value)}
                          className={`rounded-full border px-2.5 py-1 text-[11px] transition disabled:opacity-60 ${
                            active
                              ? "border-navy bg-navy text-white"
                              : "border-stone-line bg-paper text-muted hover:border-navy"
                          }`}
                        >
                          {value === "weekly" ? "Weekly" : "Monthly"}
                        </button>
                      );
                    })}
                    {saveNote ? <span className="self-center text-[11px] text-muted">{saveNote}</span> : null}
                  </div>
                  <p className="mt-2 text-[11px] text-muted">
                    <Link prefetch={false} href="/newsletter/" className="text-navy hover:underline">
                      Build a custom newsletter →
                    </Link>
                  </p>
                </>
              )}
            </div>
          ) : (
            <form onSubmit={submit} noValidate>
              {selectableJels ? (
                <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Quick select JEL fields">
                  {quickJels.map((option) => {
                    const active = selectedJels.includes(option.code);
                    return (
                      <button
                        key={option.code}
                        type="button"
                        aria-pressed={active}
                        title={option.name}
                        onClick={() => togglePreSubmitJel(option.code)}
                        className={`inline-flex items-baseline gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${
                          active
                            ? "border-accent bg-accent-soft text-navy"
                            : "border-stone-line bg-paper text-muted hover:border-accent"
                        }`}
                      >
                        <span className="font-mono font-semibold">{option.code}</span>
                        <span className="max-w-[8rem] truncate">{option.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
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
