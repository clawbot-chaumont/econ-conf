import React from "https://esm.sh/react@18.3.1";
// GET /functions/v1/og-image?type=inst|conf|jel&id=...  (or type=site, no id)
// Renders a 1200x630 social card on demand and lets the CDN cache it for 7
// days, so we never pre-generate thousands of static PNGs.
import { ImageResponse } from "https://deno.land/x/og_edge@0.0.4/mod.ts";
import { corsHeadersFor, forbidden } from "../_shared/cors.ts";
import { adminClient } from "../_shared/supabase.ts";

const CACHE = "public, max-age=604800, s-maxage=604800, immutable";

type Card = { kicker: string; title: string; stats: string[]; accent: string };

function clamp(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** "1 paper" / "539 papers" — keep the card copy grammatical. */
function paperWord(count: number): string {
  return `${count.toLocaleString("en")} ${count === 1 ? "paper" : "papers"}`;
}

async function buildCard(type: string, id: string): Promise<Card | null> {
  const sb = adminClient();
  if (type === "inst") {
    const { data } = await sb.rpc("get_institution_page", { p_id: id });
    const page = data as {
      institution?: { canonical_name: string; papers: number; conferences: number; country: string };
      jel_profile?: { jel_level2: string | null; papers: number }[];
    } | null;
    const inst = page?.institution;
    if (!inst) return null;
    // Top research topics = the most-papered JEL level-2 codes.
    const topJel = (page?.jel_profile ?? [])
      .filter((row) => row.jel_level2)
      .sort((a, b) => b.papers - a.papers)
      .slice(0, 4)
      .map((row) => row.jel_level2 as string);
    return {
      kicker: `INSTITUTION · ${inst.country ?? ""}`.trim(),
      title: inst.canonical_name,
      stats: [
        `${paperWord(inst.papers)} · ${inst.conferences} conferences`,
        topJel.length ? `Top JEL: ${topJel.join(", ")}` : "",
      ].filter(Boolean),
      accent: "#3b82f6",
    };
  }
  if (type === "author") {
    // `id` is the raw author name (occurrence-level, ADR-024).
    const { data } = await sb.rpc("get_author_appearances", { p_name: id, p_limit: 500 });
    const rows = (data ?? []) as {
      series_name: string | null;
      year: number;
      institutions: string | null;
    }[];
    if (!rows.length) return null;
    const name = id.replace(/(^|[\s'\-.])(\p{L})/gu, (_, lead: string, ch: string) => lead + ch.toUpperCase());
    const editions = new Set(rows.map((row) => `${row.series_name ?? ""}:${row.year}`)).size;
    const venue = rows.find((row) => row.series_name)?.series_name ?? null;
    return {
      kicker: "AUTHOR",
      title: name,
      stats: [
        `${paperWord(rows.length)} across ${editions} editions`,
        venue ? `Recent: ${venue}` : "",
      ].filter(Boolean),
      accent: "#a855f7",
    };
  }
  if (type === "conf") {
    const { data } = await sb.rpc("get_conference_page", { p_edition_id: id });
    const page = data as {
      series?: { name: string; short_name: string };
      edition?: { year: number; city: string; country: string; start_date: string };
      summary?: { papers: number; institutions: number };
    } | null;
    if (!page?.series) return null;
    const where = [page.edition?.city, page.edition?.country].filter(Boolean).join(", ");
    return {
      kicker: `CONFERENCE · ${page.edition?.year ?? ""}`,
      title: page.series.name,
      stats: [
        `${page.summary?.papers ?? 0} papers · ${page.summary?.institutions ?? 0} institutions`,
        [where, page.edition?.start_date].filter(Boolean).join(" · "),
      ].filter(Boolean),
      accent: "#10b981",
    };
  }
  if (type === "jel") {
    // `get_jel_page` only carries baseline rows for level-1/level-2 codes, so a
    // level-3 code (e.g. G23) would read "No classified papers yet". Use the
    // search total, which is accurate for every code depth.
    const { data } = await sb.rpc("search_papers", { p_jel_codes: [id], p_limit: 1 });
    const rows = (data ?? []) as { total: number | string }[];
    if (!rows.length) return null;
    const papers = Number(rows[0].total) || 0;
    return {
      kicker: `JEL ${id}`,
      title: `JEL ${id} across the conference landscape`,
      stats: [paperWord(papers), "Browse conferences, institutions and active authors"],
      accent: "#f59e0b",
    };
  }
  return null;
}

function renderCard(card: Card): ImageResponse {
  return new ImageResponse(
    (
      <div
        style={{
          width: "1200px",
          height: "630px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "#0b1220",
          color: "#f8fafc",
          padding: "64px",
          fontFamily: "sans-serif",
          borderTop: `16px solid ${card.accent}`,
        }}
      >
        <div style={{ display: "flex", fontSize: 28, letterSpacing: 4, color: card.accent }}>
          {clamp(card.kicker, 60)}
        </div>
        <div style={{ display: "flex", fontSize: 76, fontWeight: 700, lineHeight: 1.1 }}>
          {clamp(card.title, 90)}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {card.stats.map((stat) => (
            <div style={{ display: "flex", fontSize: 34, color: "#cbd5e1" }}>
              {clamp(stat, 100)}
            </div>
          ))}
        </div>
        <div style={{ display: "flex", fontSize: 26, color: "#94a3b8" }}>
          EconWIP · economics conference paper atlas
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}

Deno.serve(async (req) => {
  const blocked = forbidden(req);
  if (blocked) return blocked;
  const origin = req.headers.get("Origin");
  const corsHeaders = corsHeadersFor(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const url = new URL(req.url);
  // The site-wide card (home, listings) only needs a title, so `type=site`
  // may omit the entity `id`.
  const type = url.searchParams.get("type") ?? "";
  const id = url.searchParams.get("id") ?? "";
  if (type === "site" && !id) {
    const card: Card = {
      kicker: "ECONOMICS WORK IN PROGRESS",
      title: "Economics conference papers & institutions, years before publication",
      stats: [
        "Papers, institutions, conferences and JEL topics from programme data",
        "Track frontier research and upcoming calls for papers",
      ],
      accent: "#f8fafc",
    };
    const image = renderCard(card);
    return new Response(image.body, {
      headers: { ...corsHeaders, "Content-Type": "image/png", "Cache-Control": CACHE },
    });
  }
  if (!id) {
    return new Response("missing id", { status: 400, headers: corsHeaders });
  }

  try {
    const card = await buildCard(type, id);
    if (!card) {
      return new Response("not found", { status: 404, headers: corsHeaders });
    }
    const image = renderCard(card);
    return new Response(image.body, {
      headers: {
        ...corsHeaders,
        "Content-Type": "image/png",
        "Cache-Control": CACHE,
      },
    });
  } catch (error) {
    console.error("og-image failed", error);
    return new Response("render failed", { status: 500, headers: corsHeaders });
  }
});
