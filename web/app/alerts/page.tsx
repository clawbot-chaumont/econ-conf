import { redirect } from "next/navigation";

/** Legacy /alerts entry point: token links keep working via /preferences. */
export default async function AlertsRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (typeof value === "string" && value) params.set(key, value);
  }
  const qs = params.toString();
  const target = sp.token ? "/preferences" : "/newsletter";
  redirect(`${target}${qs ? `?${qs}` : ""}`);
}
