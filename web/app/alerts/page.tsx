import Link from "next/link";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { getInstitutionOptions, getJelLevel2Options } from "@/lib/data";
import { AlertSignup } from "@/components/AlertSignup";
import { ALERTS_ENABLED } from "@/lib/features";

export const metadata: Metadata = {
  title: "Deadline alerts",
  description:
    "Get a 14-day reminder before the submission deadline for the conference series and JEL fields you follow.",
};

type SearchParams = { jels?: string; series?: string; confs?: string; q?: string; institution?: string };

function splitList(value: string | undefined): string[] {
  if (!value) return [];
  return [...new Set(value.split(/[,;\s]+/).map((item) => item.trim()).filter(Boolean))];
}

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  // Feature gated: while alerts are not live, the page must be inert even if a
  // visitor navigates to /alerts directly. Nothing is fetched or submitted.
  if (!ALERTS_ENABLED) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 py-16 text-center">
        <h1 className="text-2xl text-ink">Deadline alerts aren&apos;t available yet</h1>
        <p className="text-muted">
          This feature is not live. In the meantime, browse{" "}
          <Link href="/#deadlines" className="text-navy hover:underline">
            upcoming deadlines
          </Link>{" "}
          or{" "}
          <Link href="/jel" className="text-navy hover:underline">
            explore JEL topics
          </Link>
          .
        </p>
      </div>
    );
  }

  const sp = await searchParams;
  const jels = splitList(sp.jels ?? sp.q).map((code) => code.toUpperCase());
  const series = splitList(sp.series ?? sp.confs).map((code) => code.trim());
  const institutionId = sp.institution?.trim() || undefined;

  const [jelOptions, institutionOptions, institutionResult] = await Promise.all([
    getJelLevel2Options(),
    getInstitutionOptions(),
    institutionId
      ? supabase()
          .from("mv_institution_summary")
          .select("institution_id, canonical_name")
          .eq("institution_id", institutionId)
          .maybeSingle()
      : Promise.resolve(null),
  ]);
  const institutionName = (
    institutionResult?.data as { canonical_name: string } | null
  )?.canonical_name;

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <header>
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-terracotta">Deadlines</p>
        <h1 className="mt-2 text-3xl text-ink">Submission-deadline alerts</h1>
        <p className="mt-2 text-muted">
          One email, two weeks before the CFP deadline, for the conference series and JEL fields you
          follow. Double opt-in, one-click unsubscribe, no account required.
        </p>
      </header>

      {jels.length || series.length || institutionName ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-line bg-paper px-4 py-3 text-sm">
          <span className="text-muted">Prefilled:</span>
          {jels.map((code) => (
            <span key={`j-${code}`} className="rounded-full bg-accent-soft px-2.5 py-1 font-mono text-xs text-navy">
              {code}
            </span>
          ))}
          {series.map((code) => (
            <span key={`s-${code}`} className="rounded-full bg-terracotta-soft px-2.5 py-1 font-mono text-xs text-terracotta">
              {code}
            </span>
          ))}
          {institutionName ? (
            <span className="rounded-full bg-teal-soft px-2.5 py-1 text-xs text-teal">
              {institutionName}
            </span>
          ) : null}
        </div>
      ) : null}

      <AlertSignup
        defaultJels={jels}
        defaultConfs={series}
        defaultInstitutionId={institutionName ? institutionId : undefined}
        defaultInstitutionName={institutionName ?? undefined}
        jelOptions={jelOptions}
        institutionOptions={institutionOptions}
      />

      <div className="space-y-2 text-xs text-muted">
        <p>
          We store only your email address, the series/JEL filters you choose, and a confirmation
          timestamp. Every email includes an unsubscribe link that removes the record immediately.
        </p>
        <p>
          Prefer to browse first? See{" "}
          <Link href="/#deadlines" className="text-navy hover:underline">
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
