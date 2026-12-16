import { type AnyRow, type DB, clamp } from "./shared";

/**
 * Cross-entity relations used by the institution and conference-edition pages:
 *
 *   get_institution_relations(p_id)
 *     → { peers, coaffiliation, coauthoring }
 *     peers: closest institutions by paper volume + JEL topic mix.
 *     coaffiliation: institutions sharing an author (dual affiliation, same
 *                    paper_author row matched to both institutions).
 *     coauthoring: institutions whose researchers co-author with this
 *                  institution's researchers (two distinct authors on a paper;
 *                  may be this same institution).
 *
 *   get_edition_common_presenters(p_edition_id, p_limit)
 *     → other conference editions (other series) with the most presenters in
 *       common with this edition.
 *
 * Pure reads over the precomputed serving aggregates + base author tables.
 */

const PEER_LIMIT = 8;
const COAUTHOR_LIMIT = 8;

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export type InstitutionRelationRow = {
  institution_id: string;
  canonical_name: string;
  slug: string | null;
  country: string | null;
  papers: number;
};

export type PeerInstitutionRow = InstitutionRelationRow & {
  similarity: number;
  topic_similarity: number;
  volume_similarity: number;
};

export type CoauthoringInstitutionRow = InstitutionRelationRow & {
  shared_papers: number;
};
export type CoaffiliationInstitutionRow = CoauthoringInstitutionRow;

