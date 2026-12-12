import Link from "next/link";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { getInstitutionSlugIndex } from "@/lib/entitySlugs";
import { getJelLetters } from "@/lib/data";
import { AlertSignup } from "@/components/AlertSignup";

export const metadata: Metadata = {
  title: "Email alerts",
  description:
    "Follow institutions and JEL fields and get a reminder before matching economics conference submission deadlines. Double opt-in, one-click unsubscribe.",
};

type SearchParams = {
  token?: string;
  institution?: string;
  institution_slug?: string;
  jel?: string;
  verified?: string;
};

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const manageToken = sp.token?.trim() || undefined;
  const jelLetters = await getJelLetters();

  // Optional pre-seed from an institution page link (/alerts?institution_slug=mit
  // or ?institution=<id>) or a JEL letter (?jel=G).
  let defaultInstitutionIds: string[] = [];
  let defaultInstitutionNames: { id: string; name: string }[] = [];
  const instId = sp.institution?.trim();
  const instSlug = sp.institution_slug?.trim();
  if (instId || instSlug) {
    let resolvedId = instId;
    if (!resolvedId && instSlug) {
      const entry = (await getInstitutionSlugIndex()).find((row) => row.slug === instSlug);
      resolvedId = entry?.id;
    }
    if (resolvedId) {
      const { data } = await supabase()
        .from("institution")
        .select("institution_id, canonical_name")
        .eq("institution_id", resolvedId)
        .maybeSingle();
      if (data) {
        defaultInstitutionIds = [data.institution_id as string];
        defaultInstitutionNames = [{ id: data.institution_id as string, name: data.canonical_name as string }];
      }
    }
  }
  const defaultJelLetters = sp.jel ? [sp.jel.trim().toUpperCase()] : [];

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-terracotta">Alerts</p>
        <h1 className="mt-2 text-3xl text-ink">
          {manageToken ? "Manage your alerts" : "Email alerts for institutions and JEL fields"}
        </h1>
        <p className="mt-2 text-muted">
          Follow the institutions and research fields you care about. We email a reminder two weeks
          before a matching economics conference CFP deadline. Double opt-in, one-click unsubscribe,
          no account required.
        </p>
      </header>

      {manageToken && sp.verified ? (
        <p className="rounded-lg border border-teal/30 bg-teal-soft px-4 py-3 text-sm text-teal">
          Subscription confirmed. You can adjust your preferences below.
        </p>
      ) : null}

      <AlertSignup
        jelLetters={jelLetters}
        defaultJelLetters={defaultJelLetters}
        defaultInstitutionIds={defaultInstitutionIds}
        defaultInstitutionNames={defaultInstitutionNames}
        manageToken={manageToken}
        sourcePage="/alerts"
      />

      <div className="space-y-2 text-xs text-muted">
        <p>
          We store only your email address, the institutions and JEL fields you choose, and a
          confirmation timestamp. Every email includes a link to edit preferences or unsubscribe,
          which removes your record immediately. See our{" "}
          <Link href="/methodology" className="text-navy hover:underline">
            data &amp; methodology note
          </Link>
          .
        </p>
        <p>
          Prefer to browse first? See{" "}
          <Link href="/deadlines" className="text-navy hover:underline">
            upcoming deadlines
          </Link>{" "}
          or{" "}
          <Link href="/jel" className="text-navy hover:underline">
            explore JEL topics
          </Link>
          .
        </p>
      </div>
    </div>
  );
}
