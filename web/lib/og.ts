export function ogImage(type: "conf" | "inst" | "jel" | "site", id: string): string {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  return `${base}/functions/v1/og-image?type=${type}&id=${encodeURIComponent(id)}`;
}
