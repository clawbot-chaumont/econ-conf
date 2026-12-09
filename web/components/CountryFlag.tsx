import { countryFlagUrl } from "@/lib/country";

/**
 * Decorative country flag image. Renders nothing when the country has no ISO
 * mapping, so the adjacent country text always carries the meaning. Kept as a
 * plain <img> (not next/image) to avoid remote-host config for a tiny CDN asset.
 */
export function CountryFlag({
  country,
  width = 20,
  className = "",
}: {
  country: string | null | undefined;
  /** Rendered CSS width in px; height follows a 4:3 flag ratio. */
  width?: number;
  className?: string;
}) {
  const url = countryFlagUrl(country, 40);
  if (!url) return null;
  return (
    <img
      src={url}
      alt=""
      aria-hidden
      loading="lazy"
      width={width}
      height={Math.round((width * 3) / 4)}
      className={`inline-block shrink-0 rounded-[2px] object-cover ring-1 ring-stone-line ${className}`}
    />
  );
}
