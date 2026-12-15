import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Inter, Source_Serif_4 } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { BottomNav } from "@/components/BottomNav";
import { Footer } from "@/components/Footer";
import { JsonLd, graph } from "@/components/JsonLd";
import { siteOrganization, webSite } from "@/lib/seo";
import { DEFAULT_OG_IMAGES, DEFAULT_OG_IMAGE_URL } from "@/lib/metadata";
import { siteUrl } from "@/lib/urls";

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

// Favicons are provided as metadata files via Next's file conventions:
// app/favicon.ico (multi-size), app/icon.png (96x96), app/manifest.ts.
// Google Search requires a square, 48px-multiple icon.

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
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="capture identify alias people.set people.set_once set_config register register_once unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset isFeatureEnabled onFeatureFlags getFeatureFlag getFeatureFlagPayload reloadFeatureFlags group updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures getActiveMatchingSurveys getSurveys getNextSurveyStep onSurveysLoaded onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey canRenderSurveyAsync identify setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_properties get_session_props getSessionId getSessionReplayUrl getFeatureFlagResult startExceptionAutocapture stopExceptionAutocapture".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
posthog.init('phc_wczZKdebw8PS6Zm5k7esorQsK7mduz3eXZWj7eJPccfe', { api_host: 'https://eu.i.posthog.com', capture_exceptions: true });`,
          }}
        />
      </head>
      <body className="flex min-h-screen min-h-dvh flex-col antialiased">
        <JsonLd data={graph([webSite(origin), siteOrganization(origin)])} />
        <Nav />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-8 pt-8 sm:px-5">{children}</main>
        <Footer />
        <BottomNav />
      </body>
    </html>
  );
}
