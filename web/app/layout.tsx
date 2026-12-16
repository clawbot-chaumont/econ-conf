import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Inter, Source_Serif_4 } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { BottomNav } from "@/components/BottomNav";
import { Footer } from "@/components/Footer";
import { PostHogInit } from "@/components/PostHogInit";
import { JsonLd, graph } from "@/components/JsonLd";
import { siteOrganization, webSite } from "@/lib/seo";
import { DEFAULT_OG_IMAGES, DEFAULT_OG_IMAGE_URL } from "@/lib/metadata";
import { canonicalUrl, siteUrl } from "@/lib/urls";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
// Static 400/600 instances instead of the ~83 KB variable file: only these two
// serif weights are used (regular headings incl. the LCP <h1>, and semibold for
// the "EconWIP" wordmark). Keeps the LCP font small and on the critical path.
const serif = Source_Serif_4({
  subsets: ["latin"],
  weight: ["400", "600"],
  variable: "--font-source-serif",
  display: "swap",
});
const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "600"],
  variable: "--font-plex-mono",
  display: "swap",
  // Mono is never above the fold / LCP — keep it off the preload critical path.
  preload: false,
});

// Favicons are served from `public/` at clean root paths and declared as
// absolute PNG/ICO URLs below, so every page emits
// `<link rel="icon" href="https://econwip.eu/icon.png" type="image/png" ...>`
// with no hashed query string. Google Search requires a square, 48px-multiple icon.

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  applicationName: "Econ WIP",
  title: {
    default: "Econ WIP · Economics Work in Progress",
    template: "%s · Econ WIP",
  },
  icons: {
    icon: [
      { url: `${siteUrl()}/icon.png`, type: "image/png", sizes: "96x96" },
      { url: `${siteUrl()}/favicon.ico`, type: "image/x-icon", sizes: "96x96" },
    ],
    shortcut: `${siteUrl()}/favicon.ico`,
    apple: `${siteUrl()}/icon.png`,
  },
  description:
    "See what economists are working on years before publication: conference papers, authors, institutions, JEL topics and submission deadlines.",
  alternates: { canonical: "/" },
  // Every page inherits this image; pages with their own entity card override it.
  openGraph: {
    siteName: "Economics Work in Progress",
    type: "website",
    url: canonicalUrl("/"),
    images: DEFAULT_OG_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    images: [DEFAULT_OG_IMAGE_URL],
  },
  verification: {
    google: "Yf15WawRuWDyGjg5MesrMiS8iQFIWWsPlIw2XBZz3b4",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // `cover` lets the layout extend under the iPhone notch / home indicator and
  // Android gesture bar; the safe-area padding utilities below keep content clear.
  viewportFit: "cover",
  themeColor: "#faf9f6",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const origin = siteUrl();
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${mono.variable}`}>
      <body className="flex min-h-screen min-h-dvh flex-col antialiased">
        <PostHogInit>
          <JsonLd data={graph([webSite(origin), siteOrganization(origin)])} />
          <Nav />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-8 pt-8 sm:px-5">{children}</main>
          <Footer />
          <BottomNav />
        </PostHogInit>
      </body>
    </html>
  );
}
