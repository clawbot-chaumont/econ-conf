import satori from "npm:satori@0.12.2";
// GET /functions/v1/wrapped-card?series=pdfm&year=2026
//
// Renders the 900x600 "Conference Wrapped" share card (3:2, mobile-feed
// optimised) on demand from get_conference_wrapped(). The CDN serves it for a
// day (s-maxage=86400); when the edition's programme is re-indexed, callers
// bust the cache with ?v=<last_updated> (the conference page passes it so a new
// index shows up at once). Regenerating on demand keeps the card in lockstep
// with the indexed programme — no separate Storage upload can go stale.
//
// Rendering is satori (HTML -> SVG, flexbox only) + resvg (SVG -> PNG). Fonts
// are .ttf loaded once per warm isolate; flags are pre-fetched PNGs embedded as
// data URIs because satori cannot render Unicode flag emoji or remote images.
import { initWasm, Resvg } from "npm:@resvg/resvg-wasm@2.6.2";
import { corsHeadersFor, forbidden } from "../_shared/cors.ts";
import { adminClient } from "../_shared/supabase.ts";

// Layout is authored at 900x600 CSS px; the PNG is rasterised at 2x
// (1800x1200) so text and flags stay crisp on high-DPI feeds and when viewed
// full-screen. The SVG has a viewBox, so resvg scales it losslessly.
const W = 900;
const H = 600;
const SCALE = 2;
const CACHE = "public, max-age=86400, s-maxage=86400";

/** Programmatic-access header for the flag CDN fetch. */
const FLAG_HEADERS = { "User-Agent": "EconWIP-share-card/1.0 (+https://www.econwip.eu)" };

const INK = "#16233a";
const MUTED = "#4b5565";
const SUBTLE = "#5d6575";
const TERRACOTTA = "#b84a32";
const TERRA_DEEP = "#a63d26";
const TERRA_SOFT = "#f5e6e1";
const HAIR = "#e2ddd2";
const DIVIDER = "#d8d2c5";
const TRACK = "#ece8df";
const STRIP = "#f4f1ea";
const PAPER = "#faf9f6";

type Meta = {
  series: string;
  year: number;
  title: string;
  host: string | null;
  city_country: string | null;
  date_label: string | null;
  short_url: string;
};
type Summary = {
  paper_count: number;
  size_tier: string | null;
  country_count: number;
  top3_country_share_pct: number | null;
  institution_count: number;
};
type Inst = { name: string; iso2: string | null; papers: number; share_pct: number };
type Topic = { jel_code: string; name: string; papers: number; share_pct: number };
type Wrapped = { meta: Meta; summary: Summary; top_institutions: Inst[]; top_topics: Topic[] };

// deno-lint-ignore no-explicit-any
type Node = any;

/* --------------------------------------------------------------------------
 * Fonts — loaded once per warm isolate. gstatic serves static TTFs; satori
 * rejects woff2. Weights: Newsreader 600, Inter 500/600/700, Plex Mono 500/600.
 * ------------------------------------------------------------------------ */
type Font = { name: string; data: ArrayBuffer; weight: 500 | 600 | 700; style: "normal" };

const FONT_SOURCES: { name: string; weight: 500 | 600 | 700; url: string }[] = [
  {
    name: "Newsreader",
    weight: 600,
    url: "https://fonts.gstatic.com/s/newsreader/v26/cY9qfjOCX1hbuyalUrK49dLac06G1ZGsZBtoBCzBDXXD9JVF438wpojADA.ttf",
  },
  {
    name: "Inter",
    weight: 500,
    url: "https://fonts.gstatic.com/s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuI6fMZg.ttf",
  },
  {
    name: "Inter",
    weight: 600,
    url: "https://fonts.gstatic.com/s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuGKYMZg.ttf",
  },
  {
    name: "Inter",
    weight: 700,
    url: "https://fonts.gstatic.com/s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuFuYMZg.ttf",
  },
  {
    name: "IBM Plex Mono",
    weight: 500,
    url: "https://fonts.gstatic.com/s/ibmplexmono/v23/-F6qfjptAgt5VM-kVkqdyU8n3twJ8lc.ttf",
  },
  {
    name: "IBM Plex Mono",
    weight: 600,
    url: "https://fonts.gstatic.com/s/ibmplexmono/v23/-F6qfjptAgt5VM-kVkqdyU8n3vAO8lc.ttf",
  },
];

