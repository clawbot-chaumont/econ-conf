import Link from "next/link";
import type { Metadata } from "next";
import { Card, PageFooter, PageHeader, SectionHead } from "@/components/ui";

export const metadata: Metadata = {
  title: "Submit a conference",
  description:
    "Add a recurring economics conference series to EconWIP. Send us a call for papers and a link to the last edition programme.",
};

const SUBMIT_EMAIL = "econWIP@antoinebaena.com";
const SUBJECT = encodeURIComponent("Conference submission to EconWIP");
const MAILTO = `mailto:${SUBMIT_EMAIL}?subject=${SUBJECT}`;

const eligibility = [
  {
    title: "Recurring",
    body: "The conference takes place regularly — every year, every two years, or on a comparably fixed schedule. One-off events are not eligible.",
  },
  {
    title: "Past programme available",
    body: "The programme of a previous edition is publicly available, so we can take the paper titles, authors and affiliations from the source.",
  },
];

const checklist = [
  "Link to the past or upcoming call for papers.",
  "A PDF, or a link, to the last edition's programme.",
  "Anything else you have: dates, city, website, contact for the organising committee.",
];

export default function SubmitPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-10">
      <PageHeader
        title="Submit a conference"
        description="EconWIP lists economics conference series whose papers we can source from published programmes. If your conference meets the criteria below, send us an email and we will add you to our mailing list."
      />

      <section className="space-y-4">
        <SectionHead title="Who is eligible" meta="Requirement" />
        <div className="grid gap-3 sm:grid-cols-2">
          {eligibility.map((item) => (
            <Card key={item.title} className="space-y-1.5">
              <h3 className="font-serif text-lg text-ink">{item.title}</h3>
              <p className="text-sm leading-relaxed text-muted">{item.body}</p>
            </Card>
          ))}
        </div>
        <p className="text-sm text-muted">
          Only conference series that take place regularly — for example every year or every two
          years — and that have a past programme available are eligible to appear on this website.
        </p>
      </section>

      <section className="space-y-3">
        <SectionHead title="How to submit" meta="Email" />
        <p className="text-sm leading-relaxed text-muted">
          Send us a call for papers and add us to your mailing list, so we learn about each new
          edition as soon as it is announced. A link to the past or next call for papers plus a PDF
          or a link to the last edition&rsquo;s programme is enough — we take the details from the
          source.
        </p>
        <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <a
            href={MAILTO}
            className="font-mono text-sm text-navy underline decoration-navy/40 underline-offset-4 hover:decoration-navy"
          >
            {SUBMIT_EMAIL}
          </a>
          <a
            href={MAILTO}
            className="inline-flex items-center justify-center rounded-md bg-navy px-3.5 py-2 text-sm font-medium text-white transition hover:bg-accent-strong"
          >
            Email us
          </a>
        </Card>
      </section>

      <section className="space-y-3">
        <SectionHead title="What to include" meta="If you have it" />
        <ul className="space-y-2 text-sm text-muted">
          {checklist.map((item) => (
            <li key={item} className="flex gap-2.5">
              <span aria-hidden className="mt-0.5 font-mono text-terracotta">—</span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted">Nothing is required. Send whatever you have.</p>
      </section>

      <section className="space-y-3">
        <SectionHead title="What happens next" meta="Review" />
        <p className="text-sm leading-relaxed text-muted">
          A person reads it and checks the deadline against the organiser&rsquo;s own page. Nothing
          is published from an email alone.
        </p>
      </section>
    </div>
  );
}
