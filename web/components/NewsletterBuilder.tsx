"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { functionsHeaders, functionsUrl } from "@/lib/urls";
import type { NewsletterCadence, NewsletterPreferences } from "../../shared/newsletter";
import { humanizeSlug } from "../../shared/newsletter";
import { NewsletterSamplePreview } from "@/components/NewsletterSamplePreview";

type Snapshot = NewsletterPreferences & {
  email_masked: string;
  verified: boolean;
  unsubscribed: boolean;
};

type Picked = { id: string; label: string; year?: number };
type Status = { kind: "idle" | "loading" | "ok" | "error"; message?: string };

const CANCELLED: Status = { kind: "idle" };

export function NewsletterBuilder({
  jelLetters,
  manageToken: initialToken,
  verified = false,
  initialEmail = "",
  initialPreferences,
  initialLabels,
  conferenceLabels,
  sourcePage = "/newsletter",
}: {
  jelLetters: { code: string; name: string }[];
  manageToken?: string;
  verified?: boolean;
  initialEmail?: string;
  initialPreferences?: NewsletterPreferences;
  initialLabels?: { conferences?: Record<string, string>; institutions?: Record<string, string> };
  /** series_id / edition_id → full conference name lookup from the corpus. */
  conferenceLabels?: Record<string, string>;
  sourcePage?: string;
}) {
  const labelForConference = (id: string) =>
    conferenceLabels?.[id] ??
    conferenceLabels?.[id.toLowerCase()] ??
    initialLabels?.conferences?.[id] ??
    humanizeSlug(id).replace(/\s+(19|20)\d{2}$/, "").trim();
  const [manageToken, setManageToken] = useState<string | undefined>(initialToken);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [email, setEmail] = useState(initialEmail);
  const [jelCodes, setJelCodes] = useState<string[]>(initialPreferences?.jel_codes ?? []);
  const [conferenceSlugs, setConferenceSlugs] = useState<Picked[]>(() =>
    (initialPreferences?.conference_slugs ?? []).map((id) => ({
      id,
      label: labelForConference(id),
    })),
  );
  const [myInstitution, setMyInstitution] = useState<Picked | null>(() => {
    const first = initialPreferences?.institution_slugs?.[0];
    return first ? { id: first, label: initialLabels?.institutions?.[first] ?? humanizeSlug(first) } : null;
  });
  const [otherInstitutions, setOtherInstitutions] = useState<Picked[]>(() =>
    (initialPreferences?.institution_slugs ?? []).slice(1).map((id) => ({
      id,
      label: initialLabels?.institutions?.[id] ?? humanizeSlug(id),
    })),
  );
  const [authorQueries, setAuthorQueries] = useState<string[]>(initialPreferences?.author_queries ?? []);
  const [keywords, setKeywords] = useState<string[]>(initialPreferences?.keywords ?? []);
  const [cadence, setCadence] = useState<NewsletterCadence>(initialPreferences?.cadence ?? "monthly");
  const [status, setStatus] = useState<Status>(CANCELLED);
  const [loaded, setLoaded] = useState(!initialToken);

  // Picker state
  const [confQuery, setConfQuery] = useState("");
  const [confResults, setConfResults] = useState<Picked[]>([]);
  const [instQuery, setInstQuery] = useState("");
  const [instResults, setInstResults] = useState<Picked[]>([]);
  const [otherInstQuery, setOtherInstQuery] = useState("");
  const [otherInstResults, setOtherInstResults] = useState<Picked[]>([]);
  const [authorDraft, setAuthorDraft] = useState("");
  const [keywordDraft, setKeywordDraft] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applySnapshot = (data: Snapshot) => {
    setSnapshot(data);
    setJelCodes(data.jel_codes ?? []);
    setConferenceSlugs((data.conference_slugs ?? []).map((id) => ({ id, label: labelForConference(id) })));
    const insts = (data.institution_slugs ?? []).map((id) => ({ id, label: humanizeSlug(id) }));
    setMyInstitution(insts[0] ?? null);
    setOtherInstitutions(insts.slice(1));
    setAuthorQueries(data.author_queries ?? []);
    setKeywords(data.keywords ?? []);
    setCadence(data.cadence === "monthly" ? "monthly" : "weekly");
  };

  useEffect(() => {
    if (!initialToken) return;
    let cancelled = false;
    setStatus({ kind: "loading", message: "Loading your preferences…" });
    fetch(`/api/alerts/preferences/?token=${encodeURIComponent(initialToken)}`, { cache: "no-store" })
      .then(async (response) => (response.ok ? ((await response.json()) as Snapshot) : null))
      .then((data) => {
        if (cancelled) return;
        if (!data) {
          setStatus({ kind: "error", message: "This preferences link is invalid or expired." });
          return;
        }
        applySnapshot(data);
        setStatus(CANCELLED);
      })
      .catch(() => !cancelled && setStatus({ kind: "error", message: "Could not load your preferences." }))
      .finally(() => !cancelled && setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [initialToken]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const preferences = useMemo<NewsletterPreferences>(
    () => {
      const prefs: NewsletterPreferences = {
        jel_codes: jelCodes,
        conference_slugs: conferenceSlugs.map((p) => p.id),
        institution_slugs: [...(myInstitution ? [myInstitution] : []), ...otherInstitutions].map((p) => p.id),
        author_queries: authorQueries,
        keywords,
        cadence,
      };
      const hasSelection =
        prefs.jel_codes.length > 0 ||
        prefs.conference_slugs.length > 0 ||
        prefs.institution_slugs.length > 0 ||
        prefs.author_queries.length > 0 ||
        prefs.keywords.length > 0;
      return hasSelection ? prefs : { ...prefs, jel_codes: ["ALL"] };
    },
    [jelCodes, conferenceSlugs, myInstitution, otherInstitutions, authorQueries, keywords, cadence],
  );

  function toggleJel(code: string) {
    setJelCodes((current) =>
      current.includes(code) ? current.filter((c) => c !== code) : [...current.filter((c) => c !== "ALL"), code],
    );
  }
  function toggleAll() {
    setJelCodes((current) => (current.includes("ALL") ? [] : ["ALL"]));
  }

  function searchPicker(
    mode: "conference" | "institution",
    value: string,
    setter: (rows: Picked[]) => void,
  ) {
    if (timer.current) clearTimeout(timer.current);
    const q = value.trim();
    if (q.length < 2) {
      setter([]);
      return;
    }
    timer.current = setTimeout(() => {
      fetch(`/api/suggest/?mode=${mode}&q=${encodeURIComponent(q)}&limit=8`)
        .then(async (r) => ((r.ok ? await r.json() : { suggestions: [] }) as { suggestions?: { id: string; label: string; year?: number }[] }))
        .then((raw) =>
          setter(
            (raw.suggestions ?? []).map((s) => ({
              id: s.id,
              label: s.label,
            })),
          ),
        )
        .catch(() => setter([]));
    }, 220);
  }

  function addPicked(list: Picked[], item: Picked, setList: (next: Picked[]) => void) {
    if (list.some((p) => p.id === item.id)) return;
    setList([...list, item]);
  }
  function removePicked(list: Picked[], id: string, setList: (next: Picked[]) => void) {
    setList(list.filter((p) => p.id !== id));
  }

  function addText(list: string[], raw: string, setList: (next: string[]) => void, clear: () => void) {
    const value = raw.trim().replace(/\s+/g, " ");
    if (!value) return;
    if (!list.some((v) => v.toLowerCase() === value.toLowerCase())) setList([...list, value]);
    clear();
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (manageToken) {
      setStatus({ kind: "loading", message: "Saving…" });
      try {
        const response = await fetch("/api/alerts/preferences/", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: manageToken, ...preferences }),
        });
        const data = (await response.json().catch(() => null)) as (Snapshot & { error?: string }) | null;
        if (!response.ok || !data || data.error) throw new Error(data?.error ?? "save failed");
        applySnapshot(data);
        setStatus({ kind: "ok", message: "Preferences saved." });
      } catch {
        setStatus({ kind: "error", message: "Could not save preferences. Please try again." });
      }
      return;
    }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setStatus({ kind: "error", message: "Enter a valid email address." });
      return;
    }
    setStatus({ kind: "loading", message: "Sending confirmation…" });
    try {
      const response = await fetch(functionsUrl("subscribe-alert"), {
        method: "POST",
        headers: functionsHeaders(),
        body: JSON.stringify({
          email: email.trim(),
          ...preferences,
          // Backwards-compatible fields for older deployed API Worker versions.
          jel_letters: preferences.jel_codes.filter((code) => /^[A-Z]$/.test(code)).slice(0, 1),
          institution_ids: preferences.institution_slugs.slice(0, 1),
          source_page: sourcePage,
          context_label: "EconWIP Frontier Digest",
          website: "",
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        manage_token?: string;
        preferences?: NewsletterPreferences;
        status?: string;
      };
      if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
      if (data.manage_token) setManageToken(data.manage_token);
      if (data.preferences) {
        setJelCodes(data.preferences.jel_codes);
        setCadence(data.preferences.cadence);
      }
      setStatus({
        kind: "ok",
        message:
          "You’re almost there — check your inbox for a confirmation link to activate your EconWIP Frontier Digest. You can keep fine-tuning below.",
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const message =
        code === "invalid_email" ? "Enter a valid email address." :
        code === "rate_limited" ? "Too many attempts — try again in a minute." :
        code === "email_failed" ? "We could not send the confirmation email. Please try again later." :
        code === "turnstile_failed" ? "Verification failed. Please reload and try again." :
        code === "origin_not_allowed" || code === "subscription service unavailable"
          ? "The newsletter service is unavailable right now. Please try again shortly." :
        "Could not save preferences. Please try again.";
      setStatus({ kind: "error", message });
    }
  }

  async function unsubscribe() {
    if (!manageToken) return;
    setStatus({ kind: "loading", message: "Unsubscribing…" });
    try {
      const response = await fetch("/api/alerts/preferences/", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: manageToken, unsubscribe: true }),
      });
      if (!response.ok) throw new Error("failed");
      setSnapshot((current) => (current ? { ...current, unsubscribed: true } : current));
      setStatus({ kind: "ok", message: "You have been unsubscribed." });
    } catch {
      setStatus({ kind: "error", message: "Could not unsubscribe." });
    }
  }

  if (!loaded) {
    return <p className="rounded-lg border border-stone-line bg-paper px-4 py-8 text-center text-sm text-muted">Loading…</p>;
  }

  const allSelected = jelCodes.includes("ALL");

  return (
    <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <form onSubmit={save} className="space-y-5 rounded-lg border border-stone-line bg-paper p-5 sm:p-6">
        <div>
          <h2 className="font-serif text-xl leading-snug text-ink">
            {manageToken ? "Your EconWIP Frontier Digest" : "Build your EconWIP Frontier Digest"}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            {manageToken
              ? "Update what you follow, or switch cadence. Changes take effect on your next digest."
              : "Pick any mix of fields, conferences, institutions, authors or keywords. We’ll send a confirmation email first—double opt-in, unsubscribe in one click."}
          </p>
        </div>
        {manageToken && snapshot ? (
          <div className="rounded-md border border-stone-line bg-shelf px-3 py-2 text-xs text-muted">
            Preferences for <span className="font-medium text-ink">{snapshot.email_masked}</span>
            {snapshot.verified ? " (confirmed)" : " (pending confirmation)"}
            {snapshot.unsubscribed ? " · unsubscribed" : ""}.
          </div>
        ) : null}
        {verified ? (
          <p className="rounded-md border border-teal/30 bg-teal-soft px-3 py-2 text-sm text-teal">
            Subscription confirmed. Adjust your newsletter preferences below.
          </p>
        ) : null}

        {!manageToken ? (
          <label className="block text-sm">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@university.edu"
              className="mt-1 w-full rounded-md border border-stone-line bg-paper px-3 py-2 text-sm outline-none focus:border-navy"
            />
          </label>
        ) : null}

        <fieldset>
          <legend className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">JEL fields</legend>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              aria-pressed={allSelected}
              onClick={toggleAll}
              className={`rounded-full border px-2.5 py-1 text-[11px] transition ${allSelected ? "border-navy bg-navy text-white" : "border-stone-line text-muted hover:border-navy"}`}
            >
              All economics
            </button>
            {jelLetters.map((option) => {
              const active = !allSelected && jelCodes.includes(option.code);
              return (
                <button
                  key={option.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleJel(option.code)}
                  title={option.name}
                  className={`inline-flex items-baseline gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${active ? "border-accent bg-accent-soft text-navy" : "border-stone-line text-muted hover:border-accent"}`}
                >
                  <span className="font-mono font-semibold">{option.code}</span>
                  <span className="max-w-[10rem] truncate">{option.name}</span>
                </button>
              );
            })}
          </div>
          {jelCodes.filter((c) => c.length > 1 && c !== "ALL").length ? (
            <p className="mt-2 text-[11px] text-muted">Also following: {jelCodes.filter((c) => c.length > 1).join(", ")}</p>
          ) : null}
        </fieldset>

        <Picker
          label="Conferences"
          hint="Follow a conference series for programme drops and CFP openings — no need to pick an edition."
          query={confQuery}
          results={confResults}
          picked={conferenceSlugs}
          placeholder="Search conferences (e.g. EEA, European Economic Association)…"
          onQuery={(value) => { setConfQuery(value); searchPicker("conference", value, setConfResults); }}
          onAdd={(item) => { addPicked(conferenceSlugs, item, setConferenceSlugs); setConfQuery(""); setConfResults([]); }}
          onRemove={(id) => removePicked(conferenceSlugs, id, setConferenceSlugs)}
        />

        <div className="space-y-3">
          <Picker
            label="My institution"
            hint="Your primary affiliation."
            query={instQuery}
            results={instResults}
            picked={myInstitution ? [myInstitution] : []}
            placeholder="Search your institution (e.g. ITAM, Stanford, ECB)…"
            onQuery={(value) => { setInstQuery(value); searchPicker("institution", value, setInstResults); }}
            onAdd={(item) => { setMyInstitution(item); setInstQuery(""); setInstResults([]); }}
            onRemove={() => setMyInstitution(null)}
          />
          {myInstitution ? (
            <Picker
              label="Also follow other institutions"
              hint="Optional — co-authors, departments or policy institutions."
              query={otherInstQuery}
              results={otherInstResults}
              picked={otherInstitutions}
              placeholder="Add another institution…"
              onQuery={(value) => { setOtherInstQuery(value); searchPicker("institution", value, setOtherInstResults); }}
              onAdd={(item) => { addPicked(otherInstitutions, item, setOtherInstitutions); setOtherInstQuery(""); setOtherInstResults([]); }}
              onRemove={(id) => removePicked(otherInstitutions, id, setOtherInstitutions)}
            />
          ) : (
            <p className="text-[11px] text-muted">Add your institution first, then you can also follow others.</p>
          )}
        </div>

        <TagInput
          label="Authors"
          hint="New programme appearances"
          values={authorQueries}
          draft={authorDraft}
          placeholder="e.g. Esther Duflo"
          onDraft={setAuthorDraft}
          onAdd={() => addText(authorQueries, authorDraft, setAuthorQueries, () => setAuthorDraft(""))}
          onRemove={(value) => setAuthorQueries(authorQueries.filter((v) => v !== value))}
        />

        <TagInput
          label="Keywords"
          hint="Exact terms to watch in new paper titles"
          values={keywords}
          draft={keywordDraft}
          placeholder="e.g. monetary policy, climate finance"
          onDraft={setKeywordDraft}
          onAdd={() => addText(keywords, keywordDraft, setKeywords, () => setKeywordDraft(""))}
          onRemove={(value) => setKeywords(keywords.filter((v) => v !== value))}
        />

        <fieldset>
          <legend className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">Cadence</legend>
          <div className="mt-2 flex gap-1.5">
            {(["weekly", "monthly"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={cadence === value}
                onClick={() => setCadence(value)}
                className={`rounded-full border px-3 py-1 text-xs transition ${cadence === value ? "border-navy bg-navy text-white" : "border-stone-line text-muted hover:border-navy"}`}
              >
                {value === "weekly" ? "Real-time updates" : "Monthly digest"}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-muted">Free · Unsubscribe in 1 click.</p>
        </fieldset>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={status.kind === "loading"}
            className="rounded-md bg-navy px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-strong disabled:opacity-60"
          >
            {status.kind === "loading"
              ? "…"
              : manageToken
                ? "Save preferences"
                : "Subscribe to the newsletter"}
          </button>
          {manageToken ? (
            <button type="button" onClick={unsubscribe} className="text-xs text-muted underline-offset-2 hover:text-terracotta hover:underline">
              Unsubscribe
            </button>
          ) : null}
        </div>
        {status.message ? (
          <p role={status.kind === "error" ? "alert" : "status"} className={`text-xs ${status.kind === "error" ? "text-terracotta" : "text-teal"}`}>
            {status.message}
          </p>
        ) : null}
      </form>

      <div className="lg:sticky lg:top-24 lg:self-start">
        <NewsletterSamplePreview
          preferences={preferences}
          email={manageToken && snapshot ? snapshot.email_masked : email}
          myInstitution={myInstitution?.label ?? (preferences.institution_slugs[0] ? humanizeSlug(preferences.institution_slugs[0]) : null)}
          conferenceLabels={Object.fromEntries(conferenceSlugs.map((p) => [p.id, p.label]))}
        />
      </div>
    </div>
  );
}

function Picker({
  label,
  hint,
  query,
  results,
  picked,
  placeholder,
  onQuery,
  onAdd,
  onRemove,
}: {
  label: string;
  hint: string;
  query: string;
  results: Picked[];
  picked: Picked[];
  placeholder: string;
  onQuery: (value: string) => void;
  onAdd: (item: Picked) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <div className="text-sm">
      <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <p className="text-[11px] text-muted">{hint}</p>
      {picked.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {picked.map((item) => (
            <span key={item.id} className="inline-flex items-center gap-1 rounded-full border border-teal/30 bg-teal-soft py-0.5 pl-2 pr-1 text-teal">
              <span className="text-[11px]">{item.label}</span>
              <button type="button" onClick={() => onRemove(item.id)} aria-label={`Remove ${item.label}`} className="text-teal/70 hover:text-terracotta">×</button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="relative mt-1.5">
        <input
          type="text"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded border border-stone-line bg-paper px-2.5 py-2 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-accent"
        />
        {results.length ? (
          <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded border border-stone-line bg-paper py-1 shadow-lg">
            {results.map((option) => (
              <li key={option.id}>
                <button type="button" onClick={() => onAdd(option)} className="block w-full px-3 py-1.5 text-left text-sm text-ink hover:bg-shelf">
                  {option.label}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

function TagInput({
  label,
  hint,
  values,
  draft,
  placeholder,
  onDraft,
  onAdd,
  onRemove,
}: {
  label: string;
  hint: string;
  values: string[];
  draft: string;
  placeholder: string;
  onDraft: (value: string) => void;
  onAdd: () => void;
  onRemove: (value: string) => void;
}) {
  return (
    <div className="text-sm">
      <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <p className="text-[11px] text-muted">{hint}</p>
      {values.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {values.map((value) => (
            <span key={value} className="inline-flex items-center gap-1 rounded-full border border-stone-line bg-shelf py-0.5 pl-2 pr-1 text-xs text-ink">
              {value}
              <button type="button" onClick={() => onRemove(value)} aria-label={`Remove ${value}`} className="text-muted hover:text-terracotta">×</button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="mt-1.5 flex gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onAdd(); } }}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded border border-stone-line bg-paper px-2.5 py-2 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-accent"
        />
        <button type="button" onClick={onAdd} className="rounded border border-stone-line px-3 py-1.5 text-xs text-muted hover:border-navy hover:text-navy">Add</button>
      </div>
    </div>
  );
}
