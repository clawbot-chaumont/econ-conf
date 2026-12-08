import Link from "next/link";

export function Footer() {
  return (
    <footer className="border-t border-stone-line bg-canvas">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-5 py-10 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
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
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <Link href="/jel" className="hover:text-navy">Research fields</Link>
          <Link href="/institutions" className="hover:text-navy">Institutions</Link>
          <Link href="/conferences" className="hover:text-navy">Conferences</Link>
        </div>
      </div>
    </footer>
  );
}
