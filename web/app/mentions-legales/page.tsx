import type { Metadata } from "next";
import { AudienceMeasurementSwitch } from "@/components/AudienceMeasurementSwitch";
import { LegalLink, LegalPage, type LegalSection } from "@/components/LegalPage";
import { canonicalUrl } from "@/lib/urls";

const TITLE = "Legal notice";
const DESCRIPTION =
  "Legal notice for econWIP.eu: publisher, hosting, intellectual property, personal data, liability and governing law.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: canonicalUrl("/mentions-legales") },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: canonicalUrl("/mentions-legales"),
  },
};

const INTRO = [
  {
    kind: "p" as const,
    body: "Pursuant to Article 6 of French Law No. 2004-575 of 21 June 2004 on Confidence in the Digital Economy (LCEN), this is the legal information for the website econWIP.eu.",
  },
];

const SECTIONS: LegalSection[] = [
  {
    title: "Publisher",
    blocks: [
      { kind: "p", body: "The website econWIP.eu is published by:" },
      {
        kind: "ul",
        items: [
          "Full name: Antoine Baena, private individual, non-professional publisher",
          "Email: econWIP@antoinebaena.com",
        ],
      },
    ],
  },
  {
    title: "Publication director",
    blocks: [
      {
        kind: "p",
        body: "The publication director is Antoine Baena, as publisher of the website.",
      },
    ],
  },
  {
    title: "Hosting provider",
    blocks: [
      { kind: "p", body: "The website is hosted by:" },
      {
        kind: "ul",
        items: [
          "Company name: Cloudflare, Inc.",
          "Address: 101 Townsend St, San Francisco, CA 94107, United States",
          "Phone: +1 (888) 993-5273",
          "Website: https://www.cloudflare.com/",
        ],
      },
    ],
  },
  {
    title: "Intellectual property",
    blocks: [
      {
        kind: "p",
        body: "All content on the website econWIP.eu (texts, analyses, processed data, charts, logos, graphic charter, source code, structure) is protected by the French Intellectual Property Code and belongs to the publisher, unless stated otherwise.",
      },
      {
        kind: "p",
        body: "Any reproduction, representation, modification or exploitation, in whole or in part, without the publisher's prior written authorisation is prohibited and constitutes infringement (Articles L. 335-2 et seq. of the French Intellectual Property Code). Short quotations are permitted under Article L. 122-5 of that Code, provided the source and the website address are clearly indicated.",
      },
      {
        kind: "p",
        body: "Third-party trademarks and logos that may be cited remain the property of their owners. Public data reused on the website keeps its producer's licence: institution identifiers and metadata come from the Research Organization Registry (ROR), published under CC0 1.0; ROR's location data comes from GeoNames, under CC BY 4.0.",
      },
    ],
  },
  {
    title: "Personal data and cookies",
    blocks: [
      {
        kind: "p",
        body: "The controller for personal data collected on the website is Antoine Baena, publisher of the website (contact details above).",
      },
      {
        kind: "p",
        body: "Data is processed in accordance with Regulation (EU) 2016/679 (GDPR) and French Law No. 78-17 of 6 January 1978, as amended. The website processes three categories of data: public information about authors and their publications, aggregated from academic conference websites; browsing data for audience measurement; and, for subscribers to alerts and the newsletter, their email address and preferences.",
      },
      {
        kind: "p",
        body: (
          <>
            You have the right of access, rectification, erasure, restriction, objection and data
            portability over your data. To exercise these rights, write to econWIP@antoinebaena.com.
            You may also lodge a complaint with the CNIL, the French data protection authority
            (cnil.fr). Details of the processing, retention periods and recipients are set out in the{" "}
            <LegalLink href="/politique-de-confidentialite/">Privacy policy</LegalLink>.
          </>
        ),
      },
      {
        kind: "p",
        lead: "Cookies.",
        body: "The website uses PostHog to produce audience statistics, under conditions that exempt it from collecting your consent (no individual profiles, IP address not stored, no reuse of data). Cloudflare, which hosts the website, also provides its own audience measurement (Cloudflare Web Analytics), which according to Cloudflare uses no cookies and no local storage. PostHog cookies are also used to target surveys, so that feedback is requested from the right visitors; this helps improve the quality of the website without degrading the user experience. You can object to PostHog measurement at any time with the switch below.",
      },
      { kind: "node", node: <AudienceMeasurementSwitch /> },
    ],
  },
  {
    title: "Liability, external links and governing law",
    blocks: [
      {
        kind: "p",
        lead: "Liability.",
        body: "The publisher endeavours to provide accurate and up-to-date information, without guarantee of completeness or of the absence of errors. Content is published for information only and does not constitute legal, tax, financial or investment advice, nor an offer. The publisher cannot be held liable for how the content is used, or for a temporary interruption of the website for maintenance or technical reasons.",
      },
      {
        kind: "p",
        lead: "External links.",
        body: "The website may contain links to third-party websites. The publisher has no control over their content and disclaims any liability for them. A link to econWIP.eu is allowed, provided it does not harm the website's image or suggest a partnership that does not exist.",
      },
      {
        kind: "p",
        lead: "Governing law.",
        body: "These legal notices are governed by French law. In the event of a dispute, and failing an amicable settlement, the French courts have jurisdiction, subject to the mandatory rules applicable to consumers.",
      },
    ],
  },
];

export default function MentionsLegalesPage() {
  return <LegalPage title={TITLE} intro={INTRO} sections={SECTIONS} updated="18 December 2026" />;
}
