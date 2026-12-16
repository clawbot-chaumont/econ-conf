import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Subscription confirmed",
  robots: { index: false, follow: false },
};

export default function ConfirmedPage() {
  return (
    <div className="mx-auto max-w-xl space-y-4 py-16 text-center">
      <h1 className="text-2xl text-ink">You&apos;re subscribed</h1>
      <p className="text-muted">
        Thanks for confirming. Your EconWIP Frontier Digest is now live.
        You can edit or remove your newsletter preferences any time via the links in every email.
      </p>
      <p className="text-sm">
        <Link prefetch={false} href="/newsletter" className="text-navy hover:underline">
          Build or edit your newsletter →
        </Link>
      </p>
    </div>
  );
}
