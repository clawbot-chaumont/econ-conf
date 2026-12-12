import { notFound, permanentRedirect } from "next/navigation";
import { resolveInstitutionSlug } from "@/lib/entitySlugs";
import { institutionPath } from "@/lib/urls";

/**
 * Legacy institution URL (`/institution/<slug>/<ror_id>`). The canonical
 * location is now the single-segment `/institution/<slug>`. This 2-segment route
 * 308s old links (keywords + ROR id last) to the canonical form, preserving any
 * filter query.
 */
export async function generateMetadata() {
  return { robots: { index: false, follow: true } };
}

export default async function LegacyInstitutionRedirect({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const entry = (await resolveInstitutionSlug(id)) ?? (await resolveInstitutionSlug(slug));
  if (!entry) notFound();
  permanentRedirect(institutionPath(entry.slug));
}
