/**
 * Instant loading state for JEL drill-downs. Drilling into a sub-field is a real
 * route change, so the destination route is dynamic (no pre-rendered HTML). This
 * boundary shows immediately on click instead of leaving the previous page on
 * screen — which previously read as "nothing happened" — and it also makes the
 * default (non-blocking) prefetch useful for these links.
 */
export default function Loading() {
  const line = "h-4 animate-pulse rounded-sm bg-stone-line/70";

  return (
    <div className="space-y-8" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading topic…</span>

      <header className="space-y-4">
        <div className={`${line} h-3 w-64`} />
        <div className={`${line} h-10 w-2/3 max-w-md`} />
        <div className={`${line} h-3 w-full max-w-prose`} />
        <div className="grid grid-cols-2 border-y border-stone-line sm:grid-cols-2">
          {[0, 1, 2].map((index) => (
            <div key={index} className="space-y-2 px-4 py-4">
              <div className={`${line} h-2.5 w-16`} />
              <div className={`${line} h-7 w-24`} />
            </div>
          ))}
        </div>
      </header>

      <section className="space-y-3">
        <div className={`${line} h-3 w-28`} />
        <div className="flex flex-wrap gap-1.5">
          {[72, 96, 64, 112, 84, 104, 68].map((width, index) => (
            <div
              key={index}
              className="h-6 animate-pulse rounded-sm border border-stone-line bg-paper"
              style={{ width }}
            />
          ))}
        </div>
      </section>

      <div className="grid gap-6 sm:grid-cols-2">
        {[0, 1].map((column) => (
          <div key={column} className="space-y-3">
            <div className={`${line} h-4 w-40`} />
            {[0, 1, 2, 3, 4].map((row) => (
              <div key={row} className={`${line} h-6`} style={{ width: `${100 - row * 9}%` }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
