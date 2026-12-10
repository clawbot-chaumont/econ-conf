import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { resolveSeriesSlug } from "@/lib/slugs";
import { getSeriesHub, getJelDescriptions } from "@/lib/data";
import { createJelNamer } from "@/lib/jel";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES, DEFAULT_OG_IMAGE_URL } from "@/lib/metadata";
import { breadcrumbList, dataset, itemList } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";
import { StatusBadge } from "@/components/StatusBadge";
import { countdown, fmtDate, fmtDateRange } from "@/lib/format";
import { PageFooter, SectionHead, Sheet } from "@/components/ui";

export const revalidate = 600;

const YEAR_NOW = new Date().getUTCFullYear();
const upcomingYear = YEAR_NOW + 1;

export async function generateMetadata({ params }: { params: Promise<{ series: string }> }): Promise<Metadata> {
  const { series: slug } = await params;
  const row = await resolveSeriesSlug(slug);
  if (!row) return { title: "Conference not found", robots: { index: false } };
  const hub = await getSeriesHub(row.series_id);
  if (!hub?.series) return { title: "Conference not found", robots: { index: false } };

  const url = canonicalUrl(`/conferences/${row.slug}`);
  const active = hub.editions.find((e) => e.cfp_deadline && new Date(e.cfp_deadline) >= new Date());
  const latest = hub.editions.find((e) => e.papers > 0);
  const editionsSpan = hub.editions.length
    ? `${Math.min(...hub.editions.map((e) => e.year))}–${Math.max(...hub.editions.map((e) => e.year))}`
    : "";

  const title = `${row.name} ${upcomingYear} call for papers, programme & topics`;
  const description = [
    active
      ? `${row.name} ${active.year} ${active.cfp_deadline ? `submission deadline ${fmtDate(active.cfp_deadline)}` : "call for papers"}.`
      : `Call for papers, programme and research topics for ${row.name}.`,
    latest ? `Latest published programme: ${latest.papers.toLocaleString()} papers.` : "",
    editionsSpan ? `Editions on record ${editionsSpan}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    title,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { type: "website", title, description, url, images: DEFAULT_OG_IMAGES },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [DEFAULT_OG_IMAGE_URL],
    },
  };
}

export default async function SeriesHubPage({ params }: { params: Promise<{ series: string }> }) {
  const { series: slug } = await params;
  const row = await resolveSeriesSlug(slug);
  if (!row) notFound();
  const [hub, descriptions] = await Promise.all([getSeriesHub(row.series_id), getJelDescriptions()]);
  if (!hub?.series) notFound();

  const nameFor = createJelNamer(descriptions);
  const editionsWithProgram = hub.editions.filter((e) => e.papers > 0).sort((a, b) => a.year - b.year);
  const active = hub.editions
    .filter((e) => e.cfp_deadline && new Date(e.cfp_deadline) >= new Date())
    .sort((a, b) => (a.cfp_deadline ?? "").localeCompare(b.cfp_deadline ?? ""))[0];
  const latestProgram = [...editionsWithProgram].reverse()[0] ?? null;
  const latestEdition = [...hub.editions].sort((a, b) => b.year - a.year)[0] ?? null;

  const editionHref = (year: number) => `/conferences/${row.slug}/${year}`;
  const selfUrl = canonicalUrl(`/conferences/${row.slug}`);
  const editionsSpan = hub.editions.length
    ? `${Math.min(...hub.editions.map((e) => e.year))}–${Math.max(...hub.editions.map((e) => e.year))}`
    : null;

  // Rising JEL codes: compare the first and last programmes' top JEL sets.
  const firstJel = new Set(editionsWithProgram[0]?.top_jels ?? []);
  const risingJel = (latestProgram?.top_jels ?? []).filter((code) => !firstJel.has(code));

  const maxPapers = Math.max(1, ...editionsWithProgram.map((e) => e.papers));
  const topInstitutions = hub.top_institutions.slice(0, 10);

  const tldr = `${row.name}${editionsSpan ? ` has ${hub.editions.length} edition${hub.editions.length === 1 ? "" : "s"} on EconWIP (${editionsSpan})` : ""}.${
    active ? ` The next call${active.cfp_deadline ? ` closes ${fmtDate(active.cfp_deadline)}` : ""} for the ${active.year} edition.` : ""
  }${latestProgram ? ` Its largest programme carried ${latestProgram.papers.toLocaleString()} papers from ${latestProgram.institutions.toLocaleString()} institutions.` : ""}`;

  const jsonLd = graph([
    breadcrumbList([
      { name: "Home", path: "/" },
      { name: "Conferences", path: "/conferences" },
      { name: row.name, path: `/conferences/${row.slug}` },
    ]),
    dataset({
      name: `${row.name} conference programme archive`,
      description: tldr,
      url: selfUrl,
      temporalCoverage: editionsSpan ?? null,
      keywords: [row.name, row.short_name, "conference", "call for papers", "programme"],
    }),
    itemList({
      name: `${row.name} editions`,
      items: hub.editions.map((e) => ({
        name: `${row.name} ${e.year}`,
        url: canonicalUrl(editionHref(e.year)),
        count: e.papers || undefined,
      })),
    }),
  ]);

  return (
    <div className="space-y-10">
      <JsonLd data={jsonLd} />

      <header className="space-y-3">
        <nav aria-label="Breadcrumb" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
          <Link href="/" className="hover:text-navy">Home</Link>
          <span className="px-1.5 text-stone-400">/</span>
          <Link href="/conferences" className="hover:text-navy">Conferences</Link>
          <span className="px-1.5 text-stone-400">/</span>
          <span className="text-ink">{row.name}</span>
        </nav>
        <h1 className="font-serif text-4xl leading-tight text-ink sm:text-5xl">{row.name}</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted">{tldr}</p>
      </header>

      {active ? (
        <section className="border-l-[3px] border-emerald-flag bg-emerald-flag-soft/60 px-4 py-3.5 sm:px-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-emerald-flag">Open call</p>
          <p className="mt-1 text-sm text-ink">
            {row.name} {active.year} call for papers
            {active.cfp_deadline ? (
              <>
                {" "}
                closes <span className="metric text-ink">{fmtDate(active.cfp_deadline)}</span>
                {active.days_until_cfp !== null ? ` (${countdown(active.days_until_cfp)})` : ""}
              </>
            ) : (
              " — deadline TBA"
            )}
            {" · "}
            <Link href={editionHref(active.year)} className="text-navy hover:underline">
              View {active.year} edition →
            </Link>
          </p>
        </section>
      ) : null}

      {editionsWithProgram.length ? (
        <section>
          <SectionHead
            title="Programme size by edition"
            meta={`${editionsWithProgram.length} editions with a published programme`}
            description="How many papers each programme carried — the trend behind the series."
          />
          <Sheet>
            <table className="w-full text-left text-sm">
              <thead className="border-b border-stone-line bg-shelf">
                <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                  <th scope="col" className="px-4 py-3 font-normal">Edition</th>
                  <th scope="col" className="px-4 py-3 text-right font-normal">Papers</th>
                  <th scope="col" className="px-4 py-3 text-right font-normal">Institutions</th>
                  <th scope="col" className="px-4 py-3 font-normal">Top topics (JEL)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-line">
                {editionsWithProgram
                  .slice()
                  .reverse()
                  .map((e) => (
                    <tr key={e.edition_id} className="hover:bg-row-hover">
                      <td className="px-4 py-3">
                        <Link href={editionHref(e.year)} className="text-ink hover:text-navy hover:underline">
                          {e.year}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className="metric tabular-nums text-ink">{e.papers.toLocaleString()}</span>
                        <div className="ml-auto mt-1 h-[3px] w-24 bg-track" aria-hidden>
                          <div className="h-full bg-navy" style={{ width: `${(e.papers / maxPapers) * 100}%` }} />
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right metric tabular-nums text-muted">{e.institutions.toLocaleString()}</td>
                      <td className="px-4 py-3">
                        <span className="text-muted">{e.top_jels.map((c) => nameFor(c) ?? c).join(", ") || "–"}</span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </Sheet>
          {risingJel.length ? (
            <p className="mt-2 text-xs text-muted">
              Rising topics in the latest programme:{" "}
              {risingJel.map((c) => nameFor(c) ?? c).join(", ")}.
            </p>
          ) : null}
        </section>
      ) : null}

      {topInstitutions.length ? (
        <section>
          <SectionHead title="Where presenters come from" meta="top institutions across all editions" />
          <div className="flex flex-wrap gap-2">
            {topInstitutions.map((inst) => (
              <Link
                key={inst.institution_id}
                href={`/institution/${inst.institution_id}`}
                className="rounded-full border border-stone-line bg-paper px-3 py-1 text-sm text-ink hover:border-navy hover:text-navy"
              >
                {inst.canonical_name} <span className="text-muted tabular-nums">· {inst.papers}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      <section>
        <SectionHead title="Editions" meta={`${hub.editions.length} on record`} />
        <ul className="divide-y divide-stone-line border-y border-stone-line">
          {hub.editions.map((e) => (
            <li key={e.edition_id}>
              <Link href={editionHref(e.year)} className="group flex flex-wrap items-baseline justify-between gap-2 py-3">
                <span className="flex items-baseline gap-2">
                  <span className="metric text-lg text-ink group-hover:text-navy">{e.year}</span>
                  <span className="text-sm text-muted">
                    {[e.city, e.country].filter(Boolean).join(", ") || "Location TBA"}
                    {e.start_date ? ` · ${fmtDateRange(e.start_date, e.end_date)}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {e.cfp_status ? <StatusBadge status={e.cfp_status as "confirmed" | "estimated" | "tba"} verifiedAt={e.cfp_verified_at} /> : null}
                  <span className="font-mono text-[11px] text-muted tabular-nums">
                    {e.papers > 0 ? `${e.papers.toLocaleString()} papers` : "no programme yet"}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {latestProgram ? (
        <p className="text-sm text-muted">
          Most recent published programme:{" "}
          <Link href={editionHref(latestProgram.year)} className="text-navy hover:underline">
            {latestProgram.year} ({latestProgram.papers.toLocaleString()} papers)
          </Link>
          {latestEdition && latestEdition.year !== latestProgram.year ? (
            <>
              {" "}· latest edition on record:{" "}
              <Link href={editionHref(latestEdition.year)} className="text-navy hover:underline">
                {latestEdition.year}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}

      <PageFooter back={{ href: "/conferences", label: "All conferences" }} />
    </div>
  );
}
