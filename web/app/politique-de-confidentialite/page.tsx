import type { Metadata } from "next";
import { LegalPage, type LegalSection } from "@/components/LegalPage";
import { canonicalUrl } from "@/lib/urls";

const TITLE = "Privacy policy";
const DESCRIPTION =
  "Personal data processed by econWIP.eu, purposes, legal bases, retention periods, audience measurement processors and how to exercise your rights.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: canonicalUrl("/politique-de-confidentialite") },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: canonicalUrl("/politique-de-confidentialite"),
  },
};

const INTRO = [
  {
    kind: "p" as const,
    body: "econWIP.eu aggregates information already published by academic conferences and measures its audience with PostHog. This page explains which personal data is processed, why, and how to exercise your rights.",
  },
];

const SECTIONS: LegalSection[] = [
  {
    title: "Controller",
    blocks: [
      {
        kind: "p",
        body: "Antoine Baena, private individual, publisher of the website. Contact: econWIP@antoinebaena.com.",
      },
    ],
  },
  {
    title: "Data from academic conferences",
    blocks: [
      {
        kind: "p",
        lead: "Data processed.",
        body: "Names of authors, affiliated institution, title and abstract (where published) of their paper, role in the session (author or discussant), conference name, edition year and link to the source. The website does not process any sensitive data. It does not process email addresses as structured data, but some addresses appear in the source programmes, in the affiliation field or abstract of certain papers; they are reproduced as they appear on the source and removed on request, at the address below.",
      },
      {
        kind: "p",
        lead: "Source.",
        body: "This information is collected from the programmes, proceedings and public pages of the conferences listed on the website's Conferences page; each entry links to its source. It is not collected from the individuals concerned themselves; this page serves as the information notice under Article 14 of the GDPR.",
      },
      {
        kind: "p",
        lead: "Purpose.",
        body: "Facilitate research and consultation of academic economics output by conference, by author and by institution, and track the calls for papers and deadlines published by conferences.",
      },
      {
        kind: "p",
        lead: "Legal basis.",
        body: "The legitimate interest of the publisher and the public in access to scientific information (Article 6(1)(f) of the GDPR). The data is limited to what is strictly necessary, is professional in nature and has already been made public by the conferences.",
      },
      {
        kind: "p",
        lead: "Retention period.",
        body: "For as long as the information remains published by its source, unless an erasure request or an accepted objection applies.",
      },
      {
        kind: "p",
        lead: "Recipients.",
        body: "This information is public and accessible to any visitor of the website. The hosting provider acts as technical processor.",
      },
      {
        kind: "p",
        lead: "Objection and erasure.",
        body: "You may request at any time the deletion or correction of an entry concerning you, without having to justify your request, by writing to econWIP@antoinebaena.com. The publisher replies within one month.",
      },
    ],
  },
  {
    title: "Audience measurement",
    blocks: [
      { kind: "sub", title: "Cloudflare (cookieless)" },
      {
        kind: "p",
        body: "Cloudflare, which hosts the website, also provides its own audience measurement (Cloudflare Web Analytics). According to Cloudflare, this measurement uses no cookies and no local storage. In this respect, Cloudflare acts as hosting provider and technical processor.",
      },
      { kind: "sub", title: "PostHog" },
      {
        kind: "p",
        lead: "Tool and data.",
        body: "The website uses PostHog to produce audience statistics. PostHog records page views, the type of device and browser, the approximate country and a measurement cookie with no individual identification. The IP address is not stored. There is no session replay, no automatic capture of entries, no individual profile, no cross-referencing with other data and no tracking across websites. PostHog cookies are also used to target surveys, so that feedback is requested from the right visitors; this helps improve the quality of the website without degrading the user experience.",
      },
      {
        kind: "p",
        lead: "Legal basis and objection.",
        body: "This audience measurement is limited to audience statistics and meets the conditions set by the CNIL for exemption from consent (Article 82 of the French Data Protection Act). It rests on the publisher's legitimate interest in knowing the audience of its website (Article 6(1)(f) of the GDPR). For this reason, no banner is displayed. You may object at any time with the switch in the Legal notice: your choice is saved on your device and no further data is collected from this browser.",
      },
      {
        kind: "p",
        lead: "Retention.",
        body: "Cookie: 7 days. Audience data: 25 months maximum.",
      },
      {
        kind: "p",
        lead: "Processor and hosting.",
        body: "PostHog acts as the publisher's processor. The data is hosted in the European Union (PostHog Cloud EU).",
      },
    ],
  },
  {
    title: "Your rights",
    blocks: [
      {
        kind: "p",
        body: "You have the right of access, rectification, erasure, restriction, objection and, for audience measurement, withdrawal of consent. Write to econWIP@antoinebaena.com; an identity document is requested only in case of serious doubt about your identity. If your request remains unanswered satisfactorily, you may complain to the CNIL (cnil.fr).",
      },
    ],
  },
];

export default function PolitiqueConfidentialitePage() {
  return <LegalPage title={TITLE} intro={INTRO} sections={SECTIONS} updated="18 December 2026" />;
}
