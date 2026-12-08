import Link from "next/link";

/**
 * Server-driven paper filter toolbar. Renders a GET form so every control
 * (search + dropdown facets) filters the full dataset on the server via the
 * URL query string — not just the current page of loaded papers.
 *
 * `facets` are plain serializable descriptors; the selected values and the
 * search term are read from `values` (the current query params). Any params not
 * owned by the form (`preserve`) are carried through as hidden inputs so the
 * filter never drops unrelated view state (e.g. comparison, tab).
 */
export type PaperFilterFacet = {
  key: string;
  label: string; // aria-label
  placeholder: string; // empty-option text
  options: { value: string; label: string }[];
};

export function PaperFilterForm({
  action,
  values,
  facets,
  preserve = {},
  searchPlaceholder = "Filter by title or author…",
  resetHref,
}: {
  action: string; // path the form submits to, e.g. /institution/ror_xxx
  values: Record<string, string | undefined>; // current selections incl. "q"
  facets: PaperFilterFacet[];
  preserve?: Record<string, string | undefined>; // extra params to keep
  searchPlaceholder?: string;
  resetHref: string; // href that clears all filters
}) {
  const hasActive =
    Boolean(values.q?.trim()) || facets.some((facet) => Boolean(values[facet.key]));

  return (
    <form
      action={action}
      method="get"
      className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center"
      role="search"
    >
      {/* Preserve params the form does not own. Owned keys are reset to defaults. */}
      {Object.entries(preserve).map(([key, value]) =>
        value && !facets.some((facet) => facet.key === key) && key !== "q" ? (
          <input key={key} type="hidden" name={key} value={value} />
        ) : null,
      )}

      <input
        name="q"
        defaultValue={values.q ?? ""}
        placeholder={searchPlaceholder}
        aria-label="Filter by paper title or author"
        className="min-w-0 flex-1 rounded-md border border-stone-line bg-paper px-3 py-1.5 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-navy"
      />

      <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
        {facets.map((facet) => (
          <select
            key={facet.key}
            name={facet.key}
            aria-label={facet.label}
            defaultValue={values[facet.key] ?? ""}
            className="w-full rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-xs text-ink outline-none focus:border-navy sm:w-auto sm:min-w-[10rem] sm:max-w-[14rem]"
          >
            <option value="">{facet.placeholder}</option>
            {facet.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ))}

        <button
          type="submit"
          className="w-full rounded-md border border-navy bg-navy px-3 py-1.5 text-xs font-medium text-white hover:bg-navy/90 sm:w-auto"
        >
          Apply
        </button>

        {hasActive ? (
          <Link
            href={resetHref}
            className="w-full rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-center text-xs text-navy hover:border-navy sm:w-auto"
          >
            Reset
          </Link>
        ) : null}
      </div>
    </form>
  );
}