let fontsPromise: Promise<Font[]> | null = null;

async function loadFonts(): Promise<Font[]> {
  return await Promise.all(
    FONT_SOURCES.map(async (src) => {
      const res = await fetch(src.url);
      if (!res.ok) throw new Error(`font ${src.name} ${src.weight}: ${res.status}`);
      return { name: src.name, data: await res.arrayBuffer(), weight: src.weight, style: "normal" };
    }),
  );
}

function fonts(): Promise<Font[]> {
  fontsPromise ??= loadFonts();
  return fontsPromise;
}

/* --------------------------------------------------------------------------
 * Flags — fetch unique w40 PNGs in parallel, embed as base64 data URIs.
 * A failed flag is omitted (null) rather than failing the whole render.
 * ------------------------------------------------------------------------ */
const flagCache = new Map<string, string | null>();

async function flagDataUri(iso2: string | null): Promise<string | null> {
  if (!iso2) return null;
  const key = iso2.toLowerCase();
  if (flagCache.has(key)) return flagCache.get(key)!;
  try {
    const res = await fetch(`https://flagcdn.com/w40/${key}.png`, { headers: FLAG_HEADERS });
    if (!res.ok) throw new Error(String(res.status));
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    const uri = `data:image/png;base64,${btoa(binary)}`;
    flagCache.set(key, uri);
    return uri;
  } catch {
    flagCache.set(key, null);
    return null;
  }
}

/* --------------------------------------------------------------------------
 * Card tree
 * ------------------------------------------------------------------------ */
