import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Inter, Source_Serif_4 } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { BottomNav } from "@/components/BottomNav";
import { Footer } from "@/components/Footer";
import { PostHogProvider } from "@/components/PostHogProvider";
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

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: {
    default: "Econ WIP · Economics Work in Progress",
    template: "%s · econWIP.com",
  },
  description:
    "See what economists are working on years before publication: conference papers, authors, institutions, JEL topics and submission deadlines.",
  openGraph: { siteName: "Economics Work in Progress", type: "website" },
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
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${mono.variable}`}>
      <body className="flex min-h-screen min-h-dvh flex-col antialiased">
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
