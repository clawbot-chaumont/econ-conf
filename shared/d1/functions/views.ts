import {
  type AnyRow,
  type DB,
  clamp,
  daysBetween,
  normDate,
  normTs,
  parseJsonArray,
  placeholders,
  todayIso,
} from "./shared";
import { getPaperAuthorsDetail, searchPapers, jelMatches } from "./search";

const ISO2: Record<string, string> = {
  afghanistan: "AF", albania: "AL", algeria: "DZ", argentina: "AR", armenia: "AM", australia: "AU",
  austria: "AT", azerbaijan: "AZ", bahrain: "BH", bangladesh: "BD", belgium: "BE", bolivia: "BO",
  brazil: "BR", bulgaria: "BG", burundi: "BI", cameroon: "CM", canada: "CA", chile: "CL",
  china: "CN", colombia: "CO", "costa rica": "CR", croatia: "HR", cyprus: "CY",
  "czech republic": "CZ", czechia: "CZ", denmark: "DK", "dr congo": "CD",
  "democratic republic of the congo": "CD", ecuador: "EC", egypt: "EG", estonia: "EE",
  "faroe islands": "FO", finland: "FI", france: "FR", georgia: "GE", germany: "DE", ghana: "GH",
  greece: "GR", "hong kong": "HK", hungary: "HU", iceland: "IS", india: "IN", indonesia: "ID",
  iran: "IR", iraq: "IQ", ireland: "IE", israel: "IL", italy: "IT", "ivory coast": "CI",
  "côte d'ivoire": "CI", japan: "JP", jordan: "JO", kazakhstan: "KZ", kenya: "KE", kuwait: "KW",
  latvia: "LV", lebanon: "LB", liechtenstein: "LI", lithuania: "LT", luxembourg: "LU",
  macao: "MO", macau: "MO", malawi: "MW", malaysia: "MY", malta: "MT", mexico: "MX",
  monaco: "MC", montenegro: "ME", morocco: "MA", netherlands: "NL", "the netherlands": "NL",
  "new zealand": "NZ", nigeria: "NG", "north macedonia": "MK", norway: "NO", pakistan: "PK",
  peru: "PE", philippines: "PH", poland: "PL", portugal: "PT", qatar: "QA", romania: "RO",
  russia: "RU", "russian federation": "RU", "saudi arabia": "SA", serbia: "RS", singapore: "SG",
  slovakia: "SK", slovenia: "SI", "south africa": "ZA", "south korea": "KR", korea: "KR",
  spain: "ES", sweden: "SE", switzerland: "CH", taiwan: "TW", thailand: "TH", tunisia: "TN",
  "türkiye": "TR", turkey: "TR", uganda: "UG", ukraine: "UA", "united arab emirates": "AE",
  "united kingdom": "GB", "united states": "US", "united states of america": "US",
  uruguay: "UY", vietnam: "VN", zambia: "ZM",
};

function editionJson(e: AnyRow): AnyRow {
  return {
    edition_id: e.edition_id,
    series_id: e.series_id,
    year: Number(e.year),
    status: e.status,
    city: e.city ?? null,
    country: e.country ?? null,
    start_date: normDate(e.start_date),
    end_date: normDate(e.end_date),
    cfp_deadline: normDate(e.cfp_deadline),
    cfp_status: e.cfp_status ?? null,
    cfp_verified_at: normDate(e.cfp_verified_at),
    acceptance_date: normDate(e.acceptance_date),
    registration_deadline: normDate(e.registration_deadline),
    program_publication: normDate(e.program_publication),
    program_url: e.program_url ?? null,
    website_url: e.website_url ?? null,
    host_institution: e.host_institution ?? null,
    last_updated: normTs(e.last_updated),
  };
}

async function topJelForEdition(db: DB, editionId: string, limit: number): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT jel_level2 FROM mv_conference_jel_profile WHERE edition_id = ? AND jel_level2 IS NOT NULL ORDER BY papers DESC LIMIT ?")
    .bind(editionId, limit)
    .all<{ jel_level2: string }>();
  return results.map((r) => r.jel_level2);
}

async function lastEditionForSeries(db: DB, seriesId: string): Promise<{ edition_id: string; year: number; papers: number; institutions: number } | null> {
  const row = await db
    .prepare(
      `SELECT cs.edition_id, e.year, cs.papers, cs.institutions
       FROM edition e JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id AND cs.papers > 0
       WHERE e.series_id = ? AND e.status <> 'gone'
       ORDER BY e.year DESC LIMIT 1`,
    )
    .bind(seriesId)
    .first<AnyRow>();
  return row ? { edition_id: row.edition_id, year: Number(row.year), papers: Number(row.papers), institutions: Number(row.institutions) } : null;
}

