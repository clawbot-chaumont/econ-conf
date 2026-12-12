"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { isJelCode, normalizeJel } from "@/lib/jel";
import posthog from "posthog-js";
import type { Suggestion } from "@/lib/types";

type Mode = "all" | "jel" | "institution" | "conference" | "author";

type IconName = "all" | "field" | "institution" | "conference" | "author";

const modes: { id: Mode; label: string; icon: IconName }[] = [
  { id: "all", label: "All", icon: "all" },
  { id: "jel", label: "Field / JEL", icon: "field" },
  { id: "institution", label: "Institutions", icon: "institution" },
  { id: "conference", label: "Conferences", icon: "conference" },
  { id: "author", label: "Authors", icon: "author" },
];

const ICON_PATHS: Record<IconName, React.ReactNode> = {
  all: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
  field: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  institution: (
    <>
      <path d="M3 21h18" />
      <path d="M5 21V9l7-5 7 5v12" />
      <path d="M9 21v-6h6v6" />
    </>
  ),
  conference: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  author: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </>
  ),
};

/** Monochrome 1.5px stroke glyph for the scope tabs. */
function TabIcon({ name }: { name: IconName }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-[15px] w-[15px]"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

const placeholders: Record<Mode, string> = {
  all: "Search a topic, author, university, or conference…",
  jel: "Search a field or JEL code (e.g. Labor, Monetary Policy, J24)…",
  institution: "Search a university, central bank, or think tank (e.g. LSE, Fed Board)…",
  conference: "Search a conference (e.g. NBER SI, EEA, ASSA, CEPR)…",
  author: "Search an economist (e.g. Chetty, Acemoglu)…",
};

const TYPE_LABEL: Record<Suggestion["type"], string> = {
  conference: "Conference",
  institution: "Institution",
  jel: "JEL",
  author: "Author",
};

function goFor(router: ReturnType<typeof useRouter>, query: string, mode: Mode) {
  const q = query.trim();
  if (!q) return;
  const destination =
    mode === "institution"
      ? "institutions"
      : mode === "conference"
        ? "conferences"
        : mode === "jel" && isJelCode(q)
          ? "jel"
          : "search";
  posthog.capture("search_submitted", { mode, query: q, destination });
  if (destination === "institutions") {
    router.push(`/institutions?q=${encodeURIComponent(q)}`);
  } else if (destination === "conferences") {
    router.push(`/conferences?q=${encodeURIComponent(q)}`);
  } else if (destination === "jel") {
    router.push(`/jel/${normalizeJel(q)}`);
  } else {
    router.push(`/search?q=${encodeURIComponent(q)}`);
  }
}

/** Monochrome magnifier, 1.5px stroke. */
function SearchIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-[18px] w-[18px]"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

/**
 * One-click example questions. Each resolves through the corpus: institutions,
 * conference and JEL questions jump to their statistics pages; the broad
 * question opens the institutions ranking.
 */
const starters: { label: string; run: (router: ReturnType<typeof useRouter>) => void }[] = [
  {
    label: "Which conferences host presenters from the European Central Bank?",
    run: (router) => router.push("/institution/ror_00ajckn66"),
  },
  {
    label: "Which economists work on inflation?",
    run: (router) => router.push("/jel/E31"),
  },
  {
    label: "Who is presenting at the American Economic Association meeting?",
    run: (router) => router.push("/conferences/aea"),
  },
  {
    label: "Which institutions present the most papers?",
    run: (router) => router.push("/institutions"),
  },
];

export function SearchBar() {
  const router = useRouter();
  const listboxId = useId();
  const [mode, setMode] = useState<Mode>("all");
  const [value, setValue] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  const query = value.trim();

  useEffect(() => {
    if (query.length < 2) {
      setSuggestions([]);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const seq = ++requestSeq.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/suggest?q=${encodeURIComponent(query)}&mode=${mode}`,
          { signal: controller.signal },
        );
        if (!response.ok) throw new Error();
        const body = (await response.json()) as { suggestions: Suggestion[] };
        if (seq === requestSeq.current) {
          setSuggestions(body.suggestions);
          setActive(-1);
          setOpen(true);
        }
      } catch {
        if (!controller.signal.aborted && seq === requestSeq.current) {
          setSuggestions([]);
        }
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    }, 220);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, mode]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const choose = useCallback(
    (suggestion: Suggestion) => {
      setOpen(false);
      setValue(suggestion.label);
      posthog.capture("search_suggestion_selected", {
        mode,
        suggestion_type: suggestion.type,
        label: suggestion.label,
        href: suggestion.href,
      });
      router.push(suggestion.href);
    },
    [router, mode],
  );

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open && suggestions.length) setOpen(true);
      setActive((current) => (current + 1) % Math.max(suggestions.length, 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) =>
        current <= 0 ? suggestions.length - 1 : current - 1,
      );
    } else if (event.key === "Enter") {
      if (open && active >= 0 && suggestions[active]) {
        event.preventDefault();
        choose(suggestions[active]);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
      setActive(-1);
    }
  }

  const showPanel = open && query.length >= 2 && (loading || suggestions.length > 0);

  return (
    <div>
      {/* Text-only scope tabs, centered above the bar with a crisp underline. */}
      <div
        className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1"
        role="tablist"
        aria-label="Search type"
      >
        {modes.map((item) => {
          const activeTab = mode === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={activeTab}
              onClick={() => {
                setMode(item.id);
                posthog.capture("search_mode_changed", { mode: item.id });
                setValue("");
                setSuggestions([]);
              }}
              className={`relative -mb-px inline-flex items-center gap-1.5 border-b-2 pb-1.5 pt-1 text-sm transition ${
                activeTab
                  ? "border-navy font-medium text-ink"
                  : "border-transparent text-muted hover:text-ink"
              }`}
            >
              <span className={activeTab ? "text-navy" : "text-slate-400"}>
                <TabIcon name={item.icon} />
              </span>
              {item.label}
            </button>
          );
        })}
      </div>

      <div ref={containerRef} className="relative mt-3">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (open && active >= 0 && suggestions[active]) {
              choose(suggestions[active]);
              return;
            }
            setOpen(false);
            goFor(router, value, mode);
          }}
        >
          <div className="flex h-14 items-center rounded-lg border border-stone-line bg-white pl-4 pr-1.5 shadow-sm transition focus-within:border-navy focus-within:shadow-md">
            <span aria-hidden className="pointer-events-none mr-3 shrink-0 text-slate-500">
              <SearchIcon />
            </span>
            <input
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onFocus={() => {
                if (suggestions.length) setOpen(true);
              }}
              onKeyDown={onKeyDown}
              placeholder={placeholders[mode]}
              aria-label="Search"
              role="combobox"
              aria-expanded={showPanel}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-activedescendant={active >= 0 ? `${listboxId}-${active}` : undefined}
              autoComplete="off"
              className="h-full min-w-0 flex-1 border-none bg-transparent pr-2 text-sm text-ink outline-none placeholder:text-slate-400 focus-visible:outline-none"
            />
            {loading ? (
              <span className="pointer-events-none mr-2 shrink-0 text-xs text-muted">…</span>
            ) : null}
            <button className="h-11 shrink-0 whitespace-nowrap rounded-md bg-navy px-4 text-sm font-medium text-white transition hover:bg-accent-strong sm:px-5">
              Search
            </button>
          </div>
        </form>

        {showPanel ? (
          <ul
            id={listboxId}
            role="listbox"
            aria-label="Suggestions"
            className="absolute left-0 right-0 z-40 mt-1.5 max-h-80 overflow-auto rounded-lg border border-stone-line bg-paper py-1 shadow-xl"
          >
            {suggestions.length === 0 ? (
              <li role="status" aria-live="polite" className="px-3 py-2.5 text-xs text-muted">
                No matches yet…
              </li>
            ) : (
              suggestions.map((suggestion, index) => (
                <li
                  key={`${suggestion.type}-${suggestion.id}`}
                  id={`${listboxId}-${index}`}
                  role="option"
                  aria-selected={active === index}
                  onMouseEnter={() => setActive(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    choose(suggestion);
                  }}
                  className={`flex cursor-pointer items-baseline gap-2 px-3 py-2 text-sm ${
                    active === index ? "bg-accent-soft" : "hover:bg-row-hover"
                  }`}
                >
                  <span className="w-20 shrink-0 font-mono text-[10px] uppercase tracking-wider text-terracotta">
                    {TYPE_LABEL[suggestion.type]}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-ink">
                    {suggestion.label}
                    {suggestion.type === "conference" && suggestion.year ? (
                      <span className="ml-1.5 font-mono text-xs text-muted">{suggestion.year}</span>
                    ) : null}
                  </span>
                  {suggestion.sublabel &&
                  suggestion.sublabel !== "JEL" &&
                  suggestion.sublabel !== "Author" &&
                  suggestion.sublabel !== "Conference" ? (
                    <span className="hidden shrink-0 truncate text-xs text-muted sm:block sm:max-w-[9rem]">
                      {suggestion.sublabel}
                    </span>
                  ) : null}
                </li>
              ))
            )}
            {suggestions.length === 0 ? null : (
              <li
                aria-hidden
                className="mt-1 flex flex-wrap items-center gap-1 border-t border-stone-line px-3 pb-1 pt-2 text-[11px] text-muted"
              >
                <kbd className="rounded border border-stone-line px-1 font-mono text-[10px]">↑</kbd>
                <kbd className="rounded border border-stone-line px-1 font-mono text-[10px]">↓</kbd>
                to move,
                <kbd className="rounded border border-stone-line px-1 font-mono text-[10px]">↵</kbd>
                to open,
                <kbd className="rounded border border-stone-line px-1 font-mono text-[10px]">esc</kbd>
                to close
              </li>
            )}
          </ul>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap items-baseline justify-center gap-x-1.5 gap-y-2 text-center text-[13px]">
        <span className="mr-1 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-500">Try</span>
        {starters.map((starter, index) => (
          <span key={starter.label} className="inline-flex items-baseline">
            {index > 0 ? (
              <span aria-hidden className="mr-1.5 text-stone-300">
                ·
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => {
                posthog.capture("search_example_clicked", { label: starter.label });
                starter.run(router);
              }}
              className="group inline-flex items-baseline gap-1 text-muted underline decoration-stone-300 decoration-1 underline-offset-4 transition hover:text-navy hover:decoration-navy"
            >
              {starter.label}
              <span aria-hidden className="text-[11px] text-stone-400 group-hover:text-navy">
                ↗
              </span>
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
