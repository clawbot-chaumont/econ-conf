import type { ReactNode } from "react";
import { permanentRedirect } from "next/navigation";
import { resolveJelSlug } from "@/lib/slugs";

/**
 * Canonicalises the JEL slug before the page (and its `loading.tsx` Suspense
 * boundary) streams, so a bare code (`/jel/G23`) or a drifted slug gets a real
 * 308 instead of a client-side meta-refresh. The page itself also guards, but by
 * then the shell may already have flushed.
 */
export default async function JelSlugLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const resolved = await resolveJelSlug(slug);
  if (resolved && decodeURIComponent(slug).toLowerCase() !== resolved.slug) {
    permanentRedirect(`/jel/${resolved.slug}/`);
  }
  return children;
}