/** `get_conference_page(p_edition_id)` — same JSON shape as the live function. */
export async function getConferencePage(db: DB, args: Record<string, any> = {}): Promise<AnyRow | null> {
  const editionId = String(args.p_edition_id ?? "");
  const e = await db.prepare("SELECT * FROM edition WHERE edition_id = ?").bind(editionId).first<AnyRow>();
  if (!e) return null;
  const se = await db.prepare("SELECT * FROM series WHERE series_id = ?").bind(e.series_id).first<AnyRow>();
  if (!se) return null;
  const today = todayIso();

  let prevJson: AnyRow | null = null;
  const ref = await db.prepare("SELECT * FROM series_cycle_ref WHERE series_id = ?").bind(e.series_id).first<AnyRow>();
  if (ref && Number(ref.year) < Number(e.year)) {
    prevJson = {
      edition_id: null,
      year: Number(ref.year),
      start_date: normDate(ref.start_date),
      end_date: normDate(ref.end_date),
      cfp_deadline: normDate(ref.cfp_deadline),
      cfp_status: ref.cfp_deadline ? "confirmed" : null,
      acceptance_date: normDate(ref.acceptance_date),
      registration_deadline: normDate(ref.registration_deadline),
      program_publication: null,
    };
  } else {
    const prev = await db
      .prepare("SELECT * FROM edition WHERE series_id = ? AND year < ? AND status <> 'gone' ORDER BY year DESC LIMIT 1")
      .bind(e.series_id, e.year)
      .first<AnyRow>();
    if (prev) {
      prevJson = {
        edition_id: prev.edition_id,
        year: Number(prev.year),
        start_date: normDate(prev.start_date),
        end_date: normDate(prev.end_date),
        cfp_deadline: normDate(prev.cfp_deadline),
        cfp_status: prev.cfp_status ?? null,
        acceptance_date: normDate(prev.acceptance_date),
        registration_deadline: normDate(prev.registration_deadline),
        program_publication: normDate(prev.program_publication),
      };
    }
  }

  const { results: seRows } = await db.prepare("SELECT * FROM edition WHERE series_id = ? AND status <> 'gone' ORDER BY year").bind(e.series_id).all<AnyRow>();
  const seriesEditions: AnyRow[] = [];
  for (const row of seRows) {
    const has = await db.prepare("SELECT 1 AS x FROM session WHERE edition_id = ? LIMIT 1").bind(row.edition_id).first<AnyRow>();
    seriesEditions.push({
      edition_id: row.edition_id,
      year: Number(row.year),
      status: row.status,
      city: row.city ?? null,
      country: row.country ?? null,
      start_date: normDate(row.start_date),
      end_date: normDate(row.end_date),
      host_institution: row.host_institution ?? null,
      website_url: row.website_url ?? null,
      program_url: row.program_url ?? null,
      has_program: Boolean(has),
    });
  }

  const [summary, openness, nextCfp, topInsts, jelProfile, sessions] = await Promise.all([
    db.prepare("SELECT * FROM mv_conference_summary WHERE edition_id = ?").bind(editionId).first<AnyRow>(),
    db.prepare("SELECT * FROM mv_conference_openness WHERE edition_id = ?").bind(editionId).first<AnyRow>(),
    db
      .prepare(
        `SELECT edition_id, year, cfp_deadline, cfp_status FROM edition
         WHERE series_id = ? AND status <> 'gone' AND cfp_deadline IS NOT NULL
           AND cfp_deadline BETWEEN date(?, '-3 days') AND date(?, '+550 days')
         ORDER BY cfp_deadline LIMIT 1`,
      )
      .bind(e.series_id, today, today)
      .first<AnyRow>(),
    db.prepare("SELECT * FROM mv_conference_top_institutions WHERE edition_id = ? ORDER BY papers DESC").bind(editionId).all<AnyRow>(),
    db.prepare("SELECT * FROM mv_conference_jel_profile WHERE edition_id = ? ORDER BY papers DESC").bind(editionId).all<AnyRow>(),
    db
      .prepare(
        `SELECT s.session_id, s.name, s.starts_at, s.room, s.ordinal,
                (SELECT COUNT(*) FROM paper p WHERE p.session_id = s.session_id) AS papers
         FROM session s WHERE s.edition_id = ?
         ORDER BY (s.ordinal IS NULL), s.ordinal, s.name`,
      )
      .bind(editionId)
      .all<AnyRow>(),
  ]);

  const latestStamp = (
    await db
      .prepare(
        `SELECT MAX(v) AS v FROM (
           SELECT MAX(captured_at) AS v FROM raw_file WHERE edition_id = ?
           UNION ALL SELECT MAX(finished_at) FROM extraction_run WHERE edition_id = ?)`,
      )
      .bind(editionId, editionId)
      .first<AnyRow>()
  )?.v;
  const stamp = [normTs(e.last_scanned_at), normTs(latestStamp)].filter(Boolean).sort().pop() ?? null;

  return {
    edition: { ...editionJson(e), last_updated: stamp },
    series_editions: seriesEditions,
    previous_edition: prevJson,
    series: { series_id: se.series_id, name: se.name, short_name: se.short_name, notes: se.notes ?? null },
    summary: summary
      ? {
          edition_id: summary.edition_id,
          series_id: summary.series_id,
          year: Number(summary.year),
          papers: Number(summary.papers),
          institutions: Number(summary.institutions),
          policy_papers: Number(summary.policy_papers),
        }
      : null,
    openness: openness
      ? {
          papers: Number(openness.papers),
          inst_n: Number(openness.inst_n),
          institutional_openness: openness.inst_hhi == null ? null : round4(1 - Number(openness.inst_hhi)),
          institution_top3_share: openness.institution_top3_share ?? null,
          country_n: Number(openness.country_n),
          geographic_openness: openness.country_hhi == null ? null : round4(1 - Number(openness.country_hhi)),
          country_top3_share: openness.country_top3_share ?? null,
          jel_n: Number(openness.jel_n),
          jel_diversity: openness.jel_hhi == null ? null : round4(1 - Number(openness.jel_hhi)),
          top_jel: openness.top_jel ?? null,
          top_jel_share: openness.top_jel_share ?? null,
          host_institution: openness.host_institution ?? null,
          host_share: openness.host_share ?? null,
        }
      : null,
    next_open_cfp: nextCfp
      ? {
          edition_id: nextCfp.edition_id,
          year: Number(nextCfp.year),
          cfp_deadline: normDate(nextCfp.cfp_deadline),
          cfp_status: nextCfp.cfp_status ?? null,
          days_left: daysBetween(normDate(nextCfp.cfp_deadline) as string, today),
        }
      : null,
    top_institutions: topInsts.results.map((t) => ({
      institution_id: t.institution_id,
      canonical_name: t.canonical_name,
      country: t.country ?? null,
      papers: Number(t.papers),
      share: Number(t.share),
    })),
    jel_profile: jelProfile.results.map((j) => ({
      edition_id: j.edition_id,
      jel_letter: j.jel_letter,
      jel_level2: j.jel_level2,
      papers: Number(j.papers),
    })),
    sessions: sessions.results.map((s) => ({
      session_id: s.session_id,
      name: s.name,
      starts_at: s.starts_at ?? null,
      room: s.room ?? null,
      papers: Number(s.papers),
    })),
  };
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/** `similar_conferences(p_edition_id, p_limit)` — cosine similarity on JEL levels. */
export async function similarConferences(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const editionId = String(args.p_edition_id ?? "");
  const limit = clamp(args.p_limit, 10, 1, 50);
  const { results: target } = await db
    .prepare("SELECT jel_level2, papers FROM mv_conference_jel_profile WHERE edition_id = ?")
    .bind(editionId)
    .all<{ jel_level2: string; papers: number }>();
  const targetMap = new Map(target.map((r) => [r.jel_level2, Number(r.papers)]));
  const targetNorm = Math.sqrt([...targetMap.values()].reduce((s, n) => s + n * n, 0));
  if (!targetNorm) return [];
  const { results: candidates } = await db
    .prepare("SELECT edition_id, jel_level2, papers FROM mv_conference_jel_profile WHERE edition_id <> ?")
    .bind(editionId)
    .all<{ edition_id: string; jel_level2: string; papers: number }>();
  const norms = new Map<string, number>();
  for (const r of candidates) norms.set(r.edition_id, (norms.get(r.edition_id) ?? 0) + Number(r.papers) ** 2);
  const dots = new Map<string, number>();
  for (const r of candidates) {
    const t = targetMap.get(r.jel_level2);
    if (t) dots.set(r.edition_id, (dots.get(r.edition_id) ?? 0) + Number(r.papers) * t);
  }
  const scored: { edition_id: string; similarity: number }[] = [];
  for (const [id, dot] of dots) {
    const n = Math.sqrt(norms.get(id) ?? 0);
    scored.push({ edition_id: id, similarity: n === 0 ? 0 : dot / (n * targetNorm) });
  }
  scored.sort((a, b) => b.similarity - a.similarity || a.edition_id.localeCompare(b.edition_id));
  const out: AnyRow[] = [];
  for (const s of scored.slice(0, limit)) {
    const e = await db.prepare("SELECT * FROM edition WHERE edition_id = ?").bind(s.edition_id).first<AnyRow>();
    if (!e || e.status === "gone") continue;
    const se = await db.prepare("SELECT name, short_name FROM series WHERE series_id = ?").bind(e.series_id).first<AnyRow>();
    out.push({
      edition_id: e.edition_id,
      series_id: e.series_id,
      name: se?.name ?? "",
      short_name: se?.short_name ?? "",
      year: Number(e.year),
      city: e.city ?? null,
      country: e.country ?? null,
      cfp_deadline: normDate(e.cfp_deadline),
      cfp_status: e.cfp_status ?? null,
      cfp_verified_at: normDate(e.cfp_verified_at),
      similarity: s.similarity,
    });
  }
  return out;
}

/** `get_conference_wrapped(p_series, p_year)` → JSON payload for the share card. */
export async function getConferenceWrapped(db: DB, args: Record<string, any> = {}): Promise<AnyRow | null> {
  const series = String(args.p_series ?? "");
  const year = Number(args.p_year);
  const e = await db
    .prepare("SELECT * FROM edition WHERE series_id = ? AND year = ? AND status <> 'gone' LIMIT 1")
    .bind(series, year)
    .first<AnyRow>();
  if (!e) return null;
  const se = await db.prepare("SELECT * FROM series WHERE series_id = ?").bind(series).first<AnyRow>();
  let title = se?.name ?? series;
  if (!title.includes(String(e.year))) title = `${title} ${e.year}`;
  const summary = await db.prepare("SELECT papers FROM mv_conference_summary WHERE edition_id = ?").bind(e.edition_id).first<AnyRow>();
  const openness = await db.prepare("SELECT inst_n, country_n, country_top3_share FROM mv_conference_openness WHERE edition_id = ?").bind(e.edition_id).first<AnyRow>();
  const papers = Number(summary?.papers ?? 0);
  const instN = Number(openness?.inst_n ?? summary?.papers ?? 0);
  const countryN = Number(openness?.country_n ?? 0);
  const top3 = openness?.country_top3_share == null ? null : Number(openness.country_top3_share);
  const tier =
    papers >= 1 && papers <= 24 ? "Small (under 25)" :
    papers >= 25 && papers <= 79 ? "Medium (25–79)" :
    papers >= 80 && papers <= 199 ? "Large (80–199)" :
    papers > 199 ? "Flagship (200+)" : null;

  const { results: insts } = await db
    .prepare("SELECT institution_id, canonical_name, papers, share FROM mv_conference_top_institutions WHERE edition_id = ? ORDER BY papers DESC, canonical_name LIMIT 5")
    .bind(e.edition_id)
    .all<AnyRow>();
  const topInstitutions: AnyRow[] = [];
  for (const r of insts) {
    const inst = await db.prepare("SELECT country FROM institution WHERE institution_id = ?").bind(r.institution_id).first<AnyRow>();
    const iso2 = inst?.country ? (ISO2[String(inst.country).toLowerCase()] ?? null) : null;
    topInstitutions.push({
      institution_id: r.institution_id,
      name: r.canonical_name,
      iso2,
      papers: Number(r.papers),
      share_pct: Math.round(Number(r.share) * 1000) / 10,
    });
  }

  const { results: jelRows } = await db
    .prepare("SELECT jel_level2, papers FROM mv_conference_jel_profile WHERE edition_id = ? AND jel_level2 IS NOT NULL ORDER BY papers DESC, jel_level2 LIMIT 5")
    .bind(e.edition_id)
    .all<AnyRow>();
  const descs = await db.prepare("SELECT code, description FROM mv_jel_descriptions ORDER BY code").all<{ code: string; description: string }>();
  const maxPapers = jelRows.length ? Number(jelRows[0].papers) : 0;
  const topics = jelRows.map((j) => {
    const code = j.jel_level2 as string;
    const row = descs.results.find((d) => d.code.startsWith(`${code}_`)) ?? descs.results.find((d) => d.code.startsWith(code));
    let name = code;
    if (row?.description) {
      for (const seg of row.description.split(", ")) {
        const trimmed = seg.trim();
        const dot = trimmed.indexOf(".");
        const codePart = dot >= 0 ? trimmed.slice(0, dot).trim() : "";
        if (codePart === code) { name = trimmed.slice(dot + 1).trim(); break; }
      }
    }
    return {
      jel_code: code,
      name,
      papers: Number(j.papers),
      share_pct: maxPapers ? Math.round((Number(j.papers) * 1000) / maxPapers) / 10 : 0,
      max_papers: maxPapers,
    };
  });

  const start = normDate(e.start_date);
  const end = normDate(e.end_date);
  let dateLabel: string | null = null;
  if (start) {
    if (!end || end === start) dateLabel = formatDay(start);
    else dateLabel = `${formatDay(start, false)} – ${formatDay(end)}`;
  }
  const cityCountry = [e.city, e.country].filter((v) => v != null && String(v).trim() !== "").join(", ") || null;

  return {
    meta: {
      series: e.series_id,
      year: Number(e.year),
      title,
      host: e.host_institution ?? null,
      city_country: cityCountry,
      date_label: dateLabel,
      short_url: `econwip.eu/conferences/${e.series_id}/${e.year}`,
    },
    summary: {
      paper_count: papers,
      size_tier: tier,
      country_count: countryN,
      top3_country_share_pct: top3 == null ? null : Math.round(top3 * 1000) / 10,
      institution_count: instN,
    },
    top_institutions: topInstitutions,
    top_topics: topics,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function formatDay(iso: string, withYear = true): string {
  const [y, m, d] = iso.split("-").map((x) => Number(x));
  return `${String(d).padStart(2, "0")} ${MONTHS[(m - 1) % 12]} ${withYear ? y : ""}`.trim();
}

/** `get_conference_edition(p_edition_id)` — page + similar + wrapped + counts. */
export async function getConferenceEdition(db: DB, args: Record<string, any> = {}): Promise<AnyRow | null> {
  const editionId = String(args.p_edition_id ?? "");
  const page = await getConferencePage(db, { p_edition_id: editionId });
  if (!page) return null;
  const series = page.edition.series_id as string;
  const year = Number(page.edition.year);
  const [similar, wrapped, counts] = await Promise.all([
    similarConferences(db, { p_edition_id: editionId, p_limit: 3 }),
    getConferenceWrapped(db, { p_series: series, p_year: year }),
    db
      .prepare(
        `SELECT cs.edition_id, cs.papers FROM mv_conference_summary cs
         WHERE cs.edition_id IN (SELECT edition_id FROM edition WHERE series_id = ?)`,
      )
      .bind(series)
      .all<AnyRow>(),
  ]);
  return {
    ...page,
    similar,
    wrapped,
    edition_counts: counts.results.map((r) => ({ edition_id: r.edition_id, papers: Number(r.papers) })),
  };
}

/** `get_series_hub(p_series_id)` — series + editions + top institutions. */
export async function getSeriesHub(db: DB, args: Record<string, any> = {}): Promise<AnyRow | null> {
  const seriesId = String(args.p_series_id ?? "");
  const series = await db.prepare("SELECT series_id, name, short_name FROM series WHERE series_id = ?").bind(seriesId).first<AnyRow>();
  const { results: editions } = await db
    .prepare(
      `SELECT e.*, cs.papers AS sum_papers, cs.institutions AS sum_institutions
       FROM edition e LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
       WHERE e.series_id = ? AND e.status <> 'gone' ORDER BY e.year DESC`,
    )
    .bind(seriesId)
    .all<AnyRow>();
  const today = todayIso();
  const edOut: AnyRow[] = [];
  for (const e of editions) {
    const topJels = await topJelForEdition(db, e.edition_id, 3);
    edOut.push({
      edition_id: e.edition_id,
      year: Number(e.year),
      status: e.status,
      city: e.city ?? null,
      country: e.country ?? null,
      start_date: normDate(e.start_date),
      end_date: normDate(e.end_date),
      cfp_deadline: normDate(e.cfp_deadline),
      cfp_status: e.cfp_status ?? null,
      cfp_verified_at: normDate(e.cfp_verified_at),
      days_until_cfp: e.cfp_deadline ? daysBetween(normDate(e.cfp_deadline) as string, today) : null,
      host_institution: e.host_institution ?? null,
      website_url: e.website_url ?? null,
      program_url: e.program_url ?? null,
      papers: Number(e.sum_papers ?? 0),
      institutions: Number(e.sum_institutions ?? 0),
      top_jels: topJels,
    });
  }
  const { results: topInsts } = await db
    .prepare(
      `SELECT t.institution_id, t.canonical_name, SUM(t.papers) AS papers
       FROM mv_conference_top_institutions t JOIN edition e ON e.edition_id = t.edition_id
       WHERE e.series_id = ? AND e.status <> 'gone'
       GROUP BY t.institution_id, t.canonical_name ORDER BY papers DESC LIMIT 10`,
    )
    .bind(seriesId)
    .all<AnyRow>();
  return {
    series: series ?? null,
    editions: edOut,
    top_institutions: topInsts.map((t) => ({ institution_id: t.institution_id, canonical_name: t.canonical_name, papers: Number(t.papers) })),
  };
}

async function loadDeadlineContext(db: DB) {
  const { results: rows } = await db
    .prepare(
      `SELECT e.*, se.name AS series_name, se.short_name AS series_short_name
       FROM edition e JOIN series se ON se.series_id = e.series_id
       WHERE e.status <> 'gone' AND e.cfp_deadline IS NOT NULL`,
    )
    .all<AnyRow>();
  const { results: summaries } = await db.prepare("SELECT edition_id, papers, institutions FROM mv_conference_summary").all<AnyRow>();
  const { results: profiles } = await db
    .prepare("SELECT edition_id, jel_level2, papers FROM mv_conference_jel_profile WHERE jel_level2 IS NOT NULL ORDER BY papers DESC")
    .all<AnyRow>();
  const { results: editions } = await db
    .prepare("SELECT edition_id, series_id, year FROM edition WHERE status <> 'gone'")
    .all<AnyRow>();
  const summaryMap = new Map((summaries ?? []).map((r) => [r.edition_id, r]));
  const profileByEdition = new Map<string, { code: string; papers: number }[]>();
  for (const p of profiles ?? []) {
    const arr = profileByEdition.get(p.edition_id) ?? [];
    arr.push({ code: p.jel_level2, papers: Number(p.papers) });
    profileByEdition.set(p.edition_id, arr);
  }
  const lastBySeries = new Map<string, { edition_id: string; year: number; papers: number; institutions: number; topJels: string[] }>();
  for (const e of editions ?? []) {
    const s = summaryMap.get(e.edition_id);
    if (!s || Number(s.papers) <= 0) continue;
    const cur = lastBySeries.get(e.series_id);
    if (!cur || Number(e.year) > cur.year) {
      const topJels = (profileByEdition.get(e.edition_id) ?? []).slice(0, 3).map((j) => j.code);
      lastBySeries.set(e.series_id, { edition_id: e.edition_id, year: Number(e.year), papers: Number(s.papers), institutions: Number(s.institutions), topJels });
    }
  }
  return { rows, summaryMap, profileByEdition, lastBySeries };
}

function shapeDeadlineRow(e: AnyRow, ctx: Awaited<ReturnType<typeof loadDeadlineContext>>, total: number): AnyRow {
  const le = ctx.lastBySeries.get(e.series_id);
  return {
    edition_id: e.edition_id, series_id: e.series_id, name: e.series_name, short_name: e.series_short_name,
    year: Number(e.year), city: e.city ?? null, country: e.country ?? null,
    start_date: normDate(e.start_date), end_date: normDate(e.end_date),
    cfp_deadline: normDate(e.cfp_deadline), cfp_status: e.cfp_status ?? null,
    cfp_verified_at: normDate(e.cfp_verified_at),
    days_until_cfp: daysBetween(normDate(e.cfp_deadline) as string, todayIso()),
    papers: le?.papers ?? 0, institutions: le?.institutions ?? 0, top_jels: le?.topJels ?? [],
    last_edition_id: le?.edition_id ?? null, last_year: le?.year ?? null, total_count: total,
  };
}

/** `get_deadlines(p_jel, p_include_closed, p_limit)` — 4 queries total. */
export async function getDeadlines(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const today = todayIso();
  const code = String(args.p_jel ?? "").trim().toUpperCase() || null;
  const includeClosed = Boolean(args.p_include_closed);
  const limit = clamp(args.p_limit, 200, 1, 500);
  const ctx = await loadDeadlineContext(db);
  let candidates = ctx.rows.filter((e) => includeClosed || String(e.cfp_deadline ?? "").slice(0, 10) >= today);
  if (code) {
    const matches = new Set<string>();
    for (const [seriesId, le] of ctx.lastBySeries) {
      if (le.topJels.some((c) => jelMatches(c, [code]))) matches.add(seriesId);
    }
    candidates = candidates.filter((e) => matches.has(e.series_id));
  }
  candidates.sort((a, b) => {
    const ad = String(a.cfp_deadline).slice(0, 10);
    const bd = String(b.cfp_deadline).slice(0, 10);
    const aOpen = ad >= today ? 1 : 0;
    const bOpen = bd >= today ? 1 : 0;
    if (aOpen !== bOpen) return bOpen - aOpen;
    return aOpen ? ad.localeCompare(bd) : bd.localeCompare(ad);
  });
  const total = candidates.length;
  return candidates.slice(0, limit).map((e) => shapeDeadlineRow(e, ctx, total));
}

/** `get_home_deadlines(p_limit)` — same bulk context. */
export async function getHomeDeadlines(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const today = todayIso();
  const limit = clamp(args.p_limit, 20, 1, 200);
  const ctx = await loadDeadlineContext(db);
  const candidates = [...ctx.rows].sort((a, b) => {
    const ad = String(a.cfp_deadline).slice(0, 10);
    const bd = String(b.cfp_deadline).slice(0, 10);
    const aOpen = ad >= today ? 1 : 0;
    const bOpen = bd >= today ? 1 : 0;
    if (aOpen !== bOpen) return bOpen - aOpen;
    return aOpen ? ad.localeCompare(bd) : bd.localeCompare(ad);
  });
  const total = candidates.length;
  return candidates.slice(0, limit).map((e) => {
    const row = shapeDeadlineRow(e, ctx, total);
    row.top_jels = (row.top_jels as string[]).slice(0, 2);
    return row;
  });
}

/** `get_home_corpus_cards(p_limit)` — 3 queries total. */
export async function getHomeCorpusCards(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const limit = clamp(args.p_limit, 3, 1, 12);
  const { results } = await db
    .prepare(
      `SELECT e.edition_id, e.series_id, e.year, e.city, e.country, e.start_date, e.created_at,
              cs.papers, cs.institutions, se.name AS series_name, se.short_name AS series_short_name
       FROM edition e
       JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id AND cs.papers >= 5
       JOIN series se ON se.series_id = e.series_id
       WHERE e.start_date IS NOT NULL AND e.status <> 'gone'
       ORDER BY e.start_date DESC LIMIT ?`,
    )
    .bind(limit)
    .all<AnyRow>();
  if (!results.length) return [];
  const ids = results.map((r) => r.edition_id);
  const { results: tops } = await db
    .prepare(
      `SELECT t.edition_id, t.institution_id, t.canonical_name, t.papers, t.share,
              COALESCE(t.country, i.country) AS country
       FROM mv_conference_top_institutions t
       LEFT JOIN mv_institution_summary i ON i.institution_id = t.institution_id
       WHERE t.edition_id IN (${ids.map(() => "?").join(", ")})
       ORDER BY t.papers DESC`,
    )
    .bind(...ids)
    .all<AnyRow>();
  const topByEdition = new Map<string, AnyRow[]>();
  for (const t of tops) {
    const list = topByEdition.get(t.edition_id) ?? [];
    if (list.length < 4) list.push({
      institution_id: t.institution_id, canonical_name: t.canonical_name,
      country: t.country ?? null, papers: Number(t.papers), share: Number(t.share),
    });
    topByEdition.set(t.edition_id, list);
  }
  return results.map((p) => ({
    edition_id: p.edition_id, series_id: p.series_id,
    name: p.series_name ?? p.edition_id, short_name: p.series_short_name ?? p.series_name ?? p.edition_id,
    year: Number(p.year), city: p.city ?? null, country: p.country ?? null,
    start_date: normDate(p.start_date), added_at: normTs(p.created_at),
    papers: Number(p.papers), institutions: Number(p.institutions),
    top_institutions: topByEdition.get(p.edition_id) ?? [],
  }));
}

/** `get_conferences_by_jel(p_code, p_limit)` — single SQL query. */
export async function getConferencesByJel(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const code = String(args.p_code ?? "").trim().toUpperCase();
  const limit = clamp(args.p_limit, 400, 1, 1000);
  if (!code) return [];
  const len = code.length;
  const { results } = await db
    .prepare(
      `WITH per_edition AS (
         SELECT p.edition_id, SUM(p.papers) AS papers,
                CASE WHEN s.papers > 0 THEN ROUND(SUM(p.papers) * 1.0 / s.papers, 6) ELSE NULL END AS share
         FROM mv_conference_jel_profile p
         JOIN mv_conference_summary s ON s.edition_id = p.edition_id
         WHERE p.jel_level2 IS NOT NULL
           AND ((? = 1 AND substr(p.jel_level2,1,1) = ?) OR substr(p.jel_level2,1,2) = ?)
         GROUP BY p.edition_id
       ), ranked AS (
         SELECT e.series_id, se.name, se.short_name, e.edition_id, e.year, e.city, e.country,
                e.cfp_deadline, e.cfp_status, e.cfp_verified_at, m.papers,
                COALESCE(cs.papers, 0) AS program_papers, m.share,
                ROW_NUMBER() OVER (PARTITION BY e.series_id ORDER BY m.papers DESC, e.year DESC) AS rn
         FROM per_edition m
         JOIN edition e ON e.edition_id = m.edition_id AND e.status <> 'gone'
         JOIN series se ON se.series_id = e.series_id
         LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
       )
       SELECT series_id, name, short_name, edition_id, year, city, country, cfp_deadline,
              cfp_status, cfp_verified_at, papers, program_papers, share
       FROM ranked WHERE rn = 1 ORDER BY papers DESC, name LIMIT ?`,
    )
    .bind(code.length === 1 ? 1 : 0, code[0], code.slice(0, 2), limit)
    .all<AnyRow>();
  return results.map((r) => ({
    series_id: r.series_id, name: r.name, short_name: r.short_name, edition_id: r.edition_id,
    year: Number(r.year), city: r.city ?? null, country: r.country ?? null,
    cfp_deadline: normDate(r.cfp_deadline), cfp_status: r.cfp_status ?? null,
    cfp_verified_at: normDate(r.cfp_verified_at), papers: Number(r.papers),
    program_papers: Number(r.program_papers), share: r.share == null ? null : Number(r.share),
  }));
}

/** `get_jel_subcodes(p_code)` */
export async function getJelSubcodes(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const code = String(args.p_code ?? "").trim().toUpperCase();
  if (!code) return [];
  if (code.length === 1) {
    const { results } = await db
      .prepare(
        `SELECT jel_level2 AS code, NULL AS description, COUNT(DISTINCT paper_id) AS papers, COUNT(DISTINCT edition_id) AS conferences
         FROM mv_paper_facts WHERE jel_letter = ? AND jel_level2 IS NOT NULL
         GROUP BY jel_level2 ORDER BY papers DESC`,
      )
      .bind(code)
      .all<AnyRow>();
    return results.map((r) => ({ ...r, code: r.code, papers: Number(r.papers), conferences: Number(r.conferences) }));
  }
  const { results } = await db
    .prepare(
      `SELECT j.code, MAX(j.code_description) AS description, COUNT(DISTINCT f.paper_id) AS papers, COUNT(DISTINCT f.edition_id) AS conferences
       FROM mv_current_paper_jel j JOIN mv_paper_facts f ON f.paper_id = j.paper_id
       WHERE substr(j.code, 1, ?) = ? AND length(j.code) > ?
       GROUP BY j.code ORDER BY papers DESC`,
    )
    .bind(code.length, code, code.length)
    .all<AnyRow>();
  return results.map((r) => ({ ...r, papers: Number(r.papers), conferences: Number(r.conferences) }));
}

/** `get_jel_conferences(p_code, p_limit)` — one SQL query (window per series). */
export async function getJelConferences(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const code = String(args.p_code ?? "").trim().toUpperCase();
  const limit = clamp(args.p_limit, 15, 1, 100);
  if (!code) return [];
  const len = code.length;
  const { results } = await db
    .prepare(
      `WITH matched AS (
         SELECT edition_id, COUNT(DISTINCT paper_id) AS papers
         FROM mv_paper_facts
         WHERE jel_code IS NOT NULL AND (
           (? = 1 AND jel_letter = ?) OR (? = 2 AND jel_level2 = ?) OR (? >= 3 AND jel_code = ?))
         GROUP BY edition_id HAVING papers > 0
       ), ranked AS (
         SELECT e.edition_id, e.series_id, se.name, se.short_name, e.year, e.city, e.country,
                e.cfp_deadline, e.cfp_status, e.cfp_verified_at, m.papers,
                COALESCE(cs.papers, 0) AS program_papers,
                CASE WHEN COALESCE(cs.papers,0) > 0 THEN ROUND(m.papers * 1.0 / cs.papers, 4) ELSE NULL END AS share,
                ROW_NUMBER() OVER (PARTITION BY e.series_id ORDER BY e.year DESC, e.start_date DESC, e.edition_id DESC) AS rn
         FROM matched m
         JOIN edition e ON e.edition_id = m.edition_id
         JOIN series se ON se.series_id = e.series_id
         LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
         WHERE e.status <> 'gone'
       )
       SELECT edition_id, series_id, name, short_name, year, city, country, cfp_deadline,
              cfp_status, cfp_verified_at, papers, program_papers, share
       FROM ranked WHERE rn = 1
       ORDER BY year DESC, papers DESC LIMIT ?`,
    )
    .bind(len, code, len, code, len, code, limit)
    .all<AnyRow>();
  return results.map((r) => ({
    edition_id: r.edition_id, series_id: r.series_id, name: r.name, short_name: r.short_name,
    year: Number(r.year), city: r.city ?? null, country: r.country ?? null,
    cfp_deadline: normDate(r.cfp_deadline), cfp_status: r.cfp_status ?? null,
    cfp_verified_at: normDate(r.cfp_verified_at), papers: Number(r.papers),
    program_papers: Number(r.program_papers), share: r.share == null ? null : Number(r.share),
  }));
}

/** `get_jel_institutions(p_code, p_limit)` */
export async function getJelInstitutions(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const code = String(args.p_code ?? "").trim().toUpperCase();
  const limit = clamp(args.p_limit, 15, 1, 100);
  if (!code) return [];
  const { results } = await db
    .prepare(
      `SELECT i.institution_id, i.canonical_name, i.country, COUNT(DISTINCT mi.paper_id) AS papers
       FROM mv_paper_institutions mi
       JOIN mv_paper_facts f ON f.paper_id = mi.paper_id
       JOIN institution i ON i.institution_id = mi.institution_id
       WHERE f.jel_code IS NOT NULL AND (
         (? = 1 AND f.jel_letter = ?) OR (? = 2 AND f.jel_level2 = ?) OR (? >= 3 AND f.jel_code = ?))
         AND i.ror_id IS NOT NULL
       GROUP BY i.institution_id ORDER BY papers DESC, i.canonical_name LIMIT ?`,
    )
    .bind(code.length, code, code.length, code, code.length, code, limit)
    .all<AnyRow>();
  return results.map((r) => ({ ...r, papers: Number(r.papers) }));
}

/** `get_institution_page(p_id)` */
export async function getInstitutionPage(db: DB, args: Record<string, any> = {}): Promise<AnyRow | null> {
  const id = String(args.p_id ?? "");
  const inst = await db.prepare("SELECT institution_id FROM institution WHERE institution_id = ? OR ror_id = ? LIMIT 1").bind(id, id).first<AnyRow>();
  if (!inst) return null;
  const iid = inst.institution_id as string;
  const summary = await db.prepare("SELECT * FROM mv_institution_summary WHERE institution_id = ?").bind(iid).first<AnyRow>();
  const { results: aliases } = await db
    .prepare("SELECT alias FROM institution_alias WHERE institution_id = ? ORDER BY alias")
    .bind(iid)
    .all<{ alias: string }>();
  const { results: tops } = await db
    .prepare("SELECT * FROM mv_institution_top_conferences WHERE institution_id = ? ORDER BY papers DESC")
    .bind(iid)
    .all<AnyRow>();
  const { results: jp } = await db
    .prepare("SELECT * FROM mv_institution_jel_profile WHERE institution_id = ? ORDER BY papers DESC")
    .bind(iid)
    .all<AnyRow>();
  return {
    institution: summary
      ? {
          institution_id: summary.institution_id,
          canonical_name: summary.canonical_name,
          ror_id: summary.ror_id,
          ror_status: summary.ror_status,
          country: summary.country,
          papers: Number(summary.papers),
          appearances: Number(summary.appearances),
          conferences: Number(summary.conferences),
          editions: Number(summary.editions),
        }
      : null,
    aliases: aliases.map((a) => a.alias),
    top_conferences: tops.map((t) => ({
      institution_id: t.institution_id,
      series_id: t.series_id,
      edition_id: t.edition_id,
      canonical_name: t.canonical_name,
      year: Number(t.year),
      papers: Number(t.papers),
    })),
    jel_profile: jp.map((j) => ({
      institution_id: j.institution_id,
      jel_letter: j.jel_letter,
      jel_level2: j.jel_level2,
      papers: Number(j.papers),
    })),
  };
}

/** `get_institution_page_parallel(p_id, p_jel_codes, p_series_id, p_q, p_offset, p_limit)` */
export async function getInstitutionPageParallel(db: DB, args: Record<string, any> = {}): Promise<AnyRow | null> {
  const id = String(args.p_id ?? "");
  const page = await getInstitutionPage(db, { p_id: id });
  if (!page) return null;
  const iid = page.institution?.institution_id ?? id;
  const papers = await searchPapers(db, {
    p_q: args.p_q ?? null,
    p_series_id: args.p_series_id ?? null,
    p_jel_codes: args.p_jel_codes ?? null,
    p_institution_id: iid,
    p_limit: args.p_limit ?? 50,
    p_offset: args.p_offset ?? 0,
  });
  const { results: seriesRows } = await db
    .prepare(
      `SELECT pi.institution_id, f.series_id, COUNT(DISTINCT pi.paper_id) AS papers
       FROM mv_paper_institutions pi JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
       WHERE pi.institution_id = ? GROUP BY pi.institution_id, f.series_id ORDER BY papers DESC`,
    )
    .bind(iid)
    .all<AnyRow>();
  return {
    page,
    papers,
    series: seriesRows.map((s) => ({ institution_id: s.institution_id, series_id: s.series_id, papers: Number(s.papers) })),
  };
}

/** `get_institution_series_counts(p_institution_ids, p_series_ids, p_edition_ids)` */
export async function getInstitutionSeriesCounts(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const instIds = ((args.p_institution_ids ?? []) as string[]).filter(Boolean);
  const seriesIds = ((args.p_series_ids ?? []) as string[]).filter(Boolean);
  const editionIds = args.p_edition_ids as string[] | null;
  if (!instIds.length || !seriesIds.length) return [];
  const instPh = placeholders(instIds.length);
  const seriesPh = placeholders(seriesIds.length);
  const params: unknown[] = [...instIds, ...seriesIds];
  let edClause = "";
  if (editionIds && editionIds.length) {
    edClause = ` AND f.edition_id IN (${placeholders(editionIds.length)})`;
    params.push(...editionIds);
  }
  const { results } = await db
    .prepare(
      `SELECT pi.institution_id, f.series_id, COUNT(DISTINCT pi.paper_id) AS papers
       FROM mv_paper_institutions pi JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
       WHERE pi.institution_id IN (${instPh}) AND f.series_id IN (${seriesPh})${edClause}
       GROUP BY pi.institution_id, f.series_id ORDER BY pi.institution_id, papers DESC`,
    )
    .bind(...params)
    .all<AnyRow>();
  return results.map((r) => ({ ...r, papers: Number(r.papers) }));
}

/** `get_institution_countries()` */
export async function getInstitutionCountries(db: DB): Promise<AnyRow[]> {
  const { results } = await db
    .prepare(
      `SELECT country, COUNT(*) AS institutions, COALESCE(SUM(papers), 0) AS papers
       FROM mv_institution_summary WHERE country IS NOT NULL AND country <> ''
       GROUP BY country ORDER BY country`,
    )
    .all<AnyRow>();
  return results.map((r) => ({ country: r.country, institutions: Number(r.institutions), papers: Number(r.papers) }));
}

/** `get_institution_paper_facets(p_id)` */
export async function getInstitutionPaperFacets(db: DB, args: Record<string, any> = {}): Promise<AnyRow> {
  const id = String(args.p_id ?? "");
  const { results: rows } = await db
    .prepare(
      `SELECT f.edition_id, f.series_id, f.year, COUNT(DISTINCT f.paper_id) AS n
       FROM mv_paper_institutions mi JOIN mv_paper_facts f ON f.paper_id = mi.paper_id
       WHERE mi.institution_id = ? GROUP BY f.edition_id, f.series_id, f.year`,
    )
    .bind(id)
    .all<AnyRow>();
  const conferences: AnyRow[] = [];
  for (const r of rows) {
    const se = await db.prepare("SELECT name FROM series WHERE series_id = ?").bind(r.series_id).first<AnyRow>();
    conferences.push({
      edition_id: r.edition_id,
      series_id: r.series_id,
      name: se?.name ?? String(r.series_id).toUpperCase(),
      year: Number(r.year),
      papers: Number(r.n),
    });
  }
  conferences.sort((a, b) => Number(b.year) - Number(a.year) || String(a.name).localeCompare(String(b.name)));
  const { results: jel } = await db
    .prepare(
      `SELECT DISTINCT j.code FROM mv_current_paper_jel j
       WHERE j.code IS NOT NULL AND j.paper_id IN (
         SELECT paper_id FROM mv_paper_institutions WHERE institution_id = ?)
       ORDER BY j.code`,
    )
    .bind(id)
    .all<{ code: string }>();
  return { conferences, jel: jel.map((r) => r.code) };
}

/** `get_edition_paper_facets(p_edition_id)` */
export async function getEditionPaperFacets(db: DB, args: Record<string, any> = {}): Promise<AnyRow> {
  const editionId = String(args.p_edition_id ?? "");
  const { results: inst } = await db
    .prepare(
      `SELECT mi.institution_id AS id, COUNT(DISTINCT mi.paper_id) AS n, i.canonical_name
       FROM mv_paper_institutions mi
       JOIN mv_paper_facts f ON f.paper_id = mi.paper_id AND f.edition_id = ?
       LEFT JOIN institution i ON i.institution_id = mi.institution_id
       GROUP BY mi.institution_id ORDER BY n DESC, COALESCE(i.canonical_name, mi.institution_id)`,
    )
    .bind(editionId)
    .all<AnyRow>();
  const { results: jel } = await db
    .prepare(
      `SELECT DISTINCT j.code FROM mv_current_paper_jel j
       WHERE j.paper_id IN (SELECT paper_id FROM mv_paper_facts WHERE edition_id = ?) AND j.code IS NOT NULL
       ORDER BY j.code`,
    )
    .bind(editionId)
    .all<{ code: string }>();
  return {
    institutions: inst.map((r) => ({ id: r.id, name: r.canonical_name ?? r.id, papers: Number(r.n) })),
    jel: jel.map((r) => r.code),
  };
}

/** `get_jel_paper_facets(p_code)` — two SQL aggregate queries. */
export async function getJelPaperFacets(db: DB, args: Record<string, any> = {}): Promise<AnyRow> {
  const code = String(args.p_code ?? "");
  const len = code.length;
  const prefix = len >= 3 ? code : len === 2 ? code.slice(0, 2) : code.slice(0, 1);
  const upper = prefix + "\uffff";
  const match = len >= 3 ? "j.code = ?" : "j.code >= ? AND j.code < ?";
  const matchParams = len >= 3 ? [prefix] : [prefix, upper];
  const { results: eds } = await db
    .prepare(
      `SELECT e.edition_id, e.series_id, se.name, e.year, COUNT(DISTINCT f.paper_id) AS n
       FROM mv_current_paper_jel j
       JOIN mv_paper_facts f ON f.paper_id = j.paper_id
       JOIN edition e ON e.edition_id = f.edition_id
       JOIN series se ON se.series_id = e.series_id
       WHERE ${match}
       GROUP BY e.edition_id, e.series_id, se.name, e.year
       ORDER BY e.year DESC, se.name`,
    )
    .bind(...matchParams)
    .all<AnyRow>();
  const { results: insts } = await db
    .prepare(
      `SELECT mi.institution_id AS id, COALESCE(i.canonical_name, mi.institution_id) AS name, COUNT(DISTINCT mi.paper_id) AS papers
       FROM mv_current_paper_jel j
       JOIN mv_paper_institutions mi ON mi.paper_id = j.paper_id
       LEFT JOIN institution i ON i.institution_id = mi.institution_id
       WHERE ${match}
       GROUP BY mi.institution_id
       ORDER BY papers DESC, name`,
    )
    .bind(...matchParams)
    .all<AnyRow>();
  return {
    conferences: eds.map((r) => ({ edition_id: r.edition_id, series_id: r.series_id, name: r.name ?? String(r.series_id).toUpperCase(), year: Number(r.year), papers: Number(r.n) })),
    institutions: insts.map((r) => ({ id: r.id, name: r.name, papers: Number(r.papers) })),
  };
}

/** `get_series_distinct_counts(p_series_id)` */
export async function getSeriesDistinctCounts(db: DB, args: Record<string, any> = {}): Promise<AnyRow> {
  const seriesId = String(args.p_series_id ?? "");
  const inst = await db
    .prepare(
      `SELECT COUNT(DISTINCT pi.institution_id) AS n FROM mv_paper_facts f
       JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
       JOIN institution i ON i.institution_id = pi.institution_id
       WHERE f.series_id = ? AND i.ror_id IS NOT NULL`,
    )
    .bind(seriesId)
    .first<AnyRow>();
  const country = await db
    .prepare(
      `SELECT COUNT(DISTINCT i.country) AS n FROM mv_paper_facts f
       JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
       JOIN institution i ON i.institution_id = pi.institution_id
       WHERE f.series_id = ? AND i.ror_id IS NOT NULL AND i.country IS NOT NULL`,
    )
    .bind(seriesId)
    .first<AnyRow>();
  const jel = await db
    .prepare("SELECT COUNT(DISTINCT jel_level2) AS n FROM mv_paper_facts WHERE series_id = ? AND jel_level2 IS NOT NULL")
    .bind(seriesId)
    .first<AnyRow>();
  return { institutions: Number(inst?.n ?? 0), countries: Number(country?.n ?? 0), jel: Number(jel?.n ?? 0) };
}

/** `series_latest_edition()` — latest live edition per series. */
export async function seriesLatestEdition(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const ids = ((args.series_id ?? []) as string[]).filter(Boolean);
  let rows: AnyRow[] = [];
  if (ids.length) {
    const { results } = await db
      .prepare(
        `SELECT e.series_id, e.edition_id, e.year, COALESCE(cs.papers,0) AS papers, COALESCE(cs.institutions,0) AS institutions
         FROM edition e LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
         WHERE e.status <> 'gone' AND e.series_id IN (${placeholders(ids.length)})
         ORDER BY e.series_id, (COALESCE(cs.papers,0) > 0) DESC, e.year DESC`,
      )
      .bind(...ids)
      .all<AnyRow>();
    rows = results;
  } else {
    const { results } = await db
      .prepare(
        `SELECT e.series_id, e.edition_id, e.year, COALESCE(cs.papers,0) AS papers, COALESCE(cs.institutions,0) AS institutions
         FROM edition e LEFT JOIN mv_conference_summary cs ON cs.edition_id = e.edition_id
         WHERE e.status <> 'gone'
         ORDER BY e.series_id, (COALESCE(cs.papers,0) > 0) DESC, e.year DESC`,
      )
      .all<AnyRow>();
    rows = results;
  }
  const seen = new Set<string>();
  const out: AnyRow[] = [];
  for (const r of rows) {
    if (seen.has(r.series_id)) continue;
    seen.add(r.series_id);
    out.push({ series_id: r.series_id, edition_id: r.edition_id, year: Number(r.year), papers: Number(r.papers), institutions: Number(r.institutions) });
  }
  return out;
}

/** `list_authors()` */
export async function listAuthors(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const offset = Math.max(0, Number(args.offset ?? 0) || 0);
  const limit = Math.min(1000, Math.max(1, Number(args.limit ?? 1000) || 1000));
  void limit;
  const { results } = await db
    .prepare("SELECT author_name_raw, appearances, papers FROM mv_author_summary ORDER BY appearances DESC, author_name_raw")
    .all<AnyRow>();
  return results.slice(offset);
}

/** `get_jel_descriptions()` */
export async function getJelDescriptions(db: DB): Promise<AnyRow[]> {
  const { results } = await db.prepare("SELECT code, description FROM mv_jel_descriptions ORDER BY code").all<AnyRow>();
  return results;
}

/** `get_edition_last_updated()` */
export async function getEditionLastUpdated(db: DB): Promise<AnyRow[]> {
  const { results } = await db
    .prepare(
      `SELECT e.edition_id,
              MAX(e.last_scanned_at, (SELECT MAX(rf.captured_at) FROM raw_file rf WHERE rf.edition_id = e.edition_id),
                  (SELECT MAX(xr.finished_at) FROM extraction_run xr WHERE xr.edition_id = e.edition_id)) AS last_updated
       FROM edition e WHERE e.status <> 'gone'`,
    )
    .all<{ edition_id: string; last_updated: string | null }>();
  return results.map((r) => ({ edition_id: r.edition_id, last_updated: normTs(r.last_updated) }));
}

/** `resolve_institution_slug(p_slug)` / `institution_slugs_for(p_ids)` / `resolve_author_slug` */
export async function resolveInstitutionSlug(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const slug = String(args.p_slug ?? "").trim().toLowerCase();
  const { results } = await db.prepare("SELECT institution_id, slug FROM entity_slug_institution WHERE slug = ? LIMIT 1").bind(slug).all<AnyRow>();
  return results;
}

export async function institutionSlugsFor(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const ids = ((args.p_ids ?? []) as string[]).filter(Boolean);
  if (!ids.length) return [];
  const { results } = await db
    .prepare(`SELECT institution_id, slug FROM entity_slug_institution WHERE institution_id IN (${placeholders(ids.length)})`)
    .bind(...ids)
    .all<AnyRow>();
  return results;
}

export async function resolveAuthorSlug(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const slug = String(args.p_slug ?? "").trim().toLowerCase();
  const { results } = await db
    .prepare("SELECT author_name_raw, author_key, slug FROM entity_slug_author WHERE slug = ? LIMIT 1")
    .bind(slug)
    .all<AnyRow>();
  return results;
}

export async function authorSlugsFor(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const keys = ((args.p_keys ?? []) as string[]).filter(Boolean);
  if (!keys.length) return [];
  const { results } = await db
    .prepare(`SELECT author_key, slug FROM entity_slug_author WHERE author_key IN (${placeholders(keys.length)})`)
    .bind(...keys)
    .all<AnyRow>();
  return results;
}

/** `get_jel_page(p_code)` */
export async function getJelPage(db: DB, args: Record<string, any> = {}): Promise<AnyRow> {
  const code = String(args.p_code ?? "").trim().toUpperCase();
  const baseline = await db
    .prepare("SELECT * FROM mv_global_jel_baseline WHERE code = ? OR level2 = ? ORDER BY papers DESC")
    .bind(code, code)
    .all<AnyRow>();
  const byConf = await db
    .prepare(
      `SELECT jel_level2, edition_id, papers, share_of_conference FROM (
         SELECT jel_level2, edition_id, papers,
                ROUND(papers * 1.0 / NULLIF(SUM(papers) OVER (PARTITION BY edition_id), 0), 6) AS share_of_conference
         FROM mv_jel_by_conference) WHERE jel_level2 = ? ORDER BY papers DESC LIMIT 50`,
    )
    .bind(code)
    .all<AnyRow>();
  return {
    code,
    level: code.length === 1 ? "level1" : "level2",
    baseline: baseline.results.map((b) => ({ level: b.level, code: b.code, level2: b.level2, papers: Number(b.papers), share: Number(b.share) })),
    by_conference: byConf.results,
  };
}

/** `get_alert_signals(p_target_date)` */
export async function getAlertSignals(db: DB, args: Record<string, any> = {}): Promise<AnyRow[]> {
  const target = String(args.p_target_date ?? "");
  const { results: targets } = await db
    .prepare("SELECT edition_id, series_id FROM edition WHERE cfp_deadline = ?")
    .bind(target)
    .all<AnyRow>();
  const out: AnyRow[] = [];
  for (const t of targets) {
    const latest = await db
      .prepare("SELECT edition_id FROM mv_paper_facts WHERE series_id = ? GROUP BY edition_id ORDER BY edition_id DESC LIMIT 1")
      .bind(t.series_id)
      .first<AnyRow>();
    let institutionIds: string[] = [];
    let jelLetters: string[] = [];
    if (latest) {
      const inst = await db
        .prepare(
          `SELECT DISTINCT pi.institution_id FROM mv_paper_institutions pi
           JOIN mv_paper_facts f ON f.paper_id = pi.paper_id AND f.edition_id = ?`,
        )
        .bind(latest.edition_id)
        .all<{ institution_id: string }>();
      institutionIds = inst.results.map((r) => r.institution_id);
      const jel = await db
        .prepare("SELECT DISTINCT jel_letter FROM mv_conference_jel_profile WHERE edition_id = ? AND jel_letter IS NOT NULL")
        .bind(latest.edition_id)
        .all<{ jel_letter: string }>();
      jelLetters = jel.results.map((r) => r.jel_letter);
    }
    out.push({ edition_id: t.edition_id, series_id: t.series_id, institution_ids: institutionIds, jel_letters: jelLetters });
  }
  return out;
}

export { getPaperAuthorsDetail };
