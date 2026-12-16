"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { functionsHeaders, functionsUrl } from "@/lib/urls";
import type { InstitutionOption } from "@/lib/types";

type Status = { kind: "idle" | "loading" | "ok" | "error"; message?: string };
type PickedInstitution = { id: string; name: string };

const NO_IDS: string[] = [];
const NO_LETTERS: { code: string; name: string }[] = [];

/** Normalise any JEL-like input to distinct single uppercase letters A–Z. */
function normalizeLetters(values: string[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const letter = value.trim().toUpperCase().slice(0, 1);
    if (/^[A-Z]$/.test(letter)) seen.add(letter);
  }
  return [...seen];
}

const CANCEL = { kind: "idle" as const };

type ManageSnapshot = {
  email_masked: string;
  verified: boolean;
  unsubscribed: boolean;
  jel_letters: string[];
  institutions: PickedInstitution[];
};

export function AlertSignup({
  id,
  emailId,
  defaultJelLetters = NO_IDS,
  defaultInstitutionIds = NO_IDS,
  defaultInstitutionNames,
  jelLetters = NO_LETTERS,
  compact = false,
  strip = false,
  showHeading = true,
  sourcePage,
  manageToken,
  compactLabel,
  onDone,
}: {
  id?: string;
  /** Optional id applied to the email input (so callers can focus it). */
  emailId?: string;
  /** Pre-selected Level-1 JEL letters (e.g. ["G"]). */
  defaultJelLetters?: string[];
  /** Pre-selected institution ids (e.g. from an institution page). */
  defaultInstitutionIds?: string[];
  /** Display names for the pre-selected institutions, parallel to the ids. */
  defaultInstitutionNames?: PickedInstitution[];
  /** The 20 Level-1 letters with names, rendered as a pill grid. */
  jelLetters?: { code: string; name: string }[];
  compact?: boolean;
  /** Render as a single horizontal row (email + submit) for inline capture. */
  strip?: boolean;
  showHeading?: boolean;
  /** Path recorded with the signup for attribution (defaults to location). */
  sourcePage?: string;
  /** When set, the component runs in preference-management mode for this token. */
  manageToken?: string;
  /** Optional label shown in strip mode describing the pre-selection. */
  compactLabel?: string;
  /** Called after a successful signup (inline widgets use it to show a link). */
  onDone?: () => void;
}) {
  const initialLetters = useMemo(() => normalizeLetters(defaultJelLetters).slice(0, 1), [defaultJelLetters]);
  const initialInstitutions = useMemo<PickedInstitution[]>(() => {
    const names = new Map((defaultInstitutionNames ?? []).map((item) => [item.id, item.name]));
    return defaultInstitutionIds.slice(0, 1).map((id) => ({ id, name: names.get(id) ?? id }));
  }, [defaultInstitutionIds, defaultInstitutionNames]);

  const [email, setEmail] = useState("");
  const [letters, setLetters] = useState<string[]>(initialLetters);
  const [picked, setPicked] = useState<PickedInstitution[]>(initialInstitutions);
  const [status, setStatus] = useState<Status>(CANCEL);
  const [done, setDone] = useState(false);

  // Institution search picker.
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<InstitutionOption[]>([]);
  const [searching, setSearching] = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeq = useRef(0);
  const searchAbort = useRef<AbortController | null>(null);

  // Manage mode: load the current snapshot on mount.
  const [snapshot, setSnapshot] = useState<ManageSnapshot | null>(null);
  const [loadedManage, setLoadedManage] = useState(false);

  useEffect(() => {
    setLetters(initialLetters);
    setPicked(initialInstitutions);
  }, [initialLetters, initialInstitutions]);

  // Cancel any pending debounce timer and in-flight suggestion request on
  // unmount so neither fires a state update on an unmounted component.
  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      searchAbort.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!manageToken || loadedManage) return;
    setStatus({ kind: "loading", message: "Loading your preferences…" });
    fetch(`${functionsUrl("alerts-preferences")}?token=${encodeURIComponent(manageToken)}`, {
      headers: functionsHeaders(),
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load preferences.");
        const data = (await response.json()) as ManageSnapshot;
        setSnapshot(data);
        setLetters(normalizeLetters(data.jel_letters).slice(0, 1));
        setPicked((data.institutions ?? []).slice(0, 1));
        setStatus(CANCEL);
      })
      .catch((error: unknown) =>
        setStatus({ kind: "error", message: error instanceof Error ? error.message : "Load failed." }),
      )
      .finally(() => setLoadedManage(true));
  }, [manageToken, loadedManage]);

  function toggleLetter(code: string) {
    // Single JEL field allowed: selecting a new letter replaces the current one;
    // tapping the active letter clears it.
    setLetters((current) => (current.includes(code) ? [] : [code]));
  }

  function addInstitution(option: InstitutionOption) {
    // Single institution allowed: selecting a new one replaces the current one.
    setPicked([{ id: option.id, name: option.name }]);
    setQuery("");
    setResults([]);
  }

  function removeInstitution(id: string) {
    setPicked((current) => current.filter((item) => item.id !== id));
  }

  function runSearch(value: string) {
    setQuery(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchAbort.current?.abort();
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const seq = ++searchSeq.current;
    searchTimer.current = setTimeout(() => {
      const controller = new AbortController();
      searchAbort.current = controller;
      fetch(`/api/suggest/?mode=institution&q=${encodeURIComponent(trimmed)}&limit=8`, {
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : { suggestions: [] }))
        .then((raw) => {
          const data = raw as { suggestions?: { id: string; label: string }[] };
          // Drop a stale response whose query has since been superseded.
          if (seq !== searchSeq.current) return;
          setResults((data.suggestions ?? []).map((row) => ({ id: row.id, name: row.label })));
        })
        .catch(() => {
          if (seq === searchSeq.current) setResults([]);
        })
        .finally(() => {
          if (seq === searchSeq.current) setSearching(false);
        });
    }, 220);
  }

  const letterByName = useMemo(
    () => new Map(jelLetters.map((item) => [item.code, item.name])),
    [jelLetters],
  );

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const website = String(form.get("website") ?? "");
    const jelLettersPayload = normalizeLetters(letters);
    const institutionIds = picked.map((item) => item.id);

    if (manageToken) {
      setStatus({ kind: "loading", message: "Saving…" });
      try {
        const response = await fetch(functionsUrl("alerts-preferences"), {
          method: "PATCH",
          headers: functionsHeaders(),
          body: JSON.stringify({
          token: manageToken,
          jel_letters: jelLettersPayload,
          institution_ids: institutionIds,
          jel_codes: jelLettersPayload.length || institutionIds.length ? jelLettersPayload : ["ALL"],
          institution_slugs: institutionIds,
        }),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Request failed (${response.status})`);
        }
        setStatus({ kind: "ok", message: "Preferences saved." });
      } catch (error) {
        setStatus({ kind: "error", message: error instanceof Error ? error.message : "Something went wrong." });
      }
      return;
    }

    if (!email.trim()) {
      setStatus({ kind: "error", message: "Enter an email address." });
      return;
    }
    setStatus({ kind: "loading", message: "Sending confirmation…" });
    try {
      const response = await fetch(functionsUrl("subscribe-alert"), {
        method: "POST",
        headers: functionsHeaders(),
        body: JSON.stringify({
          email: email.trim(),
          jel_letters: jelLettersPayload,
          institution_ids: institutionIds,
          jel_codes: jelLettersPayload.length || institutionIds.length ? jelLettersPayload : ["ALL"],
          institution_slugs: institutionIds,
          source_page: sourcePage ?? (typeof window !== "undefined" ? window.location.pathname : null),
          website,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        const message = body.error === "no_selection"
          ? "Could not save your preferences. Please try again."
          : body.error ?? `Request failed (${response.status})`;
        throw new Error(message);
      }
      setDone(true);
      setStatus({ kind: "ok", message: "Check your inbox and click the confirmation link." });
      onDone?.();
    } catch (error) {
      setStatus({ kind: "error", message: error instanceof Error ? error.message : "Something went wrong." });
    }
  }

  async function unsubscribe() {
    if (!manageToken) return;
    setStatus({ kind: "loading", message: "Unsubscribing…" });
    try {
      const response = await fetch(functionsUrl("alerts-preferences"), {
        method: "PATCH",
        headers: functionsHeaders(),
        body: JSON.stringify({ token: manageToken, unsubscribe: true }),
      });
      if (!response.ok) throw new Error("Could not unsubscribe.");
      setStatus({ kind: "ok", message: "You have been unsubscribed." });
      setSnapshot((current) => (current ? { ...current, unsubscribed: true } : current));
    } catch (error) {
      setStatus({ kind: "error", message: error instanceof Error ? error.message : "Something went wrong." });
    }
  }

  const selectableLetters = jelLetters.length
    ? jelLetters
    : Array.from({ length: 26 }, (_, i) => ({ code: String.fromCharCode(65 + i), name: "" }));

  const letterPills = (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="JEL fields">
      {selectableLetters.map((option) => {
        const active = letters.includes(option.code);
        return (
          <button
            key={option.code}
            type="button"
            aria-pressed={active}
            title={letterByName.get(option.code) ?? option.code}
            onClick={() => toggleLetter(option.code)}
            className={`inline-flex items-baseline gap-1 rounded-full border px-2 py-1 text-[11px] transition ${
              active
                ? "border-accent bg-accent-soft text-navy"
                : "border-stone-line bg-paper text-muted hover:border-accent"
            }`}
          >
            <span className="font-mono font-semibold">{option.code}</span>
            {option.name ? <span className="max-w-[10rem] truncate">{option.name}</span> : null}
          </button>
        );
      })}
    </div>
  );

  const institutionPicker = (
    <div className="text-xs text-muted">
      <span>Institution</span>
      {picked.length ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {picked.map((item) => (
            <span
              key={item.id}
              className="inline-flex items-center gap-1 rounded-full border border-teal/30 bg-teal-soft py-0.5 pl-2 pr-1 text-teal"
            >
              <span className="text-[11px]">{item.name}</span>
              <button
                type="button"
                onClick={() => removeInstitution(item.id)}
                aria-label={`Remove ${item.name}`}
                className="text-teal/70 hover:text-terracotta"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : (
        <div className="relative mt-1.5">
          <input
            type="text"
            value={query}
            onChange={(event) => runSearch(event.target.value)}
            placeholder="Search one institution (e.g. LSE, MIT)…"
            aria-label="Search institutions"
            className="w-full rounded border border-stone-line bg-paper px-2.5 py-2 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-accent"
          />
          {results.length ? (
            <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded border border-stone-line bg-paper py-1 shadow-lg">
              {results.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    onClick={() => addInstitution(option)}
                    className="block w-full px-3 py-1.5 text-left text-sm text-ink hover:bg-shelf"
                  >
                    {option.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : searching ? (
            <p className="mt-1 text-[11px] text-muted">Searching…</p>
          ) : null}
        </div>
      )}
    </div>
  );

  const honeypot = <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />;

  const customizeLink =
    done && !manageToken ? (
      <p className="text-xs text-teal">
        Want to change your institution or JEL field?{" "}
        <Link prefetch={false} href="/alerts" className="text-navy underline">
          Manage your alerts →
        </Link>
      </p>
    ) : null;

  const manageBanner =
    manageToken && snapshot ? (
      <div className="rounded-lg border border-stone-line bg-shelf px-3 py-2 text-xs text-muted">
        Managing alerts for <span className="font-medium text-ink">{snapshot.email_masked}</span>
        {snapshot.verified ? " (confirmed)" : " (pending confirmation)"}.
      </div>
    ) : null;

  if (strip) {
    return (
      <form
        id={id}
        onSubmit={submit}
        className="flex flex-col gap-3 rounded-lg border border-stone-line bg-shelf px-4 py-3 lg:flex-row lg:items-center lg:justify-between lg:gap-4"
      >
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">
            Get email alerts
            {compactLabel ? (
              <span className="ml-1.5 rounded-full bg-terracotta-soft px-2 py-0.5 text-[11px] font-normal text-terracotta">
                {compactLabel}
              </span>
            ) : null}
          </p>
          <p className="text-xs text-muted">Double opt-in, one-click unsubscribe.</p>
          {status.message ? (
            <p
              role="status"
              aria-live={status.kind === "error" ? "assertive" : "polite"}
              className={`mt-1 text-xs ${status.kind === "error" ? "text-terracotta" : "text-teal"}`}
            >
              {status.message}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            id={emailId}
            type="email"
            aria-label="Email address"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@university.edu"
            className="w-full rounded-lg border border-stone-line bg-paper px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-accent sm:w-56"
          />
          <button
            disabled={status.kind === "loading"}
            className="whitespace-nowrap rounded-lg bg-navy px-4 py-2 text-sm font-medium text-white hover:bg-accent-strong disabled:opacity-60"
          >
            {status.kind === "loading" ? "…" : "Get alerts"}
          </button>
        </div>
        {customizeLink}
        {honeypot}
      </form>
    );
  }

  return (
    <form
      id={id}
      onSubmit={submit}
      className={`rounded-lg border border-stone-line bg-paper ${compact ? "p-3" : "p-5"}`}
    >
      {showHeading ? (
        <>
          <p className="font-serif text-base text-ink">
            {manageToken ? "Your alert preferences" : "See where your peers are presenting, and what they’re working on."}
          </p>
          <p className="mt-1 text-sm text-muted">
            Follow your peers' research at your institution and in your JEL field. We’ll send you a digest of their latest conference appearances along with relevant CFP deadlines. Double opt-in, one-click unsubscribe.
          </p>
        </>
      ) : null}

      {manageBanner}

      <div className="mt-3 grid gap-3">
        {!manageToken ? (
          <input
            type="email"
            aria-label="Email address"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@university.edu"
            className="rounded border border-stone-line bg-paper px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-accent"
          />
        ) : null}

        {institutionPicker}

        <div className="text-xs text-muted">
          <div className="flex items-center justify-between gap-2">
            <span>JEL field</span>
            {letters.length ? <span className="metric text-[11px]">{letters[0]} selected</span> : null}
          </div>
          <div className="mt-1.5">{letterPills}</div>
        </div>

        <button
          disabled={status.kind === "loading"}
          className="rounded bg-navy px-4 py-2 text-sm font-medium text-white hover:bg-accent-strong disabled:opacity-60"
        >
          {status.kind === "loading" ? "…" : manageToken ? "Save preferences" : "Get alerts"}
        </button>

        {manageToken ? (
          <button
            type="button"
            onClick={unsubscribe}
            className="justify-self-start text-xs text-muted underline-offset-2 hover:text-terracotta hover:underline"
          >
            Unsubscribe from all alerts
          </button>
        ) : null}
      </div>

      {customizeLink}

      {status.message ? (
        <p
          role="status"
          aria-live={status.kind === "error" ? "assertive" : "polite"}
          className={`mt-2 text-xs ${status.kind === "error" ? "text-terracotta" : "text-teal"}`}
        >
          {status.message}
        </p>
      ) : null}

      {honeypot}
    </form>
  );
}
