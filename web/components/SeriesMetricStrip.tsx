import { pct } from "@/lib/format";
import {
  ConferenceSizeInfo,
  GeographicOpennessInfo,
  InstitutionalOpennessInfo,
  JelDiversityInfo,
  MetricCell,
  sizeBand,
} from "@/components/MetricStrip";
import type { SeriesAggregates } from "@/lib/types";

export function SeriesMetricStrip({
  aggregates,
}: {
  aggregates: SeriesAggregates;
}) {
  const { editionCount, papersAvg, institutionTotal, countryTotal, jelTotal, openness } = aggregates;
  const band = sizeBand(papersAvg);
  const editions = editionsWord(editionCount);

  return (
    <section
      aria-label="Series metrics"
      className="grid grid-cols-2 divide-stone-line border-y border-stone-line sm:grid-cols-4 sm:divide-x"
    >
      <MetricCell
        kicker="Papers"
        primary={papersAvg}
        unit="papers / edition"
        bar={{
          label: "Conference size",
          value: band.ratio,
          caption: band.label,
          info: <ConferenceSizeInfo papers={papersAvg} bandLabel={band.label} />,
        }}
        note={`Average over ${editionCount.toLocaleString()} published ${editions}`}
      />
      <MetricCell
        kicker="Institutions"
        primary={institutionTotal}
        unit="institutions"
        infoAlign="right"
        score={
          openness
            ? {
                label: "Openness",
                value: openness.institutional_openness,
                info: (
                  <InstitutionalOpennessInfo
                    instN={institutionTotal}
                    hostShare={openness.host_share}
                  />
                ),
              }
            : undefined
        }
        note={
          openness
            ? opennessLabel(openness.institutional_openness, openness.host_share)
            : `Sum of unique institutions across ${editions}`
        }
      />
      <MetricCell
        kicker="Countries"
        primary={countryTotal}
        unit="countries"
        score={
          openness
            ? {
                label: "Geo openness",
                value: openness.geographic_openness,
                info: (
                  <GeographicOpennessInfo
                    countryN={countryTotal}
                    top3={openness.country_top3_share}
                  />
                ),
              }
            : undefined
        }
        note={
          openness?.country_top3_share != null
            ? `Top 3 countries: ${pct(openness.country_top3_share, 0)}`
            : `Sum of unique countries across ${editions}`
        }
      />
      <MetricCell
        kicker="Research fields"
        primary={jelTotal}
        unit="JEL sub-fields"
        infoAlign="right"
        score={
          openness
            ? {
                label: "Diversity",
                value: openness.jel_diversity,
                info: (
                  <JelDiversityInfo
                    jelN={jelTotal}
                    topJel={openness.top_jel}
                    topShare={openness.top_jel_share}
                  />
                ),
              }
            : undefined
        }
        note={
          openness?.top_jel
            ? `Top field: ${openness.top_jel}${openness.top_jel_share != null ? ` (${pct(openness.top_jel_share, 0)})` : ""}`
            : `Sum of unique JEL sub-fields across ${editions}`
        }
      />
    </section>
  );
}

function editionsWord(count: number): string {
  return count === 1 ? "edition" : "editions";
}

function opennessLabel(score: number | null | undefined, hostShare: number | null): string {
  const note =
    hostShare !== null && hostShare >= 0.01 ? `Host share: ${pct(hostShare, 0)} · ` : "";
  if (score === null || score === undefined) return `${note}Not measurable`;
  if (score >= 0.9) return `${note}Broadly open`;
  if (score >= 0.75) return `${note}Fairly open`;
  if (score >= 0.5) return `${note}Somewhat concentrated`;
  return `${note}Highly concentrated`;
}
