import Link from "next/link";
import type { Metadata } from "next";
import { repository } from "@/lib/repository";
import { getJelLetters } from "@/lib/data";
import { NewsletterBuilder } from "@/components/NewsletterBuilder";

export const metadata: Metadata = {
  title: "Newsletter — EconWIP Frontier Digest",
  description:
    "Build your personalised EconWIP newsletter: pick JEL fields, conferences, institutions, authors and keywords, choose your cadence and preview the digest.",
  alternates: { canonical: "/newsletter" },
};

type SearchParams = { token?: string; verified?: string; email?: string };

export default async function NewsletterPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const manageToken = sp.token?.trim() || undefined;
  const initialEmail = sp.email?.trim() || undefined;
  const [jelLetters, counts] = await Promise.all([getJelLetters(), repository().getHomeCounts()]);
  const proofLine = `${counts.papers.toLocaleString("en")}+ papers across ${counts.editions.toLocaleString("en")} conference editions and ${counts.jelFields.toLocaleString("en")} JEL fields`;
  return (
    <div className="space-y-8">
      <header className="mx-auto max-w-3xl text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-terracotta">Newsletter</p>
        <h1 className="mt-2 text-balance font-serif text-4xl leading-[1.08] text-ink sm:text-[3.1rem]">
          Get new working papers, open CFPs, and programme drops straight to your inbox.
        </h1>
        <h2 className="mx-auto mt-4 max-w-2xl text-[1.02rem] font-normal leading-relaxed text-muted">
          Subscribe to a personalised EconWIP newsletter tailored to your exact JEL fields, tracked
          conferences, institutions, and authors.
        </h2>
        <p className="mx-auto mt-4 inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-full border border-stone-line bg-paper px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
          {proofLine}
        </p>
      </header>

      <NewsletterBuilder
        jelLetters={jelLetters}
        manageToken={manageToken}
        verified={sp.verified === "1"}
        initialEmail={initialEmail}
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
