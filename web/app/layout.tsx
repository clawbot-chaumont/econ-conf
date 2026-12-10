import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Inter, Source_Serif_4 } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { BottomNav } from "@/components/BottomNav";
import { Footer } from "@/components/Footer";
import { PostHogProvider } from "@/components/PostHogProvider";
import { JsonLd, graph } from "@/components/JsonLd";
import { siteOrganization, webSite } from "@/lib/seo";
import { DEFAULT_OG_IMAGES, DEFAULT_OG_IMAGE_URL } from "@/lib/metadata";
import { siteUrl } from "@/lib/urls";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const serif = Source_Serif_4({
  subsets: ["latin"],
  variable: "--font-source-serif",
  display: "swap",
});
const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-plex-mono",
  display: "swap",
});

// Inline SVG wordmark favicon: "eWIP" on the canvas beige (#faf9f6) in ink
// (#16233a), matching the serif nav title. Glyphs are outlined paths (not
// <text>) so the favicon renders identically regardless of the fonts available
// to the browser's favicon renderer.
const FAVICON =
  "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2068%2027%22%3E%3Crect%20width%3D%2268%22%20height%3D%2227%22%20rx%3D%225%22%20fill%3D%22%23faf9f6%22%2F%3E%3Cg%20transform%3D%22translate(3%203)%22%20fill%3D%22%2316233a%22%3E%20%3C!--%20e%20--%3E%20%3Cpath%20d%3D%22M4%2013.5c0-4.2%203-7.3%207.2-7.3%203.9%200%206.6%202.8%206.6%206.8%200%20.6-.05%201.1-.15%201.6H7.4c.35%201.9%201.9%203.2%204.1%203.2%201.5%200%202.8-.5%203.7-1.5l1.9%201.9c-1.3%201.6-3.3%202.5-5.7%202.5-4.4%200-7.4-3-7.4-7.2Zm3.5-1.4h6.6c-.3-1.8-1.6-2.9-3.3-2.9-1.7%200-3%201.1-3.3%202.9Z%22%2F%3E%20%3C!--%20W%20--%3E%20%3Cpath%20d%3D%22M20%206h3.6l2.9%2010.6L29.6%206h3.1l3.1%2010.6L38.7%206h3.5l-4.4%2015h-3.3l-3-10.3L28.4%2021h-3.3L20%206Z%22%2F%3E%20%3C!--%20I%20--%3E%20%3Cpath%20d%3D%22M44%206h6.6v2.4h-1.9v10.2h1.9V21H44v-2.4h1.9V8.4H44V6Z%22%2F%3E%20%3C!--%20P%20--%3E%20%3Cpath%20d%3D%22M53%206h6.9c3.9%200%206.4%202.2%206.4%205.8%200%203.7-2.5%205.9-6.4%205.9h-3.4V21H53V6Zm3.5%202.9v5.8h3.2c1.9%200%203-.9%203-2.9%200-1.9-1.1-2.9-3-2.9h-3.2Z%22%2F%3E%20%3C%2Fg%3E%3C%2Fsvg%3E"

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  applicationName: "Econ WIP",
  title: {
    default: "Econ WIP · Economics Work in Progress",
    template: "%s · Econ WIP",
  },
  description:
    "See what economists are working on years before publication: conference papers, authors, institutions, JEL topics and submission deadlines.",
  alternates: { canonical: "/" },
  // Every page inherits this image; pages with their own entity card override it.
  openGraph: {
    siteName: "Economics Work in Progress",
    type: "website",
    url: siteUrl(),
    images: DEFAULT_OG_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    images: [DEFAULT_OG_IMAGE_URL],
  },
  verification: {
    google: "Yf15WawRuWDyGjg5MesrMiS8iQFIWWsPlIw2XBZz3b4",
  },
  // Inline SVG wordmark: "eWIP" on the canvas beige (#faf9f6) in ink (#16233a),
  // matching the serif nav title. Outlined glyphs (not <text>) so it renders the
  // same regardless of the fonts available to the favicon renderer.
  icons: {
    icon: [
      {
        url: FAVICON,
        type: "image/svg+xml",
      },
    ],
    shortcut: FAVICON,
    apple: FAVICON,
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
        <JsonLd data={graph([webSite(origin), siteOrganization(origin)])} />
        <PostHogProvider>
          <Nav />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-8 pt-8 sm:px-5">{children}</main>
          <Footer />
          <BottomNav />
        </PostHogProvider>
      </body>
    </html>
  );
}
