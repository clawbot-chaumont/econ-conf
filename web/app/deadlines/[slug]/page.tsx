import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getDeadlines, getJelConferences, getJelInstitutions } from "@/lib/data";
import { resolveJelSlug, getSeriesSlugIndex, getJelSlugIndex } from "@/lib/slugs";
import { createJelNamer } from "@/lib/jel";
import { getJelDescriptions } from "@/lib/data";
import { canonicalUrl, institutionPath } from "@/lib/urls";
import { getInstitutionSlugIndexOf } from "@/lib/entitySlugs";
import { institutionSlug } from "@/lib/slug";
import { breadcrumbList, dataset, itemList, jelDefinedTerm } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";
import { DeadlineTable } from "@/components/DeadlineTable";
import { PageFooter, SectionHead, Sheet } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";
import { ALERTS_ENABLED } from "@/lib/features";

export const revalidate = 600;

function nextCallMonth(closed: { cfp_deadline: string | null }[]): string | null {
  const months = closed
    .map((row) => row.cfp_deadline)
    .filter((d): d is string => Boolean(d))
    .map((d) => d.slice(5, 7));
  if (!months.length) return null;
  const counts = new Map<string, number>();
  for (const m of months) counts.set(m, (counts.get(m) ?? 0) + 1);
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return monthNames[(Number(best[0]) || 1) - 1] ?? null;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const YEAR = new Date().getUTCFullYear() + 1;
  const row = await resolveJelSlug(slug);
  if (!row) return { title: "Deadlines not found", robots: { index: false } };

  const [open, descriptions] = await Promise.all([
    getDeadlines(row.code, false, 500),
    getJelDescriptions(),
  ]);
  const name = createJelNamer(descriptions)(row.code) ?? row.name ?? row.code;
  const url = canonicalUrl(`/deadlines/${row.slug}`);
  const title = `${name} (${row.code}) Conference Deadlines ${YEAR} & Top Programmes`;
  const description = `Track ${open.length} upcoming ${name} (${row.code}) call${open.length === 1 ? "" : "s"} for papers, compare past programme sizes and see which institutions lead the field.`;

  return {
    title,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { type: "website", title, description, url },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function DeadlineFieldPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const YEAR = new Date().getUTCFullYear() + 1;
  const row = await resolveJelSlug(slug);
  if (!row) notFound();

  // Canonicalise a bare-code URL to its slug form.
  const [open, closed, conferences, institutions, descriptions, seriesSlug, jelSlug] = await Promise.all([
    getDeadlines(row.code, false, 500),
    getDeadlines(row.code, true, 500),
    getJelConferences(row.code, 100),
    getJelInstitutions(row.code, 20),
    getJelDescriptions(),
    getSeriesSlugIndex(),
    getJelSlugIndex(),
  ]);

  const nameFor = createJelNamer(descriptions);
  const name = nameFor(row.code) ?? row.name ?? row.code;
  const seriesSlugById = new Map(seriesSlug.map((r) => [r.series_id, r.slug]));
  const instSlugById = await getInstitutionSlugIndexOf();
  const jelSlugByCode = new Map(jelSlug.map((r) => [r.code, r.slug]));
  const seriesHref = (id: string) => `/conferences/${seriesSlugById.get(id) ?? id}/`;
  const jelHref = (code: string) => {
    const l2 = code.slice(0, code.length >= 2 ? 2 : 1);
    const s = jelSlugByCode.get(code) ?? jelSlugByCode.get(l2);
    return s ? `/deadlines/${s}` : null;
  };

  const closedPast = closed.filter((r) => r.days_until_cfp !== null && r.days_until_cfp < 0);
  const nextMonth = nextCallMonth(closedPast);
  const topConfs = [...conferences].sort((a, b) => (b.share ?? 0) - (a.share ?? 0)).slice(0, 5);
  const topConfNames = topConfs.filter((c) => (c.share ?? 0) > 0).map((c) => c.name);

  const tldr = `EconWIP tracks ${open.length} open call${open.length === 1 ? "" : "s"} for papers in ${name} (${row.code}) for the ${YEAR} cycle.${
    topConfNames.length
      ? ` Historically, the largest programmes featuring ${row.code} research are ${topConfNames.slice(0, 3).join(", ")}.`
      : ""
  }`;

  const url = canonicalUrl(`/deadlines/${row.slug}`);
  const jsonLd = graph([
    jelDefinedTerm({ code: row.code, name, url }),
    breadcrumbList([
      { name: "Home", path: "/" },
      { name: "Deadlines", path: "/deadlines" },
      { name: name, path: `/deadlines/${row.slug}` },
    ]),
    dataset({
      name: `${name} (${row.code}) conference deadlines & programmes`,
      description: tldr,
      url,
      keywords: [name, row.code, "conference deadlines", "call for papers", "economics"],
    }),
    itemList({
      name: `Top conferences for ${name} (${row.code})`,
      items: topConfs.map((c) => ({
        name: `${c.name} ${c.year}`,
        url: canonicalUrl(seriesHref(c.series_id)),
        count: c.papers,
      })),
    }),
  ]);

  return (
    <div className="space-y-10">
      <JsonLd data={jsonLd} />

      <header className="space-y-3">
        <nav aria-label="Breadcrumb" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
          <Link prefetch={false} href="/" className="hover:text-navy">Home</Link>
          <span className="px-1.5 text-stone-400">/</span>
          <Link prefetch={false} href="/deadlines" className="hover:text-navy">Deadlines</Link>
          <span className="px-1.5 text-stone-400">/</span>
          <span className="text-ink">{name}</span>
        </nav>
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-terracotta">Calls for papers · {row.code}</p>
        <h1 className="font-serif text-4xl leading-tight text-ink sm:text-5xl">
          {name} <span className="font-mono text-2xl text-navy">({row.code})</span> deadlines {YEAR}
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted">{tldr}</p>
      </header>

      {ALERTS_ENABLED ? (
        <InlineNewsletterBox
          eyebrow="Deadline alerts"
          title={`Get open ${name} CFP deadlines by email`}
          subtitle={`New calls and 14-day reminders for conferences featuring ${name} (${row.code}).`}
          buttonLabel="Notify me"
          contextLabel={`${name} (${row.code})`}
          context={{ jel_codes: [row.code] }}
          sourcePage={`/deadlines/${row.slug}`}
        />
      ) : null}

      <section>
        <SectionHead title="Open & upcoming calls" meta={`${open.length} open · ${YEAR} cycle`} />
        <DeadlineTable rows={open} seriesHref={seriesHref} jelHref={jelHref} jelLabel={nameFor} upcomingYear={YEAR} />
      </section>

      {topConfs.length ? (
        <section>
          <SectionHead
            title={`Top conferences for ${name}`}
            meta="ranked by % of programme in this field"
            description={`Answers “where does my ${row.code} paper actually fit?” — ranked by the share of each programme that is ${name}.`}
          />
          <Sheet>
            <table className="w-full text-left text-sm">
              <thead className="border-b border-stone-line bg-shelf">
                <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                  <th scope="col" className="px-4 py-3 font-normal">Conference</th>
                  <th scope="col" className="px-4 py-3 text-right font-normal">% of programme</th>
                  <th scope="col" className="px-4 py-3 text-right font-normal">Papers in {row.code}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-line">
                {topConfs.map((c) => (
                  <tr key={c.edition_id} className="hover:bg-row-hover">
                    <td className="px-4 py-3">
                      <Link prefetch={false} href={seriesHref(c.series_id)} className="text-ink hover:text-navy hover:underline">
                        {c.name} {c.year}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-right metric tabular-nums text-ink">
                      {c.share != null ? `${Math.round(c.share * 100)}%` : "–"}
                    </td>
                    <td className="px-4 py-3 text-right metric tabular-nums text-muted">{c.papers.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Sheet>
        </section>
      ) : null}

      {institutions.length ? (
        <section>
          <SectionHead title={`Institutions leading ${name}`} meta="by papers presented" />
          <div className="flex flex-wrap gap-2">
            {institutions.slice(0, 15).map((inst) => (
              <Link prefetch={false}
                key={inst.institution_id}
                href={institutionPath(instSlugById(inst.institution_id) ?? institutionSlug(inst.canonical_name))}
                className="rounded-full border border-stone-line bg-paper px-3 py-1 text-sm text-ink hover:border-navy hover:text-navy"
              >
                {inst.canonical_name} <span className="text-muted tabular-nums">· {inst.papers}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {closedPast.length ? (
        <section id="recently-closed">
          <SectionHead
            title="Recently closed"
            meta={`${closedPast.length} past calls`}
            description={
              nextMonth
                ? `Recently closed ${name} calls — expect the next cycle around ${nextMonth}.`
                : "Recently closed calls in this field."
            }
          />
          <DeadlineTable
            rows={closedPast.slice(0, 20)}
            seriesHref={seriesHref}
            jelHref={jelHref}
            jelLabel={nameFor}
            showClosed
            upcomingYear={YEAR}
          />
          {closedPast[0]?.cfp_deadline ? (
            <p className="mt-2 text-xs text-muted">
              Most recent closed call: {fmtDate(closedPast[0].cfp_deadline)}.
              {nextMonth ? ` Expect the next call around ${nextMonth}.` : ""}
            </p>
          ) : null}
        </section>
      ) : null}

      <PageFooter
        back={{ href: "/deadlines", label: "All deadlines" }}
        trailing={
          <Link prefetch={false} href={`/jel/${row.slug}/`} className="text-navy hover:underline">
            {name} research hub →
          </Link>
        }
      />
    </div>
  );
}
