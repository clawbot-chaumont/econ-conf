import Link from "next/link";

/**
 * Site footer: identity, developer credit, and the destination links that do
 * not belong in the primary nav — chiefly "Submit a conference". On phones it
 * reserves room under the fixed bottom tab bar (and the home indicator) so the
 * last line is never hidden.
 */
export function Footer() {
  return (
    <footer className="border-t border-stone-line bg-canvas pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-0">
      <div className="mx-auto w-full max-w-6xl px-4 py-10 text-sm text-muted sm:px-5">
        <div className="grid gap-8 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <div className="font-serif text-base text-ink">EconWIP · Economics Work in Progress</div>
            <p className="mt-1 max-w-md">
              A database of research papers presented at economics conferences.
            </p>
            <p className="mt-2">
              Developed by{" "}
              <a
                href="https://www.linkedin.com/in/antoinebaena/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-navy underline decoration-navy/40 underline-offset-2 hover:decoration-navy"
              >
                Antoine Baena ↗
              </a>
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:items-end sm:text-right">
            <Link prefetch={false}
              href="/submit/"
              className="inline-flex items-center gap-1.5 self-start rounded-md bg-navy px-3.5 py-2 text-sm font-medium text-white transition hover:bg-accent-strong sm:self-end"
            >
              Submit a conference <span aria-hidden>→</span>
            </Link>
            <nav aria-label="Footer" className="flex flex-col gap-y-2 sm:items-end">
              <div className="flex flex-wrap items-center gap-x-2">
                <Link prefetch={false} href="/methodology/" className="hover:text-navy">
                  Methodology
                </Link>
                <span aria-hidden className="text-stone-400">·</span>
                <Link prefetch={false} href="/newsletter/" className="hover:text-navy">
                  Newsletter
                </Link>
              </div>
              <div className="flex flex-wrap items-center gap-x-2">
                <Link prefetch={false} href="/mentions-legales/" className="hover:text-navy">
                  Legal notice
                </Link>
                <span aria-hidden className="text-stone-400">·</span>
                <Link prefetch={false} href="/politique-de-confidentialite/" className="hover:text-navy">
                  Privacy policy
                </Link>
              </div>
            </nav>
          </div>
        </div>
      </div>
    </footer>
  );
}
