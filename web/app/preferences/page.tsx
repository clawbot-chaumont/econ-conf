import Link from "next/link";
import type { Metadata } from "next";
import { getConferenceLabels, getJelLetters } from "@/lib/data";
import { NewsletterBuilder } from "@/components/NewsletterBuilder";

export const metadata: Metadata = {
  title: "Newsletter preferences",
  robots: { index: false, follow: false },
};

export default async function PreferencesPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; verified?: string }>;
}) {
  const sp = await searchParams;
  const token = sp.token?.trim();
  if (!token) {
    return (
      <div className="mx-auto max-w-xl space-y-4 py-16 text-center">
        <h1 className="font-serif text-2xl text-ink">Newsletter preferences</h1>
        <p className="text-sm text-muted">This page needs a personal preferences link from one of our emails.</p>
        <Link prefetch={false} href="/newsletter/" className="text-sm text-navy hover:underline">Build a newsletter →</Link>
      </div>
    );
  }
  const [jelLetters, conferenceLabels] = await Promise.all([getJelLetters(), getConferenceLabels()]);
  return (
    <div className="space-y-8">
      <header className="mx-auto max-w-3xl text-center">
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-terracotta">Newsletter</p>
        <h1 className="mt-1 font-serif text-4xl leading-tight text-ink sm:text-5xl">Your newsletter preferences</h1>
        <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-muted">
          Add or remove JEL fields, conferences, institutions, authors, keywords or change your cadence.
          No account needed — this personal link is your key.
        </p>
      </header>
      <NewsletterBuilder
        jelLetters={jelLetters}
        manageToken={token}
        verified={sp.verified === "1"}
        conferenceLabels={conferenceLabels}
        sourcePage="/preferences"
      />
    </div>
  );
}
