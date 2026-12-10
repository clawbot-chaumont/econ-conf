import { ogImage } from "@/lib/og";

/**
 * Site-wide Open Graph image used when a page does not render its own card
 * (home, listings, methodology, ...). Pages that can describe a specific
 * entity pass their own `ogImage(...)` instead.
 */
export const DEFAULT_OG_IMAGE_URL = ogImage("site", "home");

export const DEFAULT_OG_IMAGES = [
  { url: DEFAULT_OG_IMAGE_URL, width: 1200, height: 630, alt: "Economics Work in Progress" },
];
