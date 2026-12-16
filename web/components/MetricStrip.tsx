import type { ConferenceOpenness } from "@/lib/types";
import { pct } from "@/lib/format";
import { InfoTip } from "@/components/InfoTip";

function clamp01(value: number | null | undefined): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.min(1, Math.max(0, value));
}

/** Calibrated hairline: 3px track with a navy fill proportional to the score. */
function ScoreBar({ score }: { score: number | null }) {
  const value = clamp01(score);
  return (
    <div className="mt-2 h-[3px] w-full bg-stone-line" aria-hidden>
      <div
        className="h-full bg-navy"
        style={{ width: value === null ? "0%" : `${Math.max(4, value * 100)}%` }}
      />
    </div>
  );
}

export function MetricCell({
  kicker,
  primary,
  unit,
  score,
  bar,
  note,
  info,
  infoAlign,
}: {
  kicker: string;
  primary: number | null;
  unit: string;
  score?: { label: string; value: number | null; info?: React.ReactNode };
  /** Standalone bar (0–1) for cards without a scored indicator. */
  bar?: { label: string; value: number | null; caption?: string; info?: React.ReactNode };
  note?: string;
  info?: React.ReactNode;
  infoAlign?: "left" | "right";
}) {
  const value = score?.value ?? bar?.value;
  const barLabel = score?.label ?? bar?.label;
  const scoreText =
    bar?.caption ??
    (value === null || value === undefined ? "–" : Number(value).toFixed(2));
  const explainer = score?.info ?? info;
  const barInfo = score?.info ?? bar?.info;
  return (
    <div className="flex min-w-0 flex-col px-4 py-4 sm:px-5">
      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted sm:tracking-[0.16em]">{kicker}</p>
      <div className="mt-1.5 flex items-baseline gap-2">
        <span className="metric text-3xl leading-none text-ink tabular-nums">
          {primary === null ? "–" : primary.toLocaleString()}
        </span>
        {/* The unit sits in its own element, so crawlers see "144papers" unless a
            literal space is emitted between the number and the word. */}
        {primary === null ? null : " "}
        <span className="min-w-0 truncate text-xs text-muted">{unit}</span>
      </div>
      {barLabel ? (
        <>
          <div className="relative mt-2 flex flex-wrap items-baseline justify-between gap-x-1.5 gap-y-0.5">
            <span className="flex min-w-0 items-center gap-1 font-mono text-[11px] uppercase leading-tight tracking-[0.1em] text-muted">
              {barLabel}
              {barInfo ? (
                <InfoTip label={`How ${barLabel} is measured`} align={infoAlign}>
                  {barInfo}
                </InfoTip>
              ) : null}
            </span>
            <span className="metric text-xs text-ink tabular-nums">{scoreText}</span>
          </div>
          <ScoreBar score={value ?? null} />
        </>
      ) : null}
      {!barLabel && explainer ? (
        <span className="mt-2 inline-flex">
          <InfoTip label={kicker} align={infoAlign}>
            {explainer}
          </InfoTip>
        </span>
      ) : null}
      {note ? (
        <p className="mt-auto pt-2 text-xs leading-snug text-muted">{note}</p>
      ) : null}
    </div>
  );
}

/** Intuitive conference-size bands used to contextualise the Papers card. */
const SIZE_BANDS = [
  { label: "Small", max: 24, range: "under 25 papers" },
  { label: "Medium", max: 79, range: "25–79 papers" },
  { label: "Large", max: 199, range: "80–199 papers" },
  { label: "Flagship", max: Infinity, range: "200+ papers" },
] as const;

export function sizeBand(papers: number): { label: string; ratio: number; range: string } {
  const band = SIZE_BANDS.find((entry) => papers <= entry.max) ?? SIZE_BANDS[SIZE_BANDS.length - 1];
  // Bar shows the run up to the band ceiling (flagship caps at 200 for scale).
  const ceiling = band.max === Infinity ? 200 : band.max;
  return {
    label: `${band.label}`,
    ratio: Math.min(1, ceiling ? papers / ceiling : 0),
    range: band.range,
  };
}

/**
 * Unified 4-column editorial ledger. Replaces the scattered count row and the
 * two bulky openness cards. Collapses to a 2×2 grid on small screens.
 */
