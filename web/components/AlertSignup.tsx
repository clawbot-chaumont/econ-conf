"use client";

import { useEffect, useMemo, useState } from "react";
import posthog from "posthog-js";
import { functionsHeaders, functionsUrl } from "@/lib/urls";
import type { InstitutionOption, JelOption } from "@/lib/types";

type Status = { kind: "idle" | "loading" | "ok" | "error"; message?: string };

const NO_CODES: string[] = [];
const NO_OPTIONS: never[] = [];
const MAX_JELS = 3;
const MAX_CONF_CHIPS = 4;

/** Coerce any JEL-like string into a 2-letter level-2 code (e.g. "E52" -> "E5"). */
function toLevel2(value: string): string | null {
  const upper = value.trim().toUpperCase();
  if (!/^[A-Z]\d?/.test(upper)) return null;
  return upper.slice(0, 2);
}

function normalizeJels(values: string[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const code = toLevel2(value);
    if (code) seen.add(code);
    if (seen.size >= MAX_JELS) break;
  }
  return [...seen];
}

export function AlertSignup({
  id,
  emailId,
  defaultConfs = NO_CODES,
  defaultConfsLabel,
  defaultJels = NO_CODES,
  defaultInstitutionId,
  defaultInstitutionName,
  jelOptions = NO_OPTIONS,
  institutionOptions = NO_OPTIONS,
  compact = false,
  strip = false,
  showHeading = true,
}: {
  id?: string;
  /** Optional id applied to the email input (so callers can focus it). */
  emailId?: string;
  defaultConfs?: string[];
  /** Human-readable label for the prefilled conference(s), e.g. "ASSA 2026". */
  defaultConfsLabel?: string;
  defaultJels?: string[];
  defaultInstitutionId?: string;
  defaultInstitutionName?: string;
  jelOptions?: JelOption[];
  institutionOptions?: InstitutionOption[];
  compact?: boolean;
  /** Render as a single horizontal row (email + JEL + submit) for the landing page. */
  strip?: boolean;
  showHeading?: boolean;
}) {
  const confsValue = useMemo(() => [...new Set(defaultConfs)].join(", "), [defaultConfs]);
  const jelsValue = useMemo(() => normalizeJels(defaultJels).join(","), [defaultJels]);
  const [email, setEmail] = useState("");
  const [confs, setConfs] = useState(confsValue);
  const [selectedJels, setSelectedJels] = useState<string[]>(() => normalizeJels(defaultJels));
  const [institutionId, setInstitutionId] = useState(defaultInstitutionId ?? "");
  const [institutionName, setInstitutionName] = useState(defaultInstitutionName ?? "");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  useEffect(() => {
    setConfs(confsValue);
  }, [confsValue]);

  useEffect(() => {
    setSelectedJels(normalizeJels(jelsValue ? jelsValue.split(",") : NO_CODES));
  }, [jelsValue]);

  useEffect(() => {
    setInstitutionId(defaultInstitutionId ?? "");
    setInstitutionName(defaultInstitutionName ?? "");
  }, [defaultInstitutionId, defaultInstitutionName]);

  const jelByCode = useMemo(
    () => new Map(jelOptions.map((option) => [option.code, option])),
    [jelOptions],
  );
  const availableJels = jelOptions.filter((option) => !selectedJels.includes(option.code));

  const confChips = confs
    .split(/[,;\s]+/)
    .map((value) => value.trim())
    .filter(Boolean);

  const nameForJel = (code: string) => jelByCode.get(code)?.name ?? null;

  function addJel(code: string) {
    if (!code || selectedJels.includes(code) || selectedJels.length >= MAX_JELS) return;
    setSelectedJels((current) => [...current, code]);
  }

  function removeJel(code: string) {
    setSelectedJels((current) => current.filter((value) => value !== code));
  }

  function addConf(code: string) {
    if (!code) return;
    const list = confs.split(/[,;\s]+/).map((value) => value.trim()).filter(Boolean);
    if (list.includes(code)) return;
    setConfs([...list, code].join(", "));
  }

  function removeConf(code: string) {
    const list = confs
      .split(/[,;\s]+/)
      .map((value) => value.trim())
      .filter((value) => value && value !== code);
    setConfs(list.join(", "));
  }

  function chooseInstitution(value: string) {
    setInstitutionId(value);
    setInstitutionName(institutionOptions.find((option) => option.id === value)?.name ?? "");
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim()) {
      setStatus({ kind: "error", message: "Enter an email address." });
      return;
    }
    setStatus({ kind: "loading", message: "Sending confirmation…" });
    try {
      const form = new FormData(event.currentTarget);
      const website = String(form.get("website") ?? "");
      const response = await fetch(functionsUrl("subscribe-alert"), {
        method: "POST",
        headers: functionsHeaders(),
        body: JSON.stringify({
          email: email.trim(),
          confs: confs.split(/[,;\s]+/).map((value) => value.trim()).filter(Boolean),
          jels: selectedJels,
          institution_id: institutionId || null,
          website,
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? `Request failed (${response.status})`);
      }
      setStatus({ kind: "ok", message: "Check your inbox and click the confirmation link." });
      posthog.capture("alert_signup_submitted", {
        variant: strip ? "strip" : "card",
        jels: selectedJels.length,
        conferences: confs.split(/[,;\s]+/).filter(Boolean).length,
        has_institution: Boolean(institutionId),
      });
    } catch (error) {
      posthog.capture("alert_signup_failed", {
        variant: strip ? "strip" : "card",
        error: error instanceof Error ? error.message : "unknown",
      });
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Something went wrong.",
      });
    }
  }

  if (strip) {
    return (
      <form
        id={id}
        onSubmit={submit}
        className="flex flex-col gap-3 rounded-lg border border-stone-line bg-shelf px-4 py-3 lg:flex-row lg:items-center lg:justify-between lg:gap-4"
      >
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">
            Never miss a submission window
            {defaultConfsLabel ? (
              <span className="ml-1.5 rounded-full bg-terracotta-soft px-2 py-0.5 text-[11px] font-normal text-terracotta">
                {defaultConfsLabel}
              </span>
            ) : null}
          </p>
          <p className="text-xs text-muted">14-day CFP reminders for your JEL fields. Double opt-in.</p>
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
          {availableJels.length ? (
            <select
              value=""
              aria-label="Add a JEL field"
              onChange={(event) => addJel(event.target.value)}
              className="w-full rounded-lg border border-stone-line bg-paper px-2.5 py-2 text-sm text-ink outline-none focus:border-accent sm:w-48"
            >
              <option value="">
                {selectedJels.length
                  ? `JEL fields (${selectedJels.join(", ")})`
                  : "JEL fields…"}
              </option>
              {availableJels.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.code} — {option.name}
                </option>
              ))}
            </select>
          ) : null}
          <button
            disabled={status.kind === "loading"}
            className="whitespace-nowrap rounded-lg bg-navy px-4 py-2 text-sm font-medium text-white hover:bg-accent-strong disabled:opacity-60"
          >
            {status.kind === "loading" ? "…" : "Get alerts"}
          </button>
        </div>
        <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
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
            Never miss a submission window
          </p>
          <p className="mt-1 text-sm text-muted">
            Get 14-day CFP reminders for your JEL fields. Double opt-in, one-click unsubscribe.
          </p>
        </>
      ) : null}

      {defaultConfsLabel && confChips.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-terracotta-soft bg-terracotta-soft px-2.5 py-2 text-xs text-terracotta">
          <span className="h-1.5 w-1.5 rounded-full bg-terracotta" aria-hidden />
          <span>
            Reminding you about <span className="font-semibold">{defaultConfsLabel}</span>
          </span>
          <button
            type="button"
            onClick={() => setConfs("")}
            className="ml-auto rounded-full underline-offset-2 hover:underline"
          >
            remove
          </button>
        </div>
      ) : null}

      <div className="mt-3 grid gap-2">
        <input
          type="email"
          aria-label="Email address"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@university.edu"
          className="rounded border border-stone-line bg-paper px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-accent"
        />

        {institutionOptions.length ? (
          <label className="flex flex-col gap-1 text-xs text-muted">
            Institution
            <select
              value={institutionId}
              onChange={(event) => chooseInstitution(event.target.value)}
              className="rounded border border-stone-line bg-paper px-2.5 py-2 text-sm text-ink outline-none focus:border-accent"
            >
              <option value="">No institution</option>
              {defaultInstitutionId &&
              defaultInstitutionId !== institutionId &&
              defaultInstitutionName ? (
                <option value={defaultInstitutionId}>{defaultInstitutionName}</option>
              ) : null}
              {institutionOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div className="text-xs text-muted">
          <div className="flex items-center justify-between gap-2">
            <span>JEL fields {compact ? "" : "(max 3)"}</span>
            <span className="metric text-[11px]">
              {selectedJels.length}/{MAX_JELS}
            </span>
          </div>
          {selectedJels.length ? (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {selectedJels.map((code) => (
                <span
                  key={code}
                  className="inline-flex items-center gap-1 rounded-full border border-accent-soft bg-accent-soft py-0.5 pl-2 pr-1"
                >
                  <span className="font-mono text-[11px] text-navy">{code}</span>
                  {nameForJel(code) ? (
                    <span className="text-[11px] text-navy">{nameForJel(code)}</span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => removeJel(code)}
                    aria-label={`Remove ${code}`}
                    className="text-navy/70 hover:text-terracotta"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          {selectedJels.length < MAX_JELS && availableJels.length ? (
            <select
              value=""
              aria-label="Add a JEL field"
              onChange={(event) => addJel(event.target.value)}
              className="mt-1.5 w-full rounded border border-stone-line bg-paper px-2.5 py-2 text-sm text-ink outline-none focus:border-accent"
            >
              <option value="">Add a JEL field…</option>
              {availableJels.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.code} — {option.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        {!defaultConfsLabel && confChips.length ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span>Conferences:</span>
            {confChips.slice(0, MAX_CONF_CHIPS).map((code) => (
              <span
                key={code}
                className="rounded-full border border-terracotta-soft bg-terracotta-soft px-2 py-0.5 font-mono text-[11px] text-terracotta"
              >
                {code}
                <button
                  type="button"
                  onClick={() => removeConf(code)}
                  aria-label={`Remove ${code}`}
                  className="ml-1.5 text-terracotta/70 hover:text-terracotta"
                >
                  ×
                </button>
              </span>
            ))}
            {confChips.length > MAX_CONF_CHIPS ? (
              <span>+{confChips.length - MAX_CONF_CHIPS} more</span>
            ) : null}
            <button
              type="button"
              onClick={() => setConfs("")}
              className="rounded-full border border-stone-line px-1.5 py-0.5 text-[11px] hover:border-terracotta hover:text-terracotta"
            >
              clear
            </button>
          </div>
        ) : null}

        <button
          disabled={status.kind === "loading"}
          className="rounded bg-navy px-4 py-2 text-sm font-medium text-white hover:bg-accent-strong disabled:opacity-60"
        >
          {status.kind === "loading" ? "…" : "Get alerts"}
        </button>
      </div>

      <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />

      {status.message ? (
        <p
          role="status"
          aria-live={status.kind === "error" ? "assertive" : "polite"}
          className={`mt-2 text-xs ${status.kind === "error" ? "text-terracotta" : "text-teal"}`}
        >
          {status.message}
        </p>
      ) : null}
    </form>
  );
}
