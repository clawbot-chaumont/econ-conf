import Link from "next/link";
import type { Metadata } from "next";
import { repository } from "@/lib/repository";
import { getConferenceLabels, getJelLetters } from "@/lib/data";
import { NewsletterBuilder } from "@/components/NewsletterBuilder";
import { normalizePreferences, type NewsletterPreferences } from "../../../shared/newsletter";

export const metadata: Metadata = {
  title: "Newsletter — EconWIP Frontier Digest",
  description:
    "Build your personalised EconWIP newsletter: pick JEL fields, conferences, institutions, authors and keywords, choose your cadence and preview the digest.",
  alternates: { canonical: "/newsletter" },
};

type Param = string | string[] | undefined;
type SearchParams = {
  token?: Param;
  verified?: Param;
  email?: Param;
  jel_codes?: Param;
  conference_slugs?: Param;
  institution_slugs?: Param;
  author_queries?: Param;
  keywords?: Param;
  cadence?: Param;
  conference_label?: Param;
  institution_label?: Param;
};

function paramList(value: Param): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map((item) => item.trim()).filter(Boolean);
}
function paramFirst(value: Param): string | undefined {
  return paramList(value)[0];
}

export default async function NewsletterPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const manageToken = paramFirst(sp.token) || undefined;
  const initialEmail = paramFirst(sp.email) || undefined;
  const rawPrefs = {
    jel_codes: paramList(sp.jel_codes),
    conference_slugs: paramList(sp.conference_slugs),
    institution_slugs: paramList(sp.institution_slugs),
    author_queries: paramList(sp.author_queries),
    keywords: paramList(sp.keywords),
    cadence: paramFirst(sp.cadence),
  };
  const hasPrefill = Boolean(
    rawPrefs.jel_codes.length ||
      rawPrefs.conference_slugs.length ||
      rawPrefs.institution_slugs.length ||
      rawPrefs.author_queries.length ||
      rawPrefs.keywords.length ||
      rawPrefs.cadence,
  );
  const initialPreferences: NewsletterPreferences | undefined = hasPrefill
    ? normalizePreferences(rawPrefs)
    : undefined;
  const initialLabels = { conferences: {} as Record<string, string>, institutions: {} as Record<string, string> };
  const conferenceLabels = paramList(sp.conference_label);
  if (initialPreferences && conferenceLabels.length) {
    initialPreferences.conference_slugs.forEach((slug, index) => {
      const label = conferenceLabels[index] ?? conferenceLabels[0];
      if (label) initialLabels.conferences[slug] = label;
    });
  }
  const institutionLabels = paramList(sp.institution_label);
  if (initialPreferences && institutionLabels.length) {
    initialPreferences.institution_slugs.forEach((slug, index) => {
      const label = institutionLabels[index] ?? institutionLabels[0];
      if (label) initialLabels.institutions[slug] = label;
    });
  }
  const [jelLetters, counts, conferenceNameLabels] = await Promise.all([
    getJelLetters(),
    repository().getHomeCounts(),
    getConferenceLabels(),
  ]);
  const proofLine = `${counts.papers.toLocaleString("en")}+ papers across ${counts.editions.toLocaleString("en")} conference editions and ${counts.jelFields.toLocaleString("en")} JEL fields`;
  return (
    <div className="space-y-8">
      <header className="mx-auto max-w-3xl text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-terracotta">
          Newsletter invitation · EconWIP Frontier Digest
        </p>
        <h1 className="mt-2 text-balance font-serif text-4xl leading-[1.08] text-ink sm:text-[3.1rem]">
          Get new working papers, open CFPs, and programme drops straight to your inbox.
        </h1>
        <h2 className="mx-auto mt-4 max-w-2xl text-[1.02rem] font-normal leading-relaxed text-muted">
          Join the EconWIP Frontier Digest: choose the JEL fields, conferences and institutions you
          care about, pick your cadence, and we’ll send a confirmation email to lock it in. No
          account or password needed.
        </h2>
        <ol className="mx-auto mt-5 flex max-w-2xl flex-wrap items-center justify-center gap-2 text-[11px] text-muted">
          <li className="rounded-full border border-stone-line bg-paper px-3 py-1">1 · Choose what to follow</li>
          <li className="rounded-full border border-stone-line bg-paper px-3 py-1">2 · Confirm your email</li>
          <li className="rounded-full border border-stone-line bg-paper px-3 py-1">3 · Fine-tune anytime</li>
        </ol>
        <p className="mx-auto mt-4 inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-full border border-stone-line bg-paper px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
          {proofLine}
        </p>
      </header>

      <NewsletterBuilder
        jelLetters={jelLetters}
        manageToken={manageToken}
        verified={paramFirst(sp.verified) === "1"}
        initialEmail={initialEmail}
        initialPreferences={initialPreferences}
        initialLabels={initialLabels}
        conferenceLabels={conferenceNameLabels}
        sourcePage="/newsletter"
      />

      <p className="mx-auto max-w-2xl text-center text-xs leading-relaxed text-muted">
        We store only your email, your newsletter preferences and confirmation timestamps. Every email
        includes links to edit preferences or unsubscribe. See our{" "}
        <Link prefetch={false} href="/methodology/" className="text-navy hover:underline">data &amp; methodology note</Link>.
      </p>
    </div>
  );
}