export async function getInstitutionRelations(
  db: DB,
  args: Record<string, any> = {},
): Promise<{
  peers: PeerInstitutionRow[];
  coaffiliation: CoaffiliationInstitutionRow[];
  coauthoring: CoauthoringInstitutionRow[];
}> {
  const rawId = String(args.p_id ?? "").trim();
  if (!rawId) return { peers: [], coaffiliation: [], coauthoring: [] };
  const inst = await db
    .prepare("SELECT institution_id FROM institution WHERE institution_id = ? OR ror_id = ? LIMIT 1")
    .bind(rawId, rawId)
    .first<{ institution_id: string }>();
  if (!inst) return { peers: [], coaffiliation: [], coauthoring: [] };
  const id = inst.institution_id;

  const summary = await db
    .prepare("SELECT papers FROM mv_institution_summary WHERE institution_id = ?")
    .bind(id)
    .first<{ papers: number }>();
  const targetPapers = Number(summary?.papers ?? 0);

  const { results: profile } = await db
    .prepare(
      "SELECT jel_level2, papers FROM mv_institution_jel_profile WHERE institution_id = ? AND jel_level2 IS NOT NULL",
    )
    .bind(id)
    .all<{ jel_level2: string; papers: number }>();
  const targetNorm = Math.sqrt(profile.reduce((sum, row) => sum + Number(row.papers) ** 2, 0));

  // Candidate profiles sharing at least one JEL level-2 code with the target.
  // The cosine dot/norm terms are aggregated in SQL; the volume-similarity blend
  // is applied in JS so it stays easy to read and test.
  const { results: candidates } = await db
    .prepare(
      `SELECT p.institution_id, SUM(p.papers * p.papers) AS sq, SUM(p.papers * t.papers) AS dot,
              s.canonical_name, s.country, s.papers, es.slug
       FROM mv_institution_jel_profile p
       JOIN (
         SELECT jel_level2, papers FROM mv_institution_jel_profile
         WHERE institution_id = ? AND jel_level2 IS NOT NULL
       ) t ON t.jel_level2 = p.jel_level2
       JOIN mv_institution_summary s ON s.institution_id = p.institution_id
       JOIN institution i ON i.institution_id = p.institution_id
       LEFT JOIN entity_slug_institution es ON es.institution_id = p.institution_id
       WHERE p.institution_id <> ? AND p.jel_level2 IS NOT NULL
         AND i.ror_id IS NOT NULL AND s.papers >= 3
       GROUP BY p.institution_id`,
    )
    .bind(id, id)
    .all<AnyRow>();

  const peers: PeerInstitutionRow[] = [];
  if (targetNorm > 0 && targetPapers > 0) {
    for (const row of candidates) {
      const candNorm = Math.sqrt(Number(row.sq ?? 0));
      const topic = candNorm > 0 ? Number(row.dot ?? 0) / (candNorm * targetNorm) : 0;
      const papers = Number(row.papers ?? 0);
      const volume = Math.max(targetPapers, papers) > 0 ? Math.min(targetPapers, papers) / Math.max(targetPapers, papers) : 0;
      const similarity = round4(0.7 * topic + 0.3 * volume);
      if (topic <= 0) continue;
      peers.push({
        institution_id: row.institution_id,
        canonical_name: row.canonical_name,
        slug: row.slug ?? null,
        country: row.country ?? null,
        papers,
        similarity,
        topic_similarity: round4(topic),
        volume_similarity: round4(volume),
      });
    }
    peers.sort(
      (a, b) =>
        b.similarity - a.similarity ||
        b.topic_similarity - a.topic_similarity ||
        b.papers - a.papers ||
        a.canonical_name.localeCompare(b.canonical_name),
    );
  }

  // D1 has no v_approved_match view, so each affiliation_match reference
  // repeats the approved rule: status auto/confirmed, institution set, not
  // superseded by a newer match row.
  const mineCte = `
    WITH mine AS (
      SELECT DISTINCT am.paper_author_id, pa.paper_id
      FROM affiliation_match am
      JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
      WHERE am.institution_id = ?
        AND am.institution_id IS NOT NULL
        AND am.status IN ('auto', 'confirmed')
        AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am.affiliation_match_id)
        AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    )`;

  // Co-affiliation: the SAME paper_author row has approved matches to both the
  // target institution and Y (a researcher listing two affiliations).
  const { results: coaffiliationRows } = await db
    .prepare(
      `${mineCte}
       SELECT am2.institution_id, i.canonical_name, i.country, s.papers, es.slug,
              COUNT(DISTINCT m.paper_id) AS shared_papers
       FROM mine m
       JOIN affiliation_match am2
         ON am2.paper_author_id = m.paper_author_id
        AND am2.institution_id IS NOT NULL
        AND am2.institution_id <> ?
        AND am2.status IN ('auto', 'confirmed')
        AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am2.affiliation_match_id)
       JOIN institution i ON i.institution_id = am2.institution_id AND i.ror_id IS NOT NULL
       LEFT JOIN mv_institution_summary s ON s.institution_id = am2.institution_id
       LEFT JOIN entity_slug_institution es ON es.institution_id = am2.institution_id
       GROUP BY am2.institution_id, i.canonical_name, i.country, s.papers, es.slug
       ORDER BY shared_papers DESC, s.papers DESC, i.canonical_name
       LIMIT ?`,
    )
    .bind(id, id, COAUTHOR_LIMIT)
    .all<AnyRow>();

  // Co-authorship: two DISTINCT paper_author rows (authors) on the same paper,
  // one approved for the target and the other approved for Y. Y may equal the
  // target (two different researchers from the same institution).
  const { results: coauthoringRows } = await db
    .prepare(
      `${mineCte}
       SELECT am2.institution_id, i.canonical_name, i.country, s.papers, es.slug,
              COUNT(DISTINCT other.paper_id) AS shared_papers
       FROM mine m
       JOIN paper_author other
         ON other.paper_id = m.paper_id
        AND other.paper_author_id <> m.paper_author_id
        AND (other.role IS NULL OR other.role NOT IN ('discussant', 'chair', 'organizer'))
       JOIN affiliation_match am2
         ON am2.paper_author_id = other.paper_author_id
        AND am2.institution_id IS NOT NULL
        AND am2.status IN ('auto', 'confirmed')
        AND NOT EXISTS (SELECT 1 FROM affiliation_match newer WHERE newer.supersedes = am2.affiliation_match_id)
       JOIN institution i ON i.institution_id = am2.institution_id AND i.ror_id IS NOT NULL
       LEFT JOIN mv_institution_summary s ON s.institution_id = am2.institution_id
       LEFT JOIN entity_slug_institution es ON es.institution_id = am2.institution_id
       GROUP BY am2.institution_id, i.canonical_name, i.country, s.papers, es.slug
       ORDER BY shared_papers DESC, s.papers DESC, i.canonical_name
       LIMIT ?`,
    )
    .bind(id, COAUTHOR_LIMIT)
    .all<AnyRow>();

  const toRelationRows = (rows: AnyRow[]): CoauthoringInstitutionRow[] =>
    rows.map((row) => ({
      institution_id: row.institution_id,
      canonical_name: row.canonical_name,
      slug: row.slug ?? null,
      country: row.country ?? null,
      papers: Number(row.papers ?? 0),
      shared_papers: Number(row.shared_papers ?? 0),
    }));

  return {
    peers: peers.slice(0, PEER_LIMIT),
    coaffiliation: toRelationRows(coaffiliationRows),
    coauthoring: toRelationRows(coauthoringRows),
  };
}