function clamp(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1).trimEnd()}…`;
}

function header(opts: { label: string }): Node {
  return {
    type: "div",
    props: {
      style: {
        display: "flex",
        alignItems: "center",
        paddingRight: "14px",
        borderBottom: `1px solid ${HAIR}`,
        marginBottom: "10px",
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              fontFamily: "IBM Plex Mono",
              fontWeight: 600,
              fontSize: "11px",
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: SUBTLE,
              paddingBottom: "8px",
            },
            children: opts.label,
          },
        },
      ],
    },
  };
}

function instRow(inst: Inst, flag: string | null, barPct: number, isFirst: boolean, isLast: boolean): Node {
  const width = `${Math.max(4, Math.min(100, barPct))}%`;
  return {
    type: "div",
    props: {
      style: {
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        flex: "1",
        borderBottom: isLast ? "none" : `1px solid ${TRACK}`,
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "6px",
            },
            children: [
              {
                type: "div",
                props: {
                  style: { display: "flex", alignItems: "center", flex: "1", minWidth: "0" },
                  children: [
                    ...(flag
                      ? [{
                        type: "img",
                        props: {
                          src: flag,
                          width: 26,
                          height: 18,
                          style: {
                            width: "26px",
                            height: "18px",
                            borderRadius: "3px",
                            objectFit: "cover",
                            border: `1px solid rgba(22,35,58,0.18)`,
                            marginRight: "11px",
                            flexShrink: 0,
                          },
                        },
                      }]
                      : [{ type: "div", props: { style: { width: "37px", flexShrink: 0 } } }]),
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          fontFamily: "Inter",
                          fontWeight: 600,
                          fontSize: "16.5px",
                          color: INK,
                          lineHeight: 1.15,
                        },
                        children: clamp(inst.name, 40),
                      },
                    },
                  ],
                },
              },
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    alignItems: "baseline",
                    flexShrink: 0,
                    marginLeft: "8px",
                    fontFamily: "IBM Plex Mono",
                    fontVariantNumeric: "tabular-nums",
                  },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: { display: "flex", fontSize: "16.5px", fontWeight: 600, color: INK },
                        children: String(inst.papers),
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: { display: "flex", fontSize: "13.5px", fontWeight: 600, color: SUBTLE, marginLeft: "5px" },
                        children: `(${Math.round(inst.share_pct)}%)`,
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              width: "100%",
              height: "8px",
              backgroundColor: TRACK,
              borderRadius: "4px",
              overflow: "hidden",
            },
            children: {
              type: "div",
              props: {
                style: {
                  display: "flex",
                  width,
                  height: "8px",
                  borderRadius: "4px",
                  backgroundColor: isFirst ? TERRACOTTA : INK,
                },
              },
            },
          },
        },
      ],
    },
  };
}

function topicRow(topic: Topic, isFirst: boolean, isLast: boolean): Node {
  const width = `${Math.max(4, Math.min(100, topic.share_pct))}%`;
  return {
    type: "div",
    props: {
      style: {
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        flex: "1",
        borderBottom: isLast ? "none" : `1px solid ${TRACK}`,
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "6px",
            },
            children: [
              {
                type: "div",
                props: {
                  style: { display: "flex", alignItems: "center", flex: "1", minWidth: "0" },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          fontFamily: "IBM Plex Mono",
                          fontWeight: 600,
                          fontSize: "12.5px",
                          color: TERRA_DEEP,
                          backgroundColor: TERRA_SOFT,
                          padding: "2px 7px",
                          borderRadius: "4px",
                          marginRight: "9px",
                          flexShrink: 0,
                        },
                        children: topic.jel_code,
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          fontFamily: "Inter",
                          fontWeight: 600,
                          fontSize: "15.5px",
                          color: INK,
                        },
                        children: clamp(topic.name, 32),
                      },
                    },
                  ],
                },
              },
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    alignItems: "baseline",
                    flexShrink: 0,
                    marginLeft: "8px",
                    fontFamily: "IBM Plex Mono",
                    fontVariantNumeric: "tabular-nums",
                  },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: { display: "flex", fontSize: "16.5px", fontWeight: 600, color: INK },
                        children: String(topic.papers),
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          fontSize: "13.5px",
                          fontWeight: 600,
                          color: SUBTLE,
                          marginLeft: "5px",
                        },
                        children: `(${Math.round(topic.share_pct)}%)`,
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              width: "100%",
              height: "8px",
              backgroundColor: TRACK,
              borderRadius: "4px",
              overflow: "hidden",
            },
            children: {
              type: "div",
              props: {
                style: {
                  display: "flex",
                  width,
                  height: "8px",
                  borderRadius: "4px",
                  backgroundColor: isFirst ? TERRACOTTA : INK,
                },
              },
            },
          },
        },
      ],
    },
  };
}

function metricStrip(summary: Summary): Node {
  const half = (label: string, sub: Node, subColor: string, numeral: number | null): Node => ({
    type: "div",
    props: {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flex: "1",
        padding: "0 26px",
      },
      children: [
        {
          type: "div",
          props: {
            style: { display: "flex", flexDirection: "column" },
            children: [
              {
                type: "div",
                props: {
                  style: { display: "flex", fontFamily: "Inter", fontWeight: 600, fontSize: "17px", color: INK },
                  children: label,
                },
              },
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    fontFamily: "Inter",
                    fontWeight: subColor === TERRA_DEEP ? 600 : 500,
                    fontSize: "14.5px",
                    color: subColor,
                    marginTop: "2px",
                  },
                  children: sub,
                },
              },
            ],
          },
        },
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              fontFamily: "Newsreader",
              fontWeight: 600,
              fontSize: "44px",
              lineHeight: 1,
              color: INK,
              fontVariantNumeric: "tabular-nums",
            },
            children: numeral === null ? "—" : String(numeral),
          },
        },
      ],
    },
  });

  const tierText = summary.size_tier ?? "Programme size";
  const top3 = summary.top3_country_share_pct;
  const top3Text = top3 === null ? "Top 3 not measured" : `Top 3 = ${Math.round(top3)}%`;

  return {
    type: "div",
    props: {
      style: {
        display: "flex",
        alignItems: "stretch",
        height: "80px",
        backgroundColor: STRIP,
        border: `1px solid ${HAIR}`,
        borderRadius: "8px",
      },
      children: [
        half("Papers", tierText, SUBTLE, summary.paper_count),
        { type: "div", props: { style: { display: "flex", width: "1px", backgroundColor: DIVIDER } } },
        half("Countries", top3Text, TERRA_DEEP, summary.country_count),
      ],
    },
  };
}

function cardTree(data: Wrapped, flags: (string | null)[], maxTopicCount: number): Node {
  const { meta, summary, top_institutions, top_topics } = data;

  const metaParts: Node[] = [];
  const metaValues = [meta.city_country, meta.date_label, meta.host].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  metaValues.forEach((value, index) => {
    if (index > 0) {
      metaParts.push({
        type: "div",
        props: {
          style: { display: "flex", color: TERRACOTTA, fontWeight: 700, margin: "0 10px" },
          children: "·",
        },
      });
    }
    metaParts.push({
      type: "div",
      props: { style: { display: "flex" }, children: clamp(value, 60) },
    });
  });

  const body = {
    type: "div",
    props: {
      style: {
        display: "flex",
        flexDirection: "row",
        flex: "1",
        paddingTop: "16px",
        paddingBottom: "14px",
        minHeight: "0",
      },
      children: [
        {
          type: "div",
          props: {
            style: {
              display: "flex",
              flexDirection: "column",
              flex: "1",
              paddingRight: "24px",
              borderRight: `1px solid ${HAIR}`,
            },
            children: [
              header({ label: "Top Institutions" }),
              {
                type: "div",
                props: {
                  style: { display: "flex", flexDirection: "column", flex: "1", justifyContent: "space-between" },
                  children: top_institutions.length
                    ? top_institutions.map((inst, i) => {
                      const maxInstPapers = top_institutions[0]?.papers ?? 0;
                      const barPct = maxInstPapers ? (inst.papers / maxInstPapers) * 100 : 0;
                      return instRow(
                        inst,
                        flags[i] ?? null,
                        barPct,
                        i === 0,
                        i === top_institutions.length - 1,
                      );
                    })
                    : [{
                      type: "div",
                      props: {
                        style: { display: "flex", fontFamily: "Inter", fontSize: "15px", color: SUBTLE },
                        children: "No matched institutions yet",
                      },
                    }],
                },
              },
            ],
          },
        },
        {
          type: "div",
          props: {
            style: { display: "flex", flexDirection: "column", flex: "1", paddingLeft: "24px" },
            children: [
              header({ label: "Top Research Topics (JEL)" }),
              {
                type: "div",
                props: {
                  style: { display: "flex", flexDirection: "column", flex: "1", justifyContent: "space-between" },
                  children: top_topics.length
                    ? top_topics.map((topic, i) =>
                      topicRow(
                        { ...topic, share_pct: maxTopicCount ? (topic.papers / maxTopicCount) * 100 : 0 },
                        i === 0,
                        i === top_topics.length - 1,
                      )
                    )
                    : [{
                      type: "div",
                      props: {
                        style: { display: "flex", fontFamily: "Inter", fontSize: "15px", color: SUBTLE },
                        children: "No classified papers yet",
                      },
                    }],
                },
              },
            ],
          },
        },
      ],
    },
  };

  return {
    type: "div",
    props: {
      style: {
        display: "flex",
        flexDirection: "column",
        width: `${W}px`,
        height: `${H}px`,
        backgroundColor: PAPER,
        color: INK,
        padding: "26px 36px 22px 36px",
        borderTop: `6px solid ${TERRACOTTA}`,
      },
      children: [
        {
          type: "div",
          props: {
            style: { display: "flex", flexDirection: "column" },
            children: [
              {
                type: "div",
                props: {
                  style: { display: "flex", flexDirection: "row", alignItems: "baseline", marginBottom: "8px" },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          fontFamily: "Newsreader",
                          fontWeight: 600,
                          fontSize: "20px",
                          letterSpacing: "-0.02em",
                          color: INK,
                        },
                        children: "EconWIP",
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: {
                          display: "flex",
                          fontFamily: "IBM Plex Mono",
                          fontWeight: 600,
                          fontSize: "10.5px",
                          letterSpacing: "0.14em",
                          textTransform: "uppercase",
                          color: "#6b7280",
                          marginLeft: "12px",
                          paddingLeft: "12px",
                          borderLeft: `1px solid ${DIVIDER}`,
                        },
                        children: "Economics Work in Progress",
                      },
                    },
                  ],
                },
              },
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    fontFamily: "Newsreader",
                    fontWeight: 600,
                    fontSize: "34px",
                    lineHeight: 1.12,
                    letterSpacing: "-0.015em",
                    color: INK,
                  },
                  children: clamp(meta.title, 74),
                },
              },
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "center",
                    marginTop: "8px",
                    fontFamily: "Inter",
                    fontWeight: 500,
                    fontSize: "15.5px",
                    color: MUTED,
                  },
                  children: metaParts.length
                    ? metaParts
                    : [{ type: "div", props: { style: { display: "flex" }, children: "Edition details TBA" } }],
                },
              },
            ],
          },
        },
        body,
        metricStrip(summary),
        {
          type: "div",
          props: {
            style: { display: "flex", alignItems: "center", marginTop: "12px" },
            children: {
              type: "div",
              props: {
                style: {
                  display: "flex",
                  fontFamily: "IBM Plex Mono",
                  fontWeight: 600,
                  fontSize: "13.5px",
                  color: INK,
                },
                children: meta.short_url,
              },
            },
          },
        },
      ],
    },
  };
}

/* --------------------------------------------------------------------------
 * Render
 * ------------------------------------------------------------------------ */
async function renderCard(data: Wrapped): Promise<Uint8Array> {
  const uniqueIso = [...new Set(data.top_institutions.map((inst) => inst.iso2).filter(Boolean))] as string[];
  const flagUris = new Map<string, string | null>();
  await Promise.all(
    uniqueIso.map(async (iso) => flagUris.set(iso, await flagDataUri(iso))),
  );
  const flags = data.top_institutions.map((inst) => (inst.iso2 ? flagUris.get(inst.iso2) ?? null : null));
  const maxTopicCount = data.top_topics.reduce((max, topic) => Math.max(max, topic.papers), 0);

  const tree = cardTree(data, flags, maxTopicCount);
  const svg = await satori(tree, { width: W, height: H, fonts: await fonts() });
  await resvgReady();
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: W * SCALE } });
  return resvg.render().asPng();
}

// Initialise the resvg WASM module once per warm isolate. The wasm binary is
// fetched from a pinned CDN URL (bundlers do not reliably inline .wasm imports).
const RESVG_WASM_URL = "https://cdn.jsdelivr.net/npm/@resvg/resvg-wasm@2.6.2/index_bg.wasm";
let resvgInit: Promise<void> | null = null;
function resvgReady(): Promise<void> {
  resvgInit ??= (async () => {
    const res = await fetch(RESVG_WASM_URL);
    if (!res.ok) throw new Error(`resvg wasm: ${res.status}`);
    await initWasm(await res.arrayBuffer());
  })();
  return resvgInit;
}

async function buildData(series: string, year: number): Promise<Wrapped | null> {
  const { data, error } = await adminClient().rpc("get_conference_wrapped", {
    p_series: series,
    p_year: year,
  });
  if (error) throw new Error(`get_conference_wrapped: ${error.message}`);
  return (data as Wrapped | null) ?? null;
}

/* --------------------------------------------------------------------------
 * HTTP
 * ------------------------------------------------------------------------ */
Deno.serve(async (req) => {
  const blocked = forbidden(req);
  if (blocked) return blocked;
  const origin = req.headers.get("Origin");
  const corsHeaders = corsHeadersFor(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const url = new URL(req.url);
  const series = (url.searchParams.get("series") ?? "").trim();
  const yearRaw = (url.searchParams.get("year") ?? "").trim();
  const year = Number.parseInt(yearRaw, 10);
  if (!series || !Number.isFinite(year) || !/^[a-z0-9-]{1,40}$/i.test(series)) {
    return new Response("missing or invalid series/year", { status: 400, headers: corsHeaders });
  }

  try {
    const data = await buildData(series, year);
    if (!data) return new Response("not found", { status: 404, headers: corsHeaders });
    const png = await renderCard(data);
    return new Response(png, {
      headers: {
        ...corsHeaders,
        "Content-Type": "image/png",
        "Content-Disposition": `inline; filename="${series}-${year}-econwip.png"`,
        "Cache-Control": CACHE,
      },
    });
  } catch (error) {
    console.error("wrapped-card failed", error);
    return new Response("render failed", { status: 500, headers: corsHeaders });
  }
});
