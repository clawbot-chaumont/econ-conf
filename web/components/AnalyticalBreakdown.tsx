import { pct } from "@/lib/format";
import type { JelProfileRow, TopInstitution } from "@/lib/types";
import type { RankedBarItem } from "@/components/RankedBarList";
import { FocusGrid, RankedBarList } from "@/components/RankedBarList";

/**
 * Institutions are ranked by papers, but long single-paper tails add noise and
 * inflate the panel. Keep the meaningful head — every row with ≥ 2 papers — then
 * pad up to a tidy minimum with the top 1-paper rows so the list never looks
 * abruptly truncated.
 */
function capInstitutions(rows: TopInstitution[]): { shown: TopInstitution[]; hidden: number } {
  const minRows = 6;
  const multi = rows.filter((row) => row.papers >= 2);
  if (multi.length >= minRows) {
    return { shown: multi, hidden: rows.length - multi.length };
  }
  const keep = Math.max(minRows, multi.length);
  return { shown: rows.slice(0, keep), hidden: Math.max(0, rows.length - keep) };
}

/**
 * Two-column analytical breakdown: top presenting institutions on the left,
 * top research topics (JEL level 2) on the right. Both panels share the same
 * `RankedBarList` geometry via `FocusGrid`, so their rows and footers align
 * across the center hairline. A row click opens the institution / field page.
 */
export function AnalyticalBreakdown({
  institutions,
  jelProfile,
  jelNameFor,
  classified,
  titleInstitutions = "Top presenting institutions",
  subtitleInstitutions = "By papers presented",
  titleJel = "Main research topics (JEL level 2)",
  subtitleJel = "By classified papers",
}: {
  institutions: TopInstitution[];
  jelProfile: JelProfileRow[];
  jelNameFor?: (code: string) => string | null;
  classified: number;
  titleInstitutions?: string;
  subtitleInstitutions?: string;
  titleJel?: string;
  subtitleJel?: string;
}) {
  const instShown = capInstitutions(institutions).shown;

  const instItems: RankedBarItem[] = instShown.map((row) => {
    const valueLabel = pct(row.share, 0);
    return {
      id: row.institution_id,
      label: row.canonical_name,
      country: row.country,
      value: row.papers,
      formattedValue: `${row.papers.toLocaleString()} (${valueLabel})`,
      href: `/institution/${row.institution_id}`,
      tooltip: `${row.canonical_name} · ${row.papers.toLocaleString()} papers (${valueLabel})`,
    };
  });

  const jelItems: RankedBarItem[] = jelProfile
    .filter((row) => row.jel_level2)
    .sort((a, b) => b.papers - a.papers)
    .slice(0, 10)
    .map((row) => {
      const code = row.jel_level2 as string;
      const share = classified ? row.papers / classified : 0;
      const valueLabel = pct(share, 0);
      const name = jelNameFor?.(code) ?? null;
      return {
        id: code,
        code,
        label: name ?? `JEL ${code}`,
        value: row.papers,
        formattedValue: `${row.papers.toLocaleString()} (${valueLabel})`,
        href: `/jel/${code}`,
        tooltip: `${name ?? `JEL ${code}`} · ${row.papers.toLocaleString()} papers (${valueLabel})`,
      };
    });

  return (
    <FocusGrid
      left={
        <RankedBarList
          title={titleInstitutions}
          subtitle={subtitleInstitutions}
          metricLabel="papers · share"
          items={instItems}
          scaleMode="max"
          maxItems={10}
          empty="No matched institutions recorded."
        />
      }
      right={
        <RankedBarList
          title={titleJel}
          subtitle={subtitleJel}
          metricLabel="papers · share"
          items={jelItems}
          scaleMode="max"
          maxItems={10}
          empty="No classified papers recorded."
        />
      }
    />
  );
}
