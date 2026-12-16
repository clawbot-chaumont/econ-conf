import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Unsubscribed",
  robots: { index: false, follow: false },
};

export default function UnsubscribedPage() {
  return (
    <div className="mx-auto max-w-xl space-y-4 py-16 text-center">
      <h1 className="text-2xl text-ink">You&apos;ve been unsubscribed</h1>
      <p className="text-muted">
        We&apos;ve removed you from the EconWIP newsletter and you won&apos;t receive further emails.
        Changed your mind? You can{" "}
        <Link prefetch={false} href="/newsletter" className="text-navy hover:underline">
          set up a newsletter again
        </Link>{" "}
        any time.
      </p>
      <p className="text-sm">
        <Link prefetch={false} href="/deadlines" className="text-navy hover:underline">
          Browse upcoming deadlines →
        </Link>
      </p>
    </div>
  );
}
