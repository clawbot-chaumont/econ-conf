import { buildSampleDigest, humanizeSlug, type DigestChart, type NewsletterPreferences } from "../../shared/newsletter";

/**
 * Realistic dynamic EconWIP Frontier Digest preview. Uses the same pure block
 * builder as the digest email renderer, so the preview mirrors the email.
 */
function DigestChartRows({ chart }: { chart: DigestChart }) {
  const group = (title: string, rows: DigestChart["institutions"]) => {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return (
      <div className="min-w-0">
        <p className="mb-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-muted">{title}</p>
        <ol className="space-y-1.5">
          {rows.slice(0, 5).map((row) => (
            <li key={row.label}>
              <div className="flex items-baseline justify-between gap-2">
                <span
                  className={`truncate text-[11px] ${row.highlight ? "font-semibold text-terracotta-strong" : "text-ink"}`}
                  title={row.label}
                >
                  {row.label}
                </span>
                <span className="shrink-0 text-[10px] text-muted tabular-nums">{row.value}</span>
              </div>
              <div className="mt-0.5 h-[3px] w-full rounded-[1px] bg-track" aria-hidden>
                <div
                  className={`h-full rounded-[1px] ${row.highlight ? "bg-terracotta" : "bg-navy"}`}
                  style={{ width: `${Math.max(4, Math.round((row.value / max) * 100))}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
      </div>
    );
  };
  return (
    <div className="mt-2 grid grid-cols-2 gap-3 border-t border-stone-line/70 pt-2">
      {group("Top 5 institutions", chart.institutions)}
      {group("Top 5 JEL codes", chart.jel_codes)}
    </div>
  );
}

export function NewsletterSamplePreview({
  preferences,
  email,
  myInstitution,
  conferenceLabels,
}: {
  preferences: Pick<NewsletterPreferences, "jel_codes" | "conference_slugs" | "institution_slugs" | "author_queries" | "keywords" | "cadence">;
  email?: string;
  /** Label of the subscriber's “My institution” — highlighted in orange in charts. */
  myInstitution?: string | null;
  /** Full conference series names + edition keyed by tracked slug. */
  conferenceLabels?: Record<string, string>;
}) {
  const blocks = buildSampleDigest(preferences, { myInstitution, conferenceLabels });
  const cadenceLabel = preferences.cadence === "monthly" ? "Monthly edition" : "Real time update";
  const recipients = email?.includes("@") ? email : "you@university.edu";
  const fields = preferences.jel_codes.length
    ? preferences.jel_codes.join(", ")
    : "All economics";
  return (
    <div className="rounded-lg border border-stone-line bg-paper p-5 sm:p-6">
      <div className="flex items-baseline justify-between gap-3 border-b border-stone-line pb-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">Sample email preview</p>
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-terracotta">{cadenceLabel}</span>
      </div>

      <div className="mx-auto max-w-xl pt-5">
        <div className="text-xs leading-relaxed text-muted">
          <div className="flex flex-wrap gap-x-4 gap-y-0.5">
            <span><span className="text-ink">From:</span> EconWIP &lt;digest@econwip.eu&gt;</span>
            <span><span className="text-ink">To:</span> {recipients}</span>
          </div>
          <div className="mt-0.5 truncate">
            <span className="text-ink">Subject:</span> EconWIP Frontier Digest — {fields}
          </div>
        </div>

        <div className="mt-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-terracotta">EconWIP Frontier Digest</p>
          <h3 className="mt-1 font-serif text-2xl leading-tight text-ink">What economists are working on</h3>
          <p className="mt-1 text-sm text-muted">
            Your personalised digest from conference programmes, years before publication.
            {preferences.institution_slugs.length
              ? ` Following ${preferences.institution_slugs.map(humanizeSlug).slice(0, 3).join(", ")}.`
              : ""}
          </p>
          <div className="mt-4 space-y-4">
            {blocks.map((block) => (
              <section key={block.eyebrow} className="border-t border-stone-line pt-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-terracotta">{block.eyebrow}</p>
                <h4 className="mt-0.5 font-serif text-base text-ink">{block.title}</h4>
                <ul className="mt-1.5 space-y-2">
                  {block.items.map((item, i) => (
                    <li key={i} className="text-sm leading-snug">
                      <span className="text-navy">{item.title}</span>
                      <div className="text-[11px] text-muted">{item.meta}</div>
                      {item.chart ? <DigestChartRows chart={item.chart} /> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          {myInstitution ? (
            <p className="mt-3 text-[10px] text-muted">
              <span className="mr-1 inline-block h-2 w-2 rounded-sm bg-terracotta align-middle" aria-hidden />
              Your institution: {myInstitution}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-x-3 gap-y-1 border-t border-stone-line pt-3 text-[11px] text-muted">
            <span className="text-navy underline">Edit preferences</span>
            <span className="text-navy underline">Unsubscribe</span>
            <span>EconWIP</span>
          </div>
        </div>
      </div>
    </div>
  );
}
