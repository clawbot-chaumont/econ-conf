import { permanentRedirect, notFound } from "next/navigation";
import { getConferencePage } from "@/lib/data";
import { getSeriesSlugIndex } from "@/lib/slugs";
import { conferenceEditionPath } from "@/lib/urls";

/**
 * Legacy edition URL. The canonical location is the evergreen series sub-page
 * `/conferences/[series]/[year]` (consultant §1 Tier 2). This route 308s every
 * old `/conference/<editionId>` link, sitemap entry and external backlink to it
 * so ranking equity consolidates on the stable, year-in-series URL.
 */
export async function generateMetadata() {
  return { robots: { index: false, follow: true } };
}

export default async function LegacyConferenceRedirect({ params }: { params: Promise<{ editionId: string }> }) {
  const { editionId } = await params;
  const page = await getConferencePage(editionId);
  if (!page) notFound();
  const rows = await getSeriesSlugIndex();
  const match = rows.find((row) => row.series_id === page.series.series_id);
  if (match) permanentRedirect(conferenceEditionPath(match.slug, page.edition.year));
  permanentRedirect(`/conferences/?series=${encodeURIComponent(page.series.series_id)}`);
}