export type CommonPresenterConferenceRow = {
  edition_id: string;
  series_id: string;
  name: string;
  short_name: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  common_presenters: number;
};

const NON_PRESENTER_ROLES = "('discussant', 'chair', 'organizer')";

export async function getEditionCommonPresenters(
  db: DB,
  args: Record<string, any> = {},
): Promise<CommonPresenterConferenceRow[]> {
  const editionId = String(args.p_edition_id ?? "").trim();
  const limit = clamp(args.p_limit, 5, 1, 20);
  if (!editionId) return [];
  const target = await db
    .prepare("SELECT series_id FROM edition WHERE edition_id = ?")
    .bind(editionId)
    .first<{ series_id: string }>();
  if (!target) return [];

  const { results } = await db
    .prepare(
      `WITH mine AS (
         SELECT DISTINCT lower(trim(pa.author_name_raw)) AS name
         FROM paper p
         JOIN session s ON s.session_id = p.session_id
         JOIN paper_author pa ON pa.paper_id = p.paper_id
         WHERE s.edition_id = ?
           AND (pa.role IS NULL OR pa.role NOT IN ${NON_PRESENTER_ROLES})
       )
       SELECT e.edition_id, e.series_id, se.name, se.short_name, e.year,
              e.city, e.country, e.start_date,
              COUNT(DISTINCT lower(trim(pa.author_name_raw))) AS common_presenters
       FROM paper_author pa
       JOIN paper p ON p.paper_id = pa.paper_id
       JOIN session s ON s.session_id = p.session_id
       JOIN edition e ON e.edition_id = s.edition_id
       JOIN series se ON se.series_id = e.series_id
       WHERE lower(trim(pa.author_name_raw)) IN (SELECT name FROM mine)
         AND s.edition_id <> ?
         AND e.series_id <> ?
         AND e.status <> 'gone'
         AND (pa.role IS NULL OR pa.role NOT IN ${NON_PRESENTER_ROLES})
       GROUP BY s.edition_id
       ORDER BY common_presenters DESC, e.year DESC, e.edition_id
       LIMIT ?`,
    )
    .bind(editionId, editionId, target.series_id, limit)
    .all<AnyRow>();

  return results.map((row) => ({
    edition_id: row.edition_id,
    series_id: row.series_id,
    name: row.name ?? row.series_id,
    short_name: row.short_name ?? row.name ?? row.series_id,
    year: Number(row.year),
    city: row.city ?? null,
    country: row.country ?? null,
    start_date: row.start_date ? String(row.start_date).slice(0, 10) : null,
    common_presenters: Number(row.common_presenters ?? 0),
  }));
}