export function MetricStrip({
  openness,
}: {
  openness: ConferenceOpenness;
}) {
  const hostShare = openness.host_share;
  const top3 = openness.country_top3_share;
  const topJelShare = openness.top_jel_share;
  const band = sizeBand(openness.papers);

  return (
    <section
      aria-label="Edition metrics"
      className="grid grid-cols-2 divide-stone-line border-y border-stone-line sm:grid-cols-4 sm:divide-x"
    >
      <MetricCell
        kicker="Papers"
        primary={openness.papers}
        unit={openness.papers === 1 ? "paper" : "papers"}
        bar={{
          label: "Conference size",
          value: band.ratio,
          caption: band.label,
          info: <ConferenceSizeInfo papers={openness.papers} bandLabel={band.label} />,
        }}
      />
      <MetricCell
        kicker="Institutions"
        primary={openness.inst_n}
        unit={openness.inst_n === 1 ? "institution" : "institutions"}
        // Right-hand column: anchor the explainer to the right so it never
        // overflows the viewport on phones (the 2×2 grid puts it at the edge).
        infoAlign="right"
        score={{
          label: "Institutional openness",
          value: openness.institutional_openness,
          info: <InstitutionalOpennessInfo instN={openness.inst_n} hostShare={hostShare} />,
        }}
        note={
          openness.institution_top3_share !== null
            ? `Top 3 institutions: ${pct(openness.institution_top3_share, 0)}`
            : "Institution concentration not recorded"
        }
      />
      <MetricCell
        kicker="Countries"
        primary={openness.country_n}
        unit={openness.country_n === 1 ? "country" : "countries"}
        score={{
          label: "Geo openness",
          value: openness.geographic_openness,
          info: <GeographicOpennessInfo countryN={openness.country_n} top3={top3} />,
        }}
        note={top3 !== null ? `Top 3 countries: ${pct(top3, 0)}` : "Geography not recorded"}
      />
      <MetricCell
        kicker="Research fields"
        primary={openness.jel_n}
        unit="JEL sub-fields"
        infoAlign="right"
        score={{
          label: "Diversity",
          value: openness.jel_diversity,
          info: <JelDiversityInfo jelN={openness.jel_n} topJel={openness.top_jel} topShare={topJelShare} />,
        }}
        note={
          openness.top_jel
            ? `Top field: ${openness.top_jel}${topJelShare !== null ? ` (${pct(topJelShare, 0)})` : ""}`
            : "No classified papers"
        }
      />
    </section>
  );
}

/* ----------------------------------------------------------------------------
 * Explainer content — plain-language construction of each indicator.
 * ------------------------------------------------------------------------- */

const SHORT_IDX =
  "The Herfindahl–Hirschman index (HHI) is the sum of squared shares: one actor holds it all → HHI = 1; perfectly even → 1⁄N.";

function ExplainerFormula({ children }: { children: React.ReactNode }) {
  return <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-navy">{children}</p>;
}

export function InstitutionalOpennessInfo({
  instN: _instN,
  hostShare: _hostShare,
}: {
  instN?: number;
  hostShare?: number | null;
}) {
  return (
    <>
      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Institutions</p>
      <p className="mt-1 text-xs leading-relaxed text-ink">
        Institutions come from the affiliations listed in each conference programme. Only affiliations
        matched to an official ROR institution record are counted.
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        A paper counts once for each matched institution linked to its authors, so a co-authored paper
        can count for several institutions. The openness bar shows how evenly papers are spread across
        institutions: it is lower when one institution dominates and higher when papers are spread
        across many institutions.
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        The top-three figure combines the shares of the three institutions with the most papers,
        calculated among all institution-paper links.
      </p>
    </>
  );
}

export function GeographicOpennessInfo({
  countryN: _countryN,
  top3: _top3,
}: {
  countryN?: number;
  top3?: number | null;
}) {
  return (
    <>
      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Countries</p>
      <p className="mt-1 text-xs leading-relaxed text-ink">
        Countries come from the official country of each matched institution. A paper counts for every
        country represented among its authors, so a paper with authors in different countries counts
        for several countries.
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        The openness bar shows how evenly papers are spread across countries: it is lower when one
        country dominates and higher when presenters come from many countries.
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        The top-three figure combines the shares of the three countries with the most papers,
        calculated among all country-paper links. Because a paper can count for several countries,
        these shares are different from the percentage of papers linked to a country.
      </p>
    </>
  );
}

export function TopPresentingCountriesInfo() {
  return (
    <>
      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Top presenting countries</p>
      <p className="mt-1 text-xs leading-relaxed text-ink">
        Each bubble shows the share of all papers in the programme that have at least one author
        affiliated with a matched institution in that country.
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        A paper can count for more than one country when its authors come from different countries,
        so these percentages can add up to more than one hundred percent.
      </p>
    </>
  );
}

export function JelDiversityInfo({
  jelN,
  topJel,
  topShare,
}: {
  jelN: number;
  topJel: string | null;
  topShare: number | null;
}) {
  return (
    <>
      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Topic diversity</p>
      <p className="mt-1 text-xs leading-relaxed text-ink">
        How spread the classified papers are across {jelN.toLocaleString()} JEL level-2 sub-fields.
      </p>
      <ExplainerFormula>diversity = 1 − Σ fᵢ²</ExplainerFormula>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">
        fᵢ is each sub-field&rsquo;s share of classified papers. {SHORT_IDX} A high value means a
        broad, multi-topic programme; a low value means it concentrates in a few fields.
      </p>
      {topJel ? (
        <p className="mt-1 text-[11px] leading-relaxed text-muted">
          Largest sub-field: {topJel}{topShare !== null ? ` at ${pct(topShare, 0)}` : ""}.
        </p>
      ) : null}
    </>
  );
}

export function ConferenceSizeInfo({
  papers,
  bandLabel,
}: {
  papers: number;
  bandLabel: string;
}) {
  return (
    <>
      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Conference size</p>
      <p className="mt-1 text-xs leading-relaxed text-ink">
        Size band based on the {papers.toLocaleString()} papers in the programme.
      </p>
      <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-muted">
        {SIZE_BANDS.map((band) => (
          <li key={band.label} className="flex items-baseline justify-between gap-3">
            <span className={band.label === bandLabel ? "font-medium text-ink" : ""}>{band.label}</span>
            <span className={band.label === bandLabel ? "text-navy" : ""}>{band.range}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
